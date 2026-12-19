import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasPermission,
  isSameOriginMutation,
} from "@/lib/auth";
import { getPool } from "@/lib/db";
import { isValidEmailAddress, sendEmail } from "@/lib/sales-email";
import { renderSaleReceiptEmail } from "@/lib/sales-email-templates";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 64_000;

type ReceiptItem = {
  name: string;
  quantity: number;
  unitPrice: number;
  discountPerUnit: number;
};

type ReceiptSale = {
  reference: string;
  timestamp: number;
  customer: string;
  cashier: string;
  paymentMethod: string;
  subtotal: number;
  discount: number;
  total: number;
  amountTendered: number;
  balanceDue: number;
  creditPreviousBalance: number | null;
  currencySymbol: string;
  numberLocale: string;
  storeName: string;
  items: ReceiptItem[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSale(value: unknown): ReceiptSale | null {
  if (!isRecord(value) || !Array.isArray(value.items) || value.items.length < 1 || value.items.length > 200) {
    return null;
  }
  const strings = ["reference", "customer", "cashier", "paymentMethod", "currencySymbol", "storeName"] as const;
  if (strings.some((key) => typeof value[key] !== "string" || !value[key].trim() || value[key].length > 120)) {
    return null;
  }
  const numbers = ["timestamp", "subtotal", "discount", "total"] as const;
  if (numbers.some((key) =>
    typeof value[key] !== "number" || !Number.isFinite(value[key]) || value[key] < 0,
  ) || !Number.isSafeInteger(value.timestamp)) {
    return null;
  }
  const saleTotal = value.total as number;
  const optionalNumbers = ["amountTendered", "balanceDue", "creditPreviousBalance"] as const;
  if (optionalNumbers.some((key) =>
    value[key] !== undefined &&
    (typeof value[key] !== "number" || !Number.isFinite(value[key]) || value[key] < 0),
  )) {
    return null;
  }
  const amountTendered = typeof value.amountTendered === "number" ? value.amountTendered : 0;
  const balanceDue = typeof value.balanceDue === "number"
    ? value.balanceDue
    : value.paymentMethod === "Credit" ? Math.max(0, saleTotal - amountTendered) : 0;
  if (
    value.paymentMethod === "Credit" &&
    Math.abs(amountTendered + balanceDue - saleTotal) > 0.01
  ) {
    return null;
  }
  const numberLocale = typeof value.numberLocale === "string" && value.numberLocale.length <= 64
    ? value.numberLocale || "en-NG"
    : "en-NG";
  try {
    new Intl.NumberFormat(numberLocale);
  } catch {
    return null;
  }
  const items: ReceiptItem[] = [];
  for (const item of value.items) {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim() || item.name.length > 120) {
      return null;
    }
    if (
      typeof item.quantity !== "number" || !Number.isFinite(item.quantity) || item.quantity <= 0 ||
      typeof item.unitPrice !== "number" || !Number.isFinite(item.unitPrice) || item.unitPrice < 0 ||
      (item.discountPerUnit !== undefined &&
        (typeof item.discountPerUnit !== "number" || !Number.isFinite(item.discountPerUnit) || item.discountPerUnit < 0))
    ) {
      return null;
    }
    items.push({
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      discountPerUnit: typeof item.discountPerUnit === "number" ? item.discountPerUnit : 0,
    });
  }
  return {
    reference: value.reference as string,
    timestamp: value.timestamp as number,
    customer: value.customer as string,
    cashier: value.cashier as string,
    paymentMethod: value.paymentMethod as string,
    subtotal: value.subtotal as number,
    discount: value.discount as number,
    total: saleTotal,
    amountTendered,
    balanceDue,
    creditPreviousBalance: typeof value.creditPreviousBalance === "number"
      ? value.creditPreviousBalance
      : null,
    currencySymbol: value.currencySymbol as string,
    numberLocale,
    storeName: value.storeName as string,
    items,
  };
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ error: "Sign in before emailing a receipt." }, { status: 401 });
    if (!hasPermission(user, "pos.create_sales")) {
      return NextResponse.json({ error: "Sale creation permission is required to send a receipt." }, { status: 403 });
    }

    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "The receipt is too large to email." }, { status: 413 });
    }
    const body: unknown = JSON.parse(raw);
    if (!isRecord(body) || typeof body.notifyAdmin !== "boolean" || typeof body.sendCustomer !== "boolean") {
      return NextResponse.json({ error: "The email request is invalid." }, { status: 400 });
    }
    const sale = parseSale(body.sale);
    if (!sale) return NextResponse.json({ error: "The sale receipt has an invalid format." }, { status: 400 });
    const customerEmail = body.customerEmail === undefined ? "" : body.customerEmail;
    if (typeof customerEmail !== "string" ||
        (body.sendCustomer && !isValidEmailAddress(customerEmail.trim()))) {
      return NextResponse.json({ error: "Enter a valid customer email address." }, { status: 400 });
    }

    const deliveries: Promise<void>[] = [];
    if (body.notifyAdmin) {
      const settings = await getPool().query<{ recipient_email: string }>(
        "SELECT recipient_email FROM sale_email_settings WHERE id = 1 AND enabled = true",
      );
      const adminEmail = settings.rows[0]?.recipient_email;
      if (adminEmail) {
        const content = renderSaleReceiptEmail(sale, "admin");
        deliveries.push(sendEmail({
          to: adminEmail,
          subject: `Sale ${sale.reference} receipt — ${sale.storeName}`,
          ...content,
        }));
      }
    }
    if (body.sendCustomer) {
      const content = renderSaleReceiptEmail(sale, "customer");
      deliveries.push(sendEmail({
        to: (customerEmail as string).trim().toLowerCase(),
        subject: `Your receipt ${sale.reference} — ${sale.storeName}`,
        ...content,
      }));
    }
    if (!deliveries.length) {
      return NextResponse.json({
        success: true,
        adminSent: false,
        customerSent: false,
        message: "Admin sale notifications are not enabled.",
      });
    }

    const results = await Promise.allSettled(deliveries);
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failures.length) {
      console.error("One or more sale receipt emails could not be sent.", failures.map((failure) => failure.reason));
      return NextResponse.json({
        error: failures[0].reason instanceof Error
          ? failures[0].reason.message
          : "One or more receipt emails could not be sent.",
      }, { status: 503 });
    }
    return NextResponse.json({
      success: true,
      adminSent: body.notifyAdmin,
      customerSent: body.sendCustomer,
    });
  } catch (error) {
    console.error("Could not send sale receipt emails.", error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : "The receipt email could not be sent.",
    }, { status: 503 });
  }
}

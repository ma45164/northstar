import { escapeEmailHtml } from "@/lib/sales-email";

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

type EmailFrame = {
  preheader: string;
  storeName: string;
  label: string;
  title: string;
  introduction: string;
  content: string;
  footer: string;
};

function renderEmailFrame(frame: EmailFrame): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"></head>` +
    `<body style="margin:0;background:#f2f5fa;color:#172033;font-family:Arial,Helvetica,sans-serif">` +
    `<div style="display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;overflow:hidden">` +
    `${escapeEmailHtml(frame.preheader)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f2f5fa">` +
    `<tr><td align="center" style="padding:28px 12px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;border-collapse:separate;border-spacing:0">` +
    `<tr><td style="padding:26px 30px;background:#10243e;border-radius:14px 14px 0 0">` +
    `<p style="margin:0 0 18px;color:#a9c5e8;font-size:11px;font-weight:bold;letter-spacing:1.6px">NORTHSTAR POS</p>` +
    `<p style="margin:0;color:#ffffff;font-size:23px;font-weight:bold;line-height:1.3">${escapeEmailHtml(frame.storeName)}</p>` +
    `</td></tr>` +
    `<tr><td style="padding:30px;background:#ffffff">` +
    `<p style="display:inline-block;margin:0 0 14px;padding:6px 10px;border-radius:999px;background:#eaf2ff;color:#2457a7;font-size:10px;font-weight:bold;letter-spacing:1px">${escapeEmailHtml(frame.label)}</p>` +
    `<h1 style="margin:0 0 10px;color:#10243e;font-size:25px;line-height:1.25">${escapeEmailHtml(frame.title)}</h1>` +
    `<p style="margin:0 0 24px;color:#5d6b7e;font-size:14px;line-height:1.65">${escapeEmailHtml(frame.introduction)}</p>` +
    `${frame.content}` +
    `</td></tr>` +
    `<tr><td style="padding:19px 30px;background:#f8fafc;border:1px solid #e6ebf2;border-top:0;border-radius:0 0 14px 14px">` +
    `<p style="margin:0;color:#718096;font-size:11px;line-height:1.6">${escapeEmailHtml(frame.footer)}</p>` +
    `<p style="margin:10px 0 0;color:#9aa5b4;font-size:10px;line-height:1.5">Sent by Northstar POS</p>` +
    `</td></tr></table></td></tr></table></body></html>`;
}

export function renderSaleReceiptEmail(
  sale: ReceiptSale,
  audience: "admin" | "customer",
): { html: string; text: string } {
  const currency = sale.currencySymbol;
  const formatAmount = (amount: number) => new Intl.NumberFormat(sale.numberLocale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
  const formatMoney = (amount: number) => `${escapeEmailHtml(currency)}${formatAmount(amount)}`;
  const date = new Date(sale.timestamp).toLocaleString("en-GB");
  const isCredit = sale.paymentMethod === "Credit";
  const customerBalanceDue = sale.creditPreviousBalance === null
    ? null
    : Math.round((sale.creditPreviousBalance + sale.balanceDue) * 100) / 100;
  const rows = sale.items.map((item) => ({
    ...item,
    lineTotal: Math.max(0, item.quantity * (item.unitPrice - item.discountPerUnit)),
  }));
  const audienceLabel = isCredit
    ? audience === "admin" ? "CREDIT SALE NOTIFICATION" : "CREDIT INVOICE"
    : audience === "admin" ? "SALE NOTIFICATION" : "CUSTOMER RECEIPT";
  const introduction = audience === "admin"
    ? `A completed ${isCredit ? "credit sale" : "sale"} has been recorded. The details are below.`
    : isCredit
      ? `Your credit invoice from ${sale.storeName} is below.`
      : `Thank you for shopping with ${sale.storeName}. Your receipt is below.`;
  const itemRows = rows.map((item, index) =>
    `<tr style="background:${index % 2 ? "#ffffff" : "#f8fafc"}">` +
    `<td style="padding:12px 10px;border-bottom:1px solid #e8edf4;color:#26364b;font-size:13px;line-height:1.45;word-break:break-word">${escapeEmailHtml(item.name)}</td>` +
    `<td align="center" style="padding:12px 8px;border-bottom:1px solid #e8edf4;color:#526174;font-size:13px;white-space:nowrap">${item.quantity}</td>` +
    `<td align="right" style="padding:12px 10px;border-bottom:1px solid #e8edf4;color:#26364b;font-size:13px;white-space:nowrap">${formatMoney(item.lineTotal)}</td>` +
    `</tr>`,
  ).join("");
  const summaryRows = isCredit
    ? `<tr><td style="padding:5px 0;color:#66758a;font-size:12px">Total Due</td><td align="right" style="padding:5px 0;color:#344256;font-size:12px">${formatMoney(sale.total)}</td></tr>` +
      (customerBalanceDue === null ? "" :
      `<tr><td style="padding:6px 0;color:#10243e;font-size:12px;font-weight:bold">Customer Total Balance Due</td><td align="right" style="padding:6px 0;color:#10243e;font-size:12px;font-weight:bold">${formatMoney(customerBalanceDue)}</td></tr>`) +
      `<tr><td style="padding:5px 0;color:#66758a;font-size:12px">Amount Paid</td><td align="right" style="padding:5px 0;color:#344256;font-size:12px">${formatMoney(sale.amountTendered)}</td></tr>` +
      `<tr><td style="padding:5px 0;color:#b45309;font-size:12px;font-weight:bold">Balance Due on This Invoice</td><td align="right" style="padding:5px 0;color:#b45309;font-size:12px;font-weight:bold">${formatMoney(sale.balanceDue)}</td></tr>`
    : `<tr><td style="padding:5px 0;color:#10243e;font-size:14px;font-weight:bold">Total</td><td align="right" style="padding:5px 0;color:#10243e;font-size:14px;font-weight:bold">${formatMoney(sale.total)}</td></tr>`;
  const content =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;background:#f3f7fd;border:1px solid #e4ebf5;border-radius:10px">` +
    `<tr><td style="padding:16px 18px">` +
    `<p style="margin:0 0 5px;color:#748197;font-size:11px;letter-spacing:.7px;text-transform:uppercase">${isCredit ? "Amount due" : "Total paid"}</p>` +
    `<p style="margin:0;color:#10243e;font-size:29px;font-weight:bold;line-height:1.2">${formatMoney(isCredit ? sale.balanceDue : sale.total)}</p>` +
    `<p style="margin:8px 0 0;color:#5d6b7e;font-size:12px">Receipt ${escapeEmailHtml(sale.reference)} &nbsp;·&nbsp; ${escapeEmailHtml(date)}</p>` +
    `</td></tr></table>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px">` +
    `<tr>` +
    `<td width="50%" valign="top" style="padding:0 12px 12px 0"><p style="margin:0 0 4px;color:#8490a0;font-size:10px;letter-spacing:.6px;text-transform:uppercase">Customer</p><p style="margin:0;color:#27364a;font-size:13px;line-height:1.45">${escapeEmailHtml(sale.customer)}</p></td>` +
    `<td width="50%" valign="top" style="padding:0 0 12px 12px"><p style="margin:0 0 4px;color:#8490a0;font-size:10px;letter-spacing:.6px;text-transform:uppercase">Payment</p><p style="margin:0;color:#27364a;font-size:13px;line-height:1.45">${escapeEmailHtml(sale.paymentMethod)}</p></td>` +
    `</tr><tr>` +
    `<td width="50%" valign="top" style="padding:0 12px 0 0"><p style="margin:0 0 4px;color:#8490a0;font-size:10px;letter-spacing:.6px;text-transform:uppercase">Served by</p><p style="margin:0;color:#27364a;font-size:13px;line-height:1.45">${escapeEmailHtml(sale.cashier)}</p></td>` +
    `<td width="50%" valign="top" style="padding:0 0 0 12px"><p style="margin:0 0 4px;color:#8490a0;font-size:10px;letter-spacing:.6px;text-transform:uppercase">Sale date</p><p style="margin:0;color:#27364a;font-size:13px;line-height:1.45">${escapeEmailHtml(date)}</p></td>` +
    `</tr></table>` +
    `<p style="margin:0 0 9px;color:#27364a;font-size:13px;font-weight:bold">Items purchased</p>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e8edf4;border-collapse:collapse">` +
    `<thead><tr style="background:#10243e"><th align="left" style="padding:10px;color:#ffffff;font-size:11px;font-weight:bold">Item</th><th align="center" style="padding:10px 8px;color:#ffffff;font-size:11px;font-weight:bold">Qty</th><th align="right" style="padding:10px;color:#ffffff;font-size:11px;font-weight:bold">Amount</th></tr></thead>` +
    `<tbody>${itemRows}</tbody></table>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px">` +
    `<tr><td style="padding:5px 0;color:#66758a;font-size:12px">Subtotal</td><td align="right" style="padding:5px 0;color:#344256;font-size:12px">${formatMoney(sale.subtotal)}</td></tr>` +
    `<tr><td style="padding:5px 0;color:#66758a;font-size:12px">Discount</td><td align="right" style="padding:5px 0;color:#087443;font-size:12px">−${formatMoney(sale.discount)}</td></tr>` +
    `<tr><td colspan="2" style="padding:6px 0"><div style="height:1px;background:#e5eaf1"></div></td></tr>` +
    `${summaryRows}` +
    `</table>`;
  const footer = audience === "admin"
    ? "This automatic notification was sent after the sale synced successfully."
    : `Please keep this email for your records. Your receipt reference is ${sale.reference}.`;
  const html = renderEmailFrame({
    preheader: `${audience === "admin" ? "Completed sale" : "Your receipt"} ${sale.reference} from ${sale.storeName}. ${isCredit ? "Balance due" : "Total"} ${currency}${formatAmount(isCredit ? sale.balanceDue : sale.total)}.`,
    storeName: sale.storeName,
    label: audienceLabel,
    title: `${isCredit ? "Credit invoice" : "Receipt"} ${sale.reference}`,
    introduction,
    content,
    footer,
  });
  const text = [
    sale.storeName,
    audienceLabel,
    `Receipt: ${sale.reference}`,
    `Date: ${date}`,
    `Customer: ${sale.customer}`,
    `Served by: ${sale.cashier}`,
    `Payment: ${sale.paymentMethod}`,
    "",
    "ITEMS",
    ...rows.map((item) =>
      `${item.name} | Qty ${item.quantity} | ${currency}${formatAmount(item.lineTotal)}`,
    ),
    "",
    `Subtotal: ${currency}${formatAmount(sale.subtotal)}`,
    `Discount: -${currency}${formatAmount(sale.discount)}`,
    ...(isCredit ? [
      `Total Due: ${currency}${formatAmount(sale.total)}`,
      ...(customerBalanceDue === null ? [] : [
        `Customer Total Balance Due: ${currency}${formatAmount(customerBalanceDue)}`,
      ]),
      `Amount Paid: ${currency}${formatAmount(sale.amountTendered)}`,
      `Balance Due on This Invoice: ${currency}${formatAmount(sale.balanceDue)}`,
    ] : [`Total: ${currency}${formatAmount(sale.total)}`]),
    "",
    footer,
    "Sent by Northstar POS",
  ].join("\n");
  return { html, text };
}

export function renderSmtpTestEmail(): { html: string; text: string } {
  const text = [
    "Northstar POS",
    "EMAIL DELIVERY TEST",
    "",
    "Your email connection is working.",
    "This address can now receive automatic sale notifications.",
  ].join("\n");
  const content =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f0f9f4;border:1px solid #d5efdf;border-radius:10px">` +
    `<tr><td style="padding:18px">` +
    `<p style="margin:0 0 5px;color:#167247;font-size:15px;font-weight:bold">Email delivery is working</p>` +
    `<p style="margin:0;color:#526174;font-size:13px;line-height:1.6">This address can now receive automatic sale notifications and test messages from Northstar POS.</p>` +
    `</td></tr></table>`;
  const html = renderEmailFrame({
    preheader: "Your Northstar POS email connection is working.",
    storeName: "Northstar POS",
    label: "EMAIL DELIVERY TEST",
    title: "Your email is connected",
    introduction: "This is a test message from Email Notifications.",
    content,
    footer: "You received this message because an Owner or Admin tested the POS email settings.",
  });
  return { html, text };
}

import { NextResponse } from "next/server";
import { getAuthenticatedUser, hasCompanyWideReportAccess } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { buildProfitLossInvoiceDetail } from "@/lib/profit-loss";

export const runtime = "nodejs";

const INVOICE_SOURCE_KEYS = [
  "northstar-inventory-data",
  "northstar-pos-sales",
  "northstar-customers",
] as const;

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user || !hasCompanyWideReportAccess(user.role)) {
      return NextResponse.json({ error: "Owner or Admin access is required to view invoice details." }, { status: 403 });
    }

    const url = new URL(request.url);
    const storeId = url.searchParams.get("storeId") ?? "";
    const reference = url.searchParams.get("invoice") ?? "";
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId) || !reference || reference.length > 80) {
      return NextResponse.json({ error: "Choose a valid invoice." }, { status: 400 });
    }

    const client = await getPool().connect();
    try {
      const store = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM stores WHERE id = $1",
        [storeId],
      );
      if (!store.rowCount) {
        return NextResponse.json({ error: "That store is not available." }, { status: 404 });
      }

      const sourceResult = await client.query<{ storage_key: string; value: string }>(
        `SELECT storage_key, value FROM store_data
         WHERE store_id = $1 AND storage_key = ANY($2::text[])`,
        [storeId, INVOICE_SOURCE_KEYS],
      );
      const source: Record<string, string> = {};
      for (const row of sourceResult.rows) source[row.storage_key] = row.value;

      const invoice = buildProfitLossInvoiceDetail({
        storeId,
        inventory: source["northstar-inventory-data"] ?? null,
        sales: source["northstar-pos-sales"] ?? null,
        customers: source["northstar-customers"] ?? null,
      }, reference);
      if (!invoice) {
        return NextResponse.json({ error: "Invoice not found for that location." }, { status: 404 });
      }
      return NextResponse.json({
        ...invoice,
        location: store.rows[0].name,
      }, { headers: { "Cache-Control": "no-store" } });
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Could not load Profit / Loss invoice details.", error);
    return NextResponse.json({ error: "Invoice details are unavailable." }, { status: 503 });
  }
}

import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
} from "@/lib/auth";
import { backfillAccountingStore } from "@/lib/accounting";
import { getPool } from "@/lib/db";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }
  const user = await getAuthenticatedUser().catch((error) => {
    console.error("Could not verify access for accounting backfill.", error);
    return null;
  });
  if (!user || !hasCompanyWideReportAccess(user.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required to import accounting history." }, { status: 403 });
  }

  const pool = getPool();
  const stores = await pool.query<{ id: string; storage_key: string; value: string }>(
    `SELECT stores.id, store_data.storage_key, store_data.value
     FROM stores
     LEFT JOIN store_data ON store_data.store_id = stores.id
       AND store_data.storage_key = ANY($1::text[])
     ORDER BY stores.id`,
    [[
      "northstar-inventory-data",
      "northstar-pos-sales",
      "northstar-purchases",
      "northstar-report-expenses",
      "northstar-customers",
    ]],
  );
  const snapshots = new Map<string, Record<string, string | null>>();
  for (const row of stores.rows) {
    if (!snapshots.has(row.id)) snapshots.set(row.id, {});
    if (row.storage_key) snapshots.get(row.id)![row.storage_key] = row.value;
  }

  const completedStores: string[] = [];
  const failures: Array<{ storeId: string; error: string }> = [];
  for (const [storeId, snapshot] of snapshots) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await backfillAccountingStore(client, storeId, snapshot);
      await client.query("COMMIT");
      completedStores.push(storeId);
    } catch (error) {
      await client.query("ROLLBACK");
      console.error(`Accounting backfill failed for store ${storeId}.`, error);
      failures.push({
        storeId,
        error: error instanceof Error ? error.message : "The history could not be imported.",
      });
    } finally {
      client.release();
    }
  }

  if (failures.length) {
    return NextResponse.json({
      success: false,
      completedStores,
      failures,
      message: "Accounting history was only partially imported. Resolve the listed source data errors and retry; completed stores are safe to retry.",
    }, { status: 503 });
  }
  return NextResponse.json({
    success: true,
    completedStores,
    message: "Existing POS records were posted idempotently. Review the accounting reports for entries flagged for historical cost or payment uncertainty.",
  });
}

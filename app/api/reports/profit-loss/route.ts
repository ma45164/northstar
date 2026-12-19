import { NextResponse } from "next/server";
import { getAuthenticatedUser, hasCompanyWideReportAccess } from "@/lib/auth";
import { backfillAccountingStore, ensureAccountingChart } from "@/lib/accounting";
import { getPool } from "@/lib/db";
import {
  buildProfitLossReport,
  type ProfitLossAccountBalance,
  type ProfitLossStoreSource,
} from "@/lib/profit-loss";

export const runtime = "nodejs";

const SOURCE_KEYS = [
  "northstar-inventory-data",
  "northstar-pos-sales",
  "northstar-purchases",
  "northstar-report-expenses",
  "northstar-customers",
] as const;

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function todayInLagos(): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user || !hasCompanyWideReportAccess(user.role)) {
      return NextResponse.json({ error: "Owner or Admin access is required for Profit / Loss reports." }, { status: 403 });
    }

    const url = new URL(request.url);
    const storeId = url.searchParams.get("storeId") ?? "";
    const today = todayInLagos();
    const start = url.searchParams.get("start") ?? `${today.slice(0, 7)}-01`;
    const end = url.searchParams.get("end") ?? today;
    if (storeId && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId)) {
      return NextResponse.json({ error: "Choose a valid store." }, { status: 400 });
    }
    if (!isValidDate(start) || !isValidDate(end) || start > end) {
      return NextResponse.json({ error: "Enter a valid Profit / Loss report date range." }, { status: 400 });
    }

    const client = await getPool().connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;
      const storeResult = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM stores
         WHERE ($1::text = '' OR id = $1)
         ORDER BY name`,
        [storeId],
      );
      if (storeId && !storeResult.rowCount) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return NextResponse.json({ error: "That store is not available." }, { status: 404 });
      }

      const stores = storeResult.rows;
      for (const store of stores) {
        await ensureAccountingChart(client, store.id);
        const setup = await client.query<{ history_backfilled: boolean }>(
          "SELECT history_backfilled FROM accounting_store_setup WHERE store_id = $1",
          [store.id],
        );
        if (setup.rows[0]?.history_backfilled) continue;
        const data = await client.query<{ storage_key: string; value: string }>(
          `SELECT storage_key, value FROM store_data
           WHERE store_id = $1 AND storage_key = ANY($2::text[])`,
          [store.id, SOURCE_KEYS],
        );
        const snapshot: Record<string, string | null> = {};
        for (const row of data.rows) snapshot[row.storage_key] = row.value;
        await backfillAccountingStore(client, store.id, snapshot);
      }

      const storeIds = stores.map((store) => store.id);
      const dataResult = storeIds.length
        ? await client.query<{ store_id: string; storage_key: string; value: string }>(
            `SELECT store_id, storage_key, value FROM store_data
             WHERE store_id = ANY($1::text[]) AND storage_key = ANY($2::text[])`,
            [storeIds, SOURCE_KEYS],
          )
        : { rows: [] as Array<{ store_id: string; storage_key: string; value: string }> };
      const sourceByStore = new Map<string, Partial<Record<(typeof SOURCE_KEYS)[number], string>>>();
      for (const store of stores) sourceByStore.set(store.id, {});
      for (const row of dataResult.rows) {
        const source = sourceByStore.get(row.store_id);
        if (source) source[row.storage_key as (typeof SOURCE_KEYS)[number]] = row.value;
      }

      const accountResult = storeIds.length
        ? await client.query<{
            store_id: string;
            system_key: string | null;
            account_type: string;
            debits: string;
            credits: string;
          }>(
            `SELECT entry.store_id, account.system_key, account.account_type,
                    COALESCE(sum(line.debit), 0)::text AS debits,
                    COALESCE(sum(line.credit), 0)::text AS credits
             FROM accounting_journal_entries entry
             JOIN accounting_journal_lines line ON line.entry_id = entry.id
             JOIN accounting_accounts account ON account.id = line.account_id
             WHERE entry.store_id = ANY($1::text[])
               AND entry.entry_date BETWEEN $2::date AND $3::date
             GROUP BY entry.store_id, account.system_key, account.account_type`,
            [storeIds, start, end],
          )
        : { rows: [] as Array<{
            store_id: string;
            system_key: string | null;
            account_type: string;
            debits: string;
            credits: string;
          }> };
      const accountsByStore = new Map<string, ProfitLossAccountBalance[]>();
      for (const store of stores) accountsByStore.set(store.id, []);
      for (const row of accountResult.rows) {
        const debits = Number(row.debits);
        const credits = Number(row.credits);
        if (!Number.isFinite(debits) || !Number.isFinite(credits)) {
          throw new Error("Accounting report contains an invalid account balance.");
        }
        accountsByStore.get(row.store_id)?.push({
          systemKey: row.system_key,
          accountType: row.account_type,
          debits,
          credits,
        });
      }

      const reviewResult = storeIds.length
        ? await client.query<{ store_id: string; count: string }>(
            `SELECT store_id, count(*)::text AS count
             FROM accounting_journal_entries
             WHERE store_id = ANY($1::text[]) AND needs_review = true
               AND entry_date BETWEEN $2::date AND $3::date
             GROUP BY store_id`,
            [storeIds, start, end],
          )
        : { rows: [] as Array<{ store_id: string; count: string }> };
      const reviewsByStore = new Map(reviewResult.rows.map((row) => [row.store_id, Number(row.count)]));

      const sources: ProfitLossStoreSource[] = stores.map((store) => {
        const data = sourceByStore.get(store.id);
        return {
          id: store.id,
          name: store.name,
          inventory: data?.["northstar-inventory-data"] ?? null,
          sales: data?.["northstar-pos-sales"] ?? null,
          purchases: data?.["northstar-purchases"] ?? null,
          expenses: data?.["northstar-report-expenses"] ?? null,
          customers: data?.["northstar-customers"] ?? null,
          accounts: accountsByStore.get(store.id) ?? [],
          reviewRequired: reviewsByStore.get(store.id) ?? 0,
        };
      });
      const report = buildProfitLossReport(sources, start, end);
      await client.query("COMMIT");
      transactionOpen = false;
      return NextResponse.json({
        ...report,
        availableStores: stores,
      }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Could not generate Profit / Loss report.", error);
    return NextResponse.json({ error: "The Profit / Loss report is unavailable." }, { status: 503 });
  }
}

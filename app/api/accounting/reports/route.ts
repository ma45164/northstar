import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
} from "@/lib/auth";
import { backfillAccountingStore, ensureAccountingChart } from "@/lib/accounting";
import { getPool } from "@/lib/db";

export const runtime = "nodejs";

type AccountBalanceRow = {
  id: string;
  code: string;
  name: string;
  accountType: "asset" | "liability" | "equity" | "revenue" | "expense";
  normalBalance: "debit" | "credit";
  systemKey: string | null;
  debits: string;
  credits: string;
};

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function asAmount(value: string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new Error("Accounting report contains an invalid balance.");
  return Math.round(amount * 100) / 100;
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user || !hasCompanyWideReportAccess(user.role)) {
      return NextResponse.json({ error: "Owner or Admin access is required for accounting reports." }, { status: 403 });
    }

    const url = new URL(request.url);
    const storeId = url.searchParams.get("storeId") ?? "";
    const reportType = url.searchParams.get("type") ?? "trial-balance";
    const today = new Date().toISOString().slice(0, 10);
    const defaultStart = `${today.slice(0, 4)}-01-01`;
    const start = url.searchParams.get("start") ?? defaultStart;
    const end = url.searchParams.get("end") ?? today;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId)) {
      return NextResponse.json({ error: "Choose a valid store." }, { status: 400 });
    }
    if (!["trial-balance", "income-statement", "balance-sheet"].includes(reportType)) {
      return NextResponse.json({ error: "Choose a supported accounting report." }, { status: 400 });
    }
    if (!isValidDate(start) || !isValidDate(end) || start > end) {
      return NextResponse.json({ error: "Enter a valid accounting report date range." }, { status: 400 });
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const store = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM stores WHERE id = $1",
        [storeId],
      );
      if (!store.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "That store is not available." }, { status: 404 });
      }

      await ensureAccountingChart(client, storeId);
      const setup = await client.query<{ history_backfilled: boolean }>(
        "SELECT history_backfilled FROM accounting_store_setup WHERE store_id = $1",
        [storeId],
      );
      if (!setup.rows[0]?.history_backfilled) {
        const source = await client.query<{ storage_key: string; value: string }>(
          `SELECT storage_key, value FROM store_data
           WHERE store_id = $1 AND storage_key = ANY($2::text[])`,
          [storeId, [
            "northstar-inventory-data",
            "northstar-pos-sales",
            "northstar-purchases",
            "northstar-report-expenses",
            "northstar-customers",
          ]],
        );
        const snapshot: Record<string, string | null> = {};
        for (const row of source.rows) snapshot[row.storage_key] = row.value;
        await backfillAccountingStore(client, storeId, snapshot);
      }

      const result = await client.query<AccountBalanceRow>(
        `SELECT account.id, account.code, account.name,
                account.account_type AS "accountType",
                account.normal_balance AS "normalBalance",
                account.system_key AS "systemKey",
                COALESCE(sum(line.debit) FILTER (
                  WHERE entry.entry_date <= $2::date
                    AND ($3::text <> 'income-statement' OR entry.entry_date >= $4::date)
                ), 0)::text AS debits,
                COALESCE(sum(line.credit) FILTER (
                  WHERE entry.entry_date <= $2::date
                    AND ($3::text <> 'income-statement' OR entry.entry_date >= $4::date)
                ), 0)::text AS credits
         FROM accounting_accounts account
         LEFT JOIN accounting_journal_lines line ON line.account_id = account.id
         LEFT JOIN accounting_journal_entries entry
           ON entry.id = line.entry_id AND entry.store_id = account.store_id
         WHERE account.store_id = $1 AND account.is_active = true
         GROUP BY account.id
         ORDER BY account.code`,
        [storeId, end, reportType, start],
      );
      const reviewResult = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM accounting_journal_entries
         WHERE store_id = $1 AND needs_review = true
           AND entry_date <= $2::date
           AND ($3::text <> 'income-statement' OR entry_date >= $4::date)`,
        [storeId, end, reportType, start],
      );
      await client.query("COMMIT");

      const accounts = result.rows.map((row) => ({
        ...row,
        debits: asAmount(row.debits),
        credits: asAmount(row.credits),
      }));
      const reviewRequired = Number(reviewResult.rows[0]?.count ?? 0);

      if (reportType === "trial-balance") {
        const rows = accounts.map((account) => {
          const balance = Math.round((account.debits - account.credits) * 100) / 100;
          return {
            ...account,
            debitBalance: Math.max(0, balance),
            creditBalance: Math.max(0, -balance),
          };
        });
        const totalDebits = rows.reduce((sum, account) => sum + account.debitBalance, 0);
        const totalCredits = rows.reduce((sum, account) => sum + account.creditBalance, 0);
        return NextResponse.json({
          type: reportType,
          store: store.rows[0],
          asOf: end,
          rows,
          totals: {
            debits: Math.round(totalDebits * 100) / 100,
            credits: Math.round(totalCredits * 100) / 100,
            balanced: Math.abs(totalDebits - totalCredits) < 0.01,
          },
          reviewRequired,
        }, { headers: { "Cache-Control": "no-store" } });
      }

      if (reportType === "income-statement") {
        const revenues = accounts
          .filter((account) => account.accountType === "revenue")
          .map((account) => ({
            ...account,
            amount: Math.round((account.credits - account.debits) * 100) / 100,
          }));
        const expenses = accounts
          .filter((account) => account.accountType === "expense")
          .map((account) => ({
            ...account,
            amount: Math.round((account.debits - account.credits) * 100) / 100,
          }));
        const totalRevenue = revenues.reduce((sum, account) => sum + account.amount, 0);
        const totalExpenses = expenses.reduce((sum, account) => sum + account.amount, 0);
        return NextResponse.json({
          type: reportType,
          store: store.rows[0],
          start,
          end,
          revenues,
          expenses,
          totalRevenue: Math.round(totalRevenue * 100) / 100,
          totalExpenses: Math.round(totalExpenses * 100) / 100,
          netIncome: Math.round((totalRevenue - totalExpenses) * 100) / 100,
          reviewRequired,
        }, { headers: { "Cache-Control": "no-store" } });
      }

      const assets = accounts
        .filter((account) => account.accountType === "asset")
        .map((account) => ({
          ...account,
          amount: Math.round((account.debits - account.credits) * 100) / 100,
        }));
      const liabilities = accounts
        .filter((account) => account.accountType === "liability")
        .map((account) => ({
          ...account,
          amount: Math.round((account.credits - account.debits) * 100) / 100,
        }));
      const equity = accounts
        .filter((account) => account.accountType === "equity")
        .map((account) => ({
          ...account,
          amount: Math.round((account.credits - account.debits) * 100) / 100,
        }));
      const netIncome = accounts
        .filter((account) => account.accountType === "revenue")
        .reduce((sum, account) => sum + account.credits - account.debits, 0) -
        accounts
          .filter((account) => account.accountType === "expense")
          .reduce((sum, account) => sum + account.debits - account.credits, 0);
      const currentEarnings = Math.round(netIncome * 100) / 100;
      const totalAssets = assets.reduce((sum, account) => sum + account.amount, 0);
      const totalLiabilities = liabilities.reduce((sum, account) => sum + account.amount, 0);
      const totalEquity = equity.reduce((sum, account) => sum + account.amount, 0) + currentEarnings;
      return NextResponse.json({
        type: reportType,
        store: store.rows[0],
        asOf: end,
        assets,
        liabilities,
        equity: [...equity, {
          id: "current-earnings",
          code: "",
          name: "Current Earnings",
          accountType: "equity",
          normalBalance: currentEarnings < 0 ? "debit" : "credit",
          systemKey: null,
          debits: 0,
          credits: 0,
          amount: currentEarnings,
        }],
        totalAssets: Math.round(totalAssets * 100) / 100,
        totalLiabilities: Math.round(totalLiabilities * 100) / 100,
        totalEquity: Math.round(totalEquity * 100) / 100,
        balanced: Math.abs(totalAssets - totalLiabilities - totalEquity) < 0.01,
        reviewRequired,
      }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Could not generate accounting report.", error);
    return NextResponse.json({ error: "The accounting report is unavailable." }, { status: 503 });
  }
}

import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
} from "@/lib/auth";
import { ensureAccountingChart } from "@/lib/accounting";
import { getPool } from "@/lib/db";

export const runtime = "nodejs";

function isValidStoreId(value: string | null): value is string {
  return value !== null && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

async function requireAccountingAdmin() {
  const user = await getAuthenticatedUser();
  return user && hasCompanyWideReportAccess(user.role) ? user : null;
}

export async function GET(request: Request) {
  try {
    const user = await requireAccountingAdmin();
    if (!user) return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
    const storeId = new URL(request.url).searchParams.get("storeId");
    if (!isValidStoreId(storeId)) return NextResponse.json({ error: "Choose a valid store." }, { status: 400 });

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const store = await client.query("SELECT id FROM stores WHERE id = $1", [storeId]);
      if (!store.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "That store is not available." }, { status: 404 });
      }
      await ensureAccountingChart(client, storeId);
      const accounts = await client.query(
        `SELECT account.id, account.code, account.name, account.account_type AS "accountType",
                account.normal_balance AS "normalBalance", account.system_key AS "systemKey",
                account.is_active AS "isActive",
                COALESCE(sum(line.debit), 0)::text AS debits,
                COALESCE(sum(line.credit), 0)::text AS credits
         FROM accounting_accounts account
         LEFT JOIN accounting_journal_lines line ON line.account_id = account.id
         LEFT JOIN accounting_journal_entries entry
           ON entry.id = line.entry_id AND entry.store_id = account.store_id
         WHERE account.store_id = $1
         GROUP BY account.id
         ORDER BY account.code`,
        [storeId],
      );
      await client.query("COMMIT");
      return NextResponse.json({ accounts: accounts.rows }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Could not load accounting accounts.", error);
    return NextResponse.json({ error: "The chart of accounts is unavailable." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }
  try {
    const user = await requireAccountingAdmin();
    if (!user) return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "Enter valid account details." }, { status: 400 });
    }
    const input = body as Record<string, unknown>;
    if (
      typeof input.storeId !== "string" ||
      typeof input.code !== "string" || !/^[0-9]{3,8}$/.test(input.code) ||
      typeof input.name !== "string" || !input.name.trim() || input.name.length > 120 ||
      !["asset", "liability", "equity", "revenue", "expense"].includes(String(input.accountType)) ||
      !["debit", "credit"].includes(String(input.normalBalance))
    ) {
      return NextResponse.json({ error: "Enter a valid code, name, account type, and normal balance." }, { status: 400 });
    }
    const storeId = input.storeId;
    if (!isValidStoreId(storeId)) return NextResponse.json({ error: "Choose a valid store." }, { status: 400 });
    const expectedNormal = input.accountType === "asset" || input.accountType === "expense"
      ? "debit"
      : input.accountType === "revenue" ? null : "credit";
    if (expectedNormal && input.normalBalance !== expectedNormal) {
      return NextResponse.json({ error: `${String(input.accountType)} accounts normally carry a ${expectedNormal} balance.` }, { status: 400 });
    }

    const id = `${storeId}:custom:${randomUUID()}`;
    const pool = getPool();
    const store = await pool.query("SELECT id FROM stores WHERE id = $1", [storeId]);
    if (!store.rowCount) return NextResponse.json({ error: "That store is not available." }, { status: 404 });
    await pool.query(
      `INSERT INTO accounting_accounts
         (id, store_id, code, name, account_type, normal_balance)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, storeId, input.code, input.name.trim(), input.accountType, input.normalBalance],
    );
    return NextResponse.json({ success: true, account: { id, ...input, name: input.name.trim() } }, { status: 201 });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      return NextResponse.json({ error: "That account code is already used in this store." }, { status: 409 });
    }
    console.error("Could not create accounting account.", error);
    return NextResponse.json({ error: "The account could not be created." }, { status: 503 });
  }
}

import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
} from "@/lib/auth";
import { createManualJournal, ensureAccountingChart } from "@/lib/accounting";
import { getPool } from "@/lib/db";

export const runtime = "nodejs";

function isStoreId(value: string | null): value is string {
  return value !== null && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user || !hasCompanyWideReportAccess(user.role)) {
      return NextResponse.json({ error: "Owner or Admin access is required for accounting journals." }, { status: 403 });
    }
    const url = new URL(request.url);
    const storeId = url.searchParams.get("storeId");
    const start = url.searchParams.get("start");
    const end = url.searchParams.get("end");
    const limit = Number(url.searchParams.get("limit") ?? "100");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (!isStoreId(storeId) || !Number.isInteger(limit) || limit < 1 || limit > 500 ||
        !Number.isInteger(offset) || offset < 0 ||
        (start !== null && !isValidDate(start)) ||
        (end !== null && !isValidDate(end)) ||
        (start !== null && end !== null && start > end)) {
      return NextResponse.json({ error: "Enter valid journal filters." }, { status: 400 });
    }

    const result = await getPool().query(
      `SELECT entry.id, entry.entry_number AS "entryNumber",
              entry.entry_date::text AS "entryDate", entry.description,
              entry.source_type AS "sourceType", entry.source_id AS "sourceId",
              entry.entry_kind AS "entryKind", entry.reversal_of AS "reversalOf",
              entry.needs_review AS "needsReview", entry.review_note AS "reviewNote",
              entry.created_at AS "createdAt",
              COALESCE(jsonb_agg(jsonb_build_object(
                'accountId', account.id, 'code', account.code, 'name', account.name,
                'description', line.description, 'debit', line.debit, 'credit', line.credit
              ) ORDER BY line.line_number) FILTER (WHERE line.entry_id IS NOT NULL), '[]'::jsonb) AS lines
       FROM accounting_journal_entries entry
       LEFT JOIN accounting_journal_lines line ON line.entry_id = entry.id
       LEFT JOIN accounting_accounts account ON account.id = line.account_id
       WHERE entry.store_id = $1
         AND ($2::date IS NULL OR entry.entry_date >= $2::date)
         AND ($3::date IS NULL OR entry.entry_date <= $3::date)
       GROUP BY entry.id
       ORDER BY entry.entry_date DESC, entry.created_at DESC
       LIMIT $4 OFFSET $5`,
      [storeId, start, end, limit, offset],
    );
    return NextResponse.json({ journals: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not load accounting journals.", error);
    return NextResponse.json({ error: "Accounting journals are unavailable." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }
  const user = await getAuthenticatedUser().catch((error) => {
    console.error("Could not verify access for manual journal posting.", error);
    return null;
  });
  if (!user || !hasCompanyWideReportAccess(user.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required to post a manual journal." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Enter valid journal details." }, { status: 400 });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: "Enter valid journal details." }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  if (
    typeof input.storeId !== "string" ||
    typeof input.date !== "string" || !isValidDate(input.date) ||
    typeof input.description !== "string" || !input.description.trim() || input.description.length > 500 ||
    !Array.isArray(input.lines) || input.lines.length < 2 || input.lines.length > 100 ||
    !input.lines.every((line) =>
      typeof line === "object" && line !== null && !Array.isArray(line) &&
      typeof line.accountId === "string" &&
      typeof line.description === "string" &&
      typeof line.debit === "number" &&
      typeof line.credit === "number",
    )
  ) {
    return NextResponse.json({ error: "Enter a date, description, and at least two valid journal lines." }, { status: 400 });
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.storeId)) {
    return NextResponse.json({ error: "Choose a valid store." }, { status: 400 });
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const store = await client.query("SELECT id FROM stores WHERE id = $1", [input.storeId]);
    if (!store.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "That store is not available." }, { status: 404 });
    }
    await ensureAccountingChart(client, input.storeId);
    const id = await createManualJournal(client, {
      storeId: input.storeId,
      date: input.date,
      description: input.description.trim(),
      postedBy: user.id,
      lines: input.lines as Array<{ accountId: string; description: string; debit: number; credit: number }>,
    });
    await client.query("COMMIT");
    return NextResponse.json({ success: true, id }, { status: 201 });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error instanceof Error && (
      error.message.includes("Journal") ||
      error.message.includes("accounting period") ||
      error.message.startsWith("Manual journals")
    )) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Could not post manual accounting journal.", error);
    return NextResponse.json({ error: "The manual journal could not be posted." }, { status: 503 });
  } finally {
    client.release();
  }
}

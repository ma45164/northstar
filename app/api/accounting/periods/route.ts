import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
} from "@/lib/auth";
import { closeAccountingPeriod } from "@/lib/accounting";
import { getPool } from "@/lib/db";

export const runtime = "nodejs";

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user || !hasCompanyWideReportAccess(user.role)) {
      return NextResponse.json({ error: "Owner or Admin access is required for accounting periods." }, { status: 403 });
    }
    const storeId = new URL(request.url).searchParams.get("storeId");
    if (!storeId || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId)) {
      return NextResponse.json({ error: "Choose a valid store." }, { status: 400 });
    }
    const result = await getPool().query(
      `SELECT period_start::text AS "periodStart", period_end::text AS "periodEnd",
              closed_at AS "closedAt", users.full_name AS "closedBy"
       FROM accounting_period_locks
       LEFT JOIN users ON users.id = accounting_period_locks.closed_by
       WHERE store_id = $1
       ORDER BY period_start DESC`,
      [storeId],
    );
    return NextResponse.json({ periods: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not load accounting periods.", error);
    return NextResponse.json({ error: "Accounting periods are unavailable." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }
  const user = await getAuthenticatedUser().catch((error) => {
    console.error("Could not verify access for period closing.", error);
    return null;
  });
  if (!user || !hasCompanyWideReportAccess(user.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required to close an accounting period." }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Enter valid period details." }, { status: 400 });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: "Enter valid period details." }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  if (
    typeof input.storeId !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.storeId) ||
    typeof input.start !== "string" || !isValidDate(input.start) ||
    typeof input.end !== "string" || !isValidDate(input.end) ||
    input.end < input.start
  ) {
    return NextResponse.json({ error: "Enter a valid store and period date range." }, { status: 400 });
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const store = await client.query("SELECT id FROM stores WHERE id = $1 FOR UPDATE", [input.storeId]);
    if (!store.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "That store is not available." }, { status: 404 });
    }
    if (!store.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "That store is not available." }, { status: 404 });
    }
    const overlap = await client.query(
      `SELECT 1 FROM accounting_period_locks
       WHERE store_id = $1 AND period_start <= $3::date AND period_end >= $2::date
       LIMIT 1`,
      [input.storeId, input.start, input.end],
    );
    if (overlap.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This period overlaps an existing closed period." }, { status: 409 });
    }
    await closeAccountingPeriod(client, {
      storeId: input.storeId,
      start: input.start,
      end: input.end,
      closedBy: user.id,
    });
    await client.query("COMMIT");
    return NextResponse.json({ success: true }, { status: 201 });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Could not close accounting period.", error);
    return NextResponse.json({ error: "The accounting period could not be closed." }, { status: 503 });
  } finally {
    client.release();
  }
}

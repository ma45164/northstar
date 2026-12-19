import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
} from "@/lib/auth";
import { getPool } from "@/lib/db";
import { isRecord } from "@/lib/store-data";
import type { PoolClient } from "pg";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 16_000;

export async function PATCH(
  request: Request,
  context: { params: Promise<{ storeId: string }> },
) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for store updates.", error);
    return NextResponse.json({ error: "Store management is unavailable." }, { status: 503 });
  }
  if (!user || !hasCompanyWideReportAccess(user.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
  }

  const { storeId } = await context.params;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId)) {
    return NextResponse.json({ error: "Invalid store selection." }, { status: 400 });
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Store details exceed the size limit." }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Enter valid store details." }, { status: 400 });
  }
  if (
    !isRecord(body) ||
    typeof body.name !== "string" ||
    typeof body.type !== "string"
  ) {
    return NextResponse.json({ error: "Enter valid store details." }, { status: 400 });
  }
  const name = body.name.trim();
  const type = body.type.trim();
  if (!name || name.length > 80 || !type || type.length > 60) {
    return NextResponse.json({ error: "Enter a valid store name and type." }, { status: 400 });
  }

  let client: PoolClient;
  try {
    client = await getPool().connect();
  } catch (error) {
    console.error("Could not connect to the database to update a store.", error);
    return NextResponse.json({ error: "Store management is unavailable." }, { status: 503 });
  }
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE stores IN SHARE ROW EXCLUSIVE MODE");
    const duplicate = await client.query(
      "SELECT id FROM stores WHERE lower(name) = lower($1) AND id <> $2",
      [name, storeId],
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "A store with that name already exists." }, { status: 409 });
    }

    const updated = await client.query<{ id: string; name: string; type: string }>(
      `UPDATE stores SET name = $2, type = $3, updated_at = now()
       WHERE id = $1
       RETURNING id, name, type`,
      [storeId, name, type],
    );
    if (!updated.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "That store no longer exists." }, { status: 404 });
    }
    await client.query("COMMIT");
    return NextResponse.json({ success: true, store: updated.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Could not update store.", error);
    return NextResponse.json({ error: "The store could not be updated." }, { status: 503 });
  } finally {
    client.release();
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ storeId: string }> },
) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for store deletion.", error);
    return NextResponse.json({ error: "Store management is unavailable." }, { status: 503 });
  }
  if (!user || !hasCompanyWideReportAccess(user.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
  }

  const { storeId } = await context.params;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId)) {
    return NextResponse.json({ error: "Invalid store selection." }, { status: 400 });
  }

  let client: PoolClient;
  try {
    client = await getPool().connect();
  } catch (error) {
    console.error("Could not connect to the database to delete a store.", error);
    return NextResponse.json({ error: "Store management is unavailable." }, { status: 503 });
  }
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE stores IN SHARE ROW EXCLUSIVE MODE");
    const stores = await client.query<{ id: string }>(
      "SELECT id FROM stores ORDER BY id FOR UPDATE",
    );
    if (!stores.rows.some((store) => store.id === storeId)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "That store no longer exists." }, { status: 404 });
    }
    if (stores.rows.length <= 1) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "The last store cannot be deleted. Add another store first." },
        { status: 409 },
      );
    }

    await client.query("DELETE FROM stores WHERE id = $1", [storeId]);
    await client.query("COMMIT");
    return NextResponse.json({ success: true, storeId });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Could not delete store.", error);
    return NextResponse.json({ error: "The store could not be deleted." }, { status: 503 });
  } finally {
    client.release();
  }
}

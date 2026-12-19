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

function parseStore(value: unknown) {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.id) ||
    typeof value.name !== "string" ||
    typeof value.type !== "string"
  ) return null;

  const name = value.name.trim();
  const type = value.type.trim();
  if (!name || name.length > 80 || !type || type.length > 60) return null;
  return { id: value.id, name, type };
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for store creation.", error);
    return NextResponse.json({ error: "Store management is unavailable." }, { status: 503 });
  }
  if (!user || !hasCompanyWideReportAccess(user.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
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
  const store = parseStore(body);
  if (!store) {
    return NextResponse.json({ error: "Enter a valid store name, type, and ID." }, { status: 400 });
  }

  let client: PoolClient;
  try {
    client = await getPool().connect();
  } catch (error) {
    console.error("Could not connect to the database to create a store.", error);
    return NextResponse.json({ error: "Store management is unavailable." }, { status: 503 });
  }
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE stores IN SHARE ROW EXCLUSIVE MODE");
    const duplicate = await client.query(
      "SELECT id FROM stores WHERE lower(name) = lower($1)",
      [store.name],
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "A store with that name already exists." }, { status: 409 });
    }

    await client.query(
      "INSERT INTO stores (id, name, type) VALUES ($1, $2, $3)",
      [store.id, store.name, store.type],
    );
    await client.query(
      "INSERT INTO store_data_revisions (store_id, version) VALUES ($1, 0)",
      [store.id],
    );
    await client.query("COMMIT");
    return NextResponse.json({ success: true, store }, { status: 201 });
  } catch (error) {
    await client.query("ROLLBACK");
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      return NextResponse.json({ error: "A store with that ID already exists." }, { status: 409 });
    }
    console.error("Could not create store.", error);
    return NextResponse.json({ error: "The store could not be created." }, { status: 503 });
  } finally {
    client.release();
  }
}

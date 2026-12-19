import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
} from "@/lib/auth";
import { getPool } from "@/lib/db";

export const runtime = "nodejs";

const MAX_MIGRATION_BYTES = 20_000_000;
const MAX_ENTRIES_PER_STORE = 1_000;

type StoreImport = {
  id: string;
  name: string;
  type: string;
  data: Record<string, string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStores(value: unknown): StoreImport[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) return null;

  const stores: StoreImport[] = [];
  const storeIds = new Set<string>();
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.type !== "string" ||
      !isRecord(item.data)
    ) {
      return null;
    }

    if (
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.id) ||
      storeIds.has(item.id) ||
      item.name.trim().length === 0 ||
      item.name.length > 80 ||
      item.type.trim().length === 0 ||
      item.type.length > 60
    ) {
      return null;
    }
    storeIds.add(item.id);

    const entries = Object.entries(item.data);
    if (
      entries.length > MAX_ENTRIES_PER_STORE ||
      entries.some(
        ([key, entry]) =>
          key.length === 0 ||
          key.length > 160 ||
          typeof entry !== "string" ||
          entry.length > 5_000_000,
      )
    ) {
      return null;
    }

    stores.push({
      id: item.id,
      name: item.name.trim(),
      type: item.type.trim(),
      data: Object.fromEntries(entries) as Record<string, string>,
    });
  }

  return stores;
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for browser data migration.", error);
    return NextResponse.json({ error: "Browser data migration is unavailable." }, { status: 503 });
  }
  if (!user) {
    return NextResponse.json({ error: "Sign in before importing browser data." }, { status: 401 });
  }
  if (!hasCompanyWideReportAccess(user.role)) {
    return NextResponse.json(
      { error: "Only an Owner or Admin can import data for all stores." },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_MIGRATION_BYTES) {
      return NextResponse.json({ error: "The browser data export is too large." }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid browser data export." }, { status: 400 });
  }

  if (!isRecord(body)) {
    return NextResponse.json({ error: "Invalid browser data export." }, { status: 400 });
  }
  const stores = parseStores(body.stores);
  if (!stores) {
    return NextResponse.json({ error: "The browser data export has invalid store records." }, { status: 400 });
  }

  const totalBytes = Buffer.byteLength(JSON.stringify(stores), "utf8");
  if (totalBytes > MAX_MIGRATION_BYTES) {
    return NextResponse.json({ error: "The browser data export is too large." }, { status: 413 });
  }

  try {
    const pool = getPool();
    const client = await pool.connect();
    let recordsImported = 0;
    try {
      await client.query("BEGIN");
      for (const store of stores.slice().sort((left, right) => left.id.localeCompare(right.id))) {
        await client.query(
          `INSERT INTO stores (id, name, type, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (id) DO UPDATE
           SET name = EXCLUDED.name, type = EXCLUDED.type, updated_at = now()`,
          [store.id, store.name, store.type],
        );
        await client.query(
          `INSERT INTO store_data_revisions (store_id, version, updated_at)
           VALUES ($1, 0, now())
           ON CONFLICT (store_id) DO NOTHING`,
          [store.id],
        );
        await client.query(
          "SELECT version FROM store_data_revisions WHERE store_id = $1 FOR UPDATE",
          [store.id],
        );

        for (const [key, value] of Object.entries(store.data)) {
          await client.query(
            `INSERT INTO store_data (store_id, storage_key, value, updated_at)
             VALUES ($1, $2, $3, now())
             ON CONFLICT (store_id, storage_key) DO UPDATE
             SET value = EXCLUDED.value, updated_at = now()`,
            [store.id, key, value],
          );
          await client.query(
            "DELETE FROM store_data_tombstones WHERE store_id = $1 AND storage_key = $2",
            [store.id, key],
          );
          recordsImported += 1;
        }
        await client.query(
          `UPDATE store_data_revisions
           SET version = version + 1, updated_at = now()
           WHERE store_id = $1`,
          [store.id],
        );
        const revision = await client.query<{ version: string }>(
          "SELECT version FROM store_data_revisions WHERE store_id = $1",
          [store.id],
        );
        await client.query(
          "SELECT pg_notify('northstar_store_data', $1)",
          [JSON.stringify({ storeId: store.id, version: Number(revision.rows[0].version) })],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    return NextResponse.json({
      success: true,
      storesImported: stores.length,
      recordsImported,
      browserCopiesRetained: true,
    });
  } catch (error) {
    console.error("Browser data migration failed.", error);
    return NextResponse.json(
      { error: "The browser data could not be imported. No browser data was deleted." },
      { status: 503 },
    );
  }
}

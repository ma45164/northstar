import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
} from "@/lib/auth";
import { getPool } from "@/lib/db";
import {
  roleCanReadStoreKey,
  roleCanWriteStoreKey,
  STORE_DATA_KEYS,
} from "@/lib/store-data";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ error: "Sign in to load store data." }, { status: 401 });
    }

    const pool = getPool();
    const limitedRole = !hasCompanyWideReportAccess(user.role);
    const cashierDataKeys = limitedRole
      ? STORE_DATA_KEYS.filter((key) => roleCanReadStoreKey(user, key))
      : [...STORE_DATA_KEYS];
    const cashierSyncKeys = limitedRole
      ? STORE_DATA_KEYS.filter((key) => roleCanWriteStoreKey(user, key))
      : [...STORE_DATA_KEYS];
    const permissionPayload = {
      canManageCredit: user.canManageCredit,
      cashierPermissions: limitedRole ? user.permissions : null,
      cashierDataKeys: limitedRole ? cashierDataKeys : null,
      cashierSyncKeys: limitedRole ? cashierSyncKeys : null,
    };
    const url = new URL(request.url);
    const requestedStoreId = url.searchParams.get("storeId");
    if (requestedStoreId !== null) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(requestedStoreId)) {
        return NextResponse.json({ error: "Invalid store selection." }, { status: 400 });
      }
      if (
        !hasCompanyWideReportAccess(user.role) &&
        !user.stores.some((store) => store.id === requestedStoreId)
      ) {
        return NextResponse.json({ error: "You can only view your assigned store." }, { status: 403 });
      }
      const current = await pool.query<{ version: string }>(
        `SELECT store_data_revisions.version
         FROM stores
         LEFT JOIN store_data_revisions ON store_data_revisions.store_id = stores.id
         WHERE stores.id = $1`,
        [requestedStoreId],
      );
      if (!current.rowCount) {
        return NextResponse.json({ error: "That store is not available in the database." }, { status: 404 });
      }
      const version = Number(current.rows[0].version || 0);
      if (!Number.isSafeInteger(version) || version < 0) {
        throw new Error("Store data has an invalid revision.");
      }
      return NextResponse.json(
        {
          storeId: requestedStoreId,
          version,
          permissions: {
            ...permissionPayload,
          },
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const stores = hasCompanyWideReportAccess(user.role)
      ? await pool.query<{ id: string; name: string; type: string }>(
          "SELECT id, name, type FROM stores ORDER BY name",
        )
      : { rows: user.stores };
    const storeIds = stores.rows.map((store) => store.id);
    if (!storeIds.length) {
      return NextResponse.json(
        {
          stores: [],
          permissions: {
            ...permissionPayload,
          },
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const [records, tombstones, revisions] = await Promise.all([
      pool.query<{ store_id: string; storage_key: string; value: string }>(
        `SELECT store_id, storage_key, value
         FROM store_data
         WHERE store_id = ANY($1::text[]) AND storage_key = ANY($2::text[])`,
        [storeIds, STORE_DATA_KEYS],
      ),
      pool.query<{ store_id: string; storage_key: string }>(
        `SELECT store_id, storage_key
         FROM store_data_tombstones
         WHERE store_id = ANY($1::text[]) AND storage_key = ANY($2::text[])`,
        [storeIds, STORE_DATA_KEYS],
      ),
      pool.query<{ store_id: string; version: string }>(
        `SELECT store_id, version
         FROM store_data_revisions
         WHERE store_id = ANY($1::text[])`,
        [storeIds],
      ),
    ]);

    const dataByStore = new Map<string, Record<string, string | null>>();
    for (const record of records.rows) {
      const storeData = dataByStore.get(record.store_id) ?? {};
      storeData[record.storage_key] = record.value;
      dataByStore.set(record.store_id, storeData);
    }
    for (const tombstone of tombstones.rows) {
      const storeData = dataByStore.get(tombstone.store_id) ?? {};
      storeData[tombstone.storage_key] = null;
      dataByStore.set(tombstone.store_id, storeData);
    }
    if (limitedRole) {
      const readableKeys = new Set(cashierDataKeys);
      dataByStore.forEach((storeData) => {
        Object.keys(storeData).forEach((key) => {
          if (!readableKeys.has(key as (typeof STORE_DATA_KEYS)[number])) delete storeData[key];
        });
      });
      for (const [storeId, storeData] of dataByStore) {
        if (!Object.keys(storeData).length) dataByStore.delete(storeId);
      }
    }
    const versionByStore = new Map(
      revisions.rows.map((revision) => [revision.store_id, Number(revision.version)]),
    );

    return NextResponse.json({
      permissions: {
        ...permissionPayload,
      },
      stores: stores.rows.map((store) => ({
        ...store,
        version: versionByStore.get(store.id) ?? 0,
        hasData: dataByStore.has(store.id),
        data: dataByStore.get(store.id) ?? {},
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not load synchronized store data.", error);
    return NextResponse.json(
      { error: "Store data could not be loaded from the database." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

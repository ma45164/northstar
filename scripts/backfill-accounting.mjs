import pg from "pg";
import { backfillAccountingStore } from "../lib/accounting.ts";

const { Pool } = pg;
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL before importing accounting history.");

const sourceKeys = [
  "northstar-inventory-data",
  "northstar-pos-sales",
  "northstar-purchases",
  "northstar-report-expenses",
  "northstar-customers",
];
const pool = new Pool({
  connectionString: databaseUrl,
  connectionTimeoutMillis: 5_000,
});

try {
  const stores = await pool.query("SELECT id FROM stores ORDER BY id");
  let processed = 0;
  for (const store of stores.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const data = await client.query(
        `SELECT storage_key, value FROM store_data
         WHERE store_id = $1 AND storage_key = ANY($2::text[])`,
        [store.id, sourceKeys],
      );
      const snapshot = Object.fromEntries(data.rows.map((row) => [row.storage_key, row.value]));
      await backfillAccountingStore(client, store.id, snapshot);
      await client.query("COMMIT");
      processed += 1;
      console.log(`Accounting history imported for ${store.id}.`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`Accounting history import failed for ${store.id}: ${error instanceof Error ? error.message : "unknown error"}`);
    } finally {
      client.release();
    }
  }
  console.log(`Accounting history import completed for ${processed} store(s). Re-run safely to verify or resume.`);
} finally {
  await pool.end();
}

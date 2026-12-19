import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import migrationNames from "@/db/migrations/manifest.json";
import { getPool, isMissingDatabaseSchema } from "@/lib/db";
import { hashPassword } from "@/lib/security";

const OWNER_SETUP_LOCK_ID = "1574682053";

export async function requiresFirstOwnerSetup(): Promise<boolean> {
  try {
    const result = await getPool().query<{
      has_users: boolean;
      owner_setup_required: boolean;
    }>(
      `SELECT EXISTS (SELECT 1 FROM users LIMIT 1) AS has_users,
              application_setup_state.owner_setup_required
       FROM application_setup_state
       WHERE application_setup_state.id = 1`,
    );
    const state = result.rows[0];
    if (!state?.has_users) {
      return process.env.NORTHSTAR_ELECTRON_DESKTOP === "1" ||
        state?.owner_setup_required === true;
    }
    return false;
  } catch (error) {
    if (isMissingDatabaseSchema(error) && process.env.NORTHSTAR_ELECTRON_DESKTOP === "1") return true;
    throw error;
  }
}

export async function createFirstOwner(input: {
  email: string;
  fullName: string;
  password: string;
}): Promise<string | null> {
  const client = await getPool().connect();
  let lockAcquired = false;

  try {
    await client.query(`SELECT pg_advisory_lock(${OWNER_SETUP_LOCK_ID}::bigint)`);
    lockAcquired = true;

    const migrationsDirectory = path.join(process.cwd(), "db", "migrations");
    for (const migrationName of migrationNames) {
      const migration = await readFile(
        path.join(migrationsDirectory, migrationName),
        "utf8",
      );
      await client.query(migration);
    }

    await client.query("BEGIN");
    let transactionOpen = true;
    try {
      await client.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
      const existingUsers = await client.query("SELECT id FROM users LIMIT 1");
      if (existingUsers.rowCount) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return null;
      }
      const setupState = await client.query<{ owner_setup_required: boolean }>(
        "SELECT owner_setup_required FROM application_setup_state WHERE id = 1 FOR UPDATE",
      );
      if (process.env.NORTHSTAR_ELECTRON_DESKTOP !== "1" &&
          setupState.rows[0]?.owner_setup_required !== true) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return null;
      }

      await client.query(
        `INSERT INTO stores (id, name, type)
         VALUES
           ('downtown-store', 'Downtown Store', 'Retail location'),
           ('main-branch', 'Main Branch', 'Retail location')
         ON CONFLICT (id) DO NOTHING`,
      );

      const userId = randomUUID();
      const passwordHash = await hashPassword(input.password);
      await client.query(
        `INSERT INTO users (id, username, email, full_name, password_hash, role)
         VALUES ($1, $2, $2, $3, $4, 'owner')`,
        [userId, input.email, input.fullName, passwordHash],
      );
      await client.query(
        `UPDATE application_setup_state
         SET owner_setup_required = false, updated_at = now()
         WHERE id = 1`,
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return userId;
    } catch (error) {
      if (transactionOpen) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Could not roll back initial Owner setup.", rollbackError);
        }
      }
      throw error;
    }
  } finally {
    try {
      if (lockAcquired) {
        await client.query(`SELECT pg_advisory_unlock(${OWNER_SETUP_LOCK_ID}::bigint)`);
      }
    } finally {
      client.release();
    }
  }
}

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { randomUUID, scrypt as scryptCallback, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";

const { Pool } = pg;
const scrypt = promisify(scryptCallback);
const databaseUrl = process.env.DATABASE_URL;
const email = process.env.OWNER_EMAIL?.trim().toLowerCase();
const password = process.env.OWNER_PASSWORD;
const fullName = process.env.OWNER_NAME?.trim() || "Business Owner";

if (!databaseUrl) throw new Error("Set DATABASE_URL before running database setup.");
let parsedDatabaseUrl;
try {
  parsedDatabaseUrl = new URL(databaseUrl);
} catch {
  throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
}
if (!["postgres:", "postgresql:"].includes(parsedDatabaseUrl.protocol)) {
  throw new Error("DATABASE_URL must be a PostgreSQL connection URL beginning with postgres:// or postgresql://, not an HTTP/API URL.");
}
if (
  parsedDatabaseUrl.hostname.toLowerCase() === "host" ||
  decodeURIComponent(parsedDatabaseUrl.username).toLowerCase() === "user" ||
  decodeURIComponent(parsedDatabaseUrl.password).toLowerCase() === "password" ||
  parsedDatabaseUrl.pathname.replace(/^\/+/, "").toLowerCase() === "database"
) {
  throw new Error("Replace the example placeholders in DATABASE_URL with your PostgreSQL connection details.");
}
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error("Set OWNER_EMAIL to a valid email address before database setup.");
}
if (
  !password ||
  password.length < 12 ||
  password.length > 200 ||
  email === "owner@example.com" ||
  password.toLowerCase().startsWith("replace-with-")
) {
  if (email === "owner@example.com" || password?.toLowerCase().startsWith("replace-with-")) {
    throw new Error("Replace the example Owner email and password in .env.local before setup.");
  }
  throw new Error("OWNER_PASSWORD must be between 12 and 200 characters.");
}
if (fullName.length > 120) throw new Error("OWNER_NAME must be 120 characters or fewer.");

const pool = new Pool({
  connectionString: databaseUrl,
  connectionTimeoutMillis: 5_000,
});
const migrationManifestPath = fileURLToPath(
  new URL("../db/migrations/manifest.json", import.meta.url),
);
const migrationNames = JSON.parse(await readFile(migrationManifestPath, "utf8"));

try {
  for (const migrationName of migrationNames) {
    const migrationPath = fileURLToPath(
      new URL(`../db/migrations/${migrationName}`, import.meta.url),
    );
    const migration = await readFile(migrationPath, "utf8");
    await pool.query(migration);
  }

  await pool.query(
    `INSERT INTO stores (id, name, type)
     VALUES
       ('downtown-store', 'Downtown Store', 'Retail location'),
       ('main-branch', 'Main Branch', 'Retail location')
     ON CONFLICT (id) DO NOTHING`,
  );

  const existingOwner = await pool.query(
    "SELECT id FROM users WHERE role = 'owner' LIMIT 1",
  );
  if (existingOwner.rowCount) {
    console.log("Database schema is ready. An Owner already exists; no account was changed.");
  } else {
    const salt = randomBytes(16).toString("hex");
    const derivedKey = await scrypt(password, salt, 64, {
      N: 16_384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    });
    const passwordHash = `scrypt$${salt}$${derivedKey.toString("hex")}`;

    await pool.query(
      `INSERT INTO users (id, username, email, full_name, password_hash, role)
       VALUES ($1, $2, $2, $3, $4, 'owner')`,
      [randomUUID(), email, fullName, passwordHash],
    );
    console.log(`Database schema is ready and the initial Owner account was created for ${email}.`);
  }

  await pool.query(
    `UPDATE application_setup_state
     SET owner_setup_required = false, updated_at = now()
     WHERE id = 1`,
  );
} finally {
  await pool.end();
}

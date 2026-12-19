import { Pool } from "pg";

declare global {
  // eslint-disable-next-line no-var
  var northstarPostgresPool: Pool | undefined;
}

export function getPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }

  if (!globalThis.northstarPostgresPool) {
    globalThis.northstarPostgresPool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      ssl:
        process.env.NODE_ENV === "production" &&
        !connectionString.includes("localhost") &&
        !connectionString.includes("127.0.0.1")
          ? { rejectUnauthorized: true }
          : undefined,
    });
  }

  return globalThis.northstarPostgresPool;
}

export function isMissingDatabaseSchema(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "42P01"
  );
}

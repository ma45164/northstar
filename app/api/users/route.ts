import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
  type UserRole,
} from "@/lib/auth";
import { getPool } from "@/lib/db";
import { ALL_PERMISSION_KEYS, normalizeCashierPermissions } from "@/lib/permissions";
import { hashPassword } from "@/lib/security";

export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function GET() {
  try {
    const user = await getAuthenticatedUser();
    if (!user || !hasCompanyWideReportAccess(user.role)) {
      return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
    }

    const pool = getPool();
    const result = await pool.query<{
      id: string;
      username: string;
      full_name: string;
      role: UserRole;
      permissions: unknown;
      enabled: boolean;
      created_at: Date;
      last_access_at: Date | null;
      stores: Array<{ id: string; name: string; type: string }> | null;
    }>(
      `SELECT users.id, users.username, users.full_name, users.role, users.permissions, users.enabled,
         users.created_at, users.last_access_at,
         COALESCE(
           json_agg(json_build_object('id', stores.id, 'name', stores.name, 'type', stores.type))
             FILTER (WHERE stores.id IS NOT NULL),
           '[]'::json
         ) AS stores
       FROM users
       LEFT JOIN store_memberships ON store_memberships.user_id = users.id
       LEFT JOIN stores ON stores.id = store_memberships.store_id
       GROUP BY users.id
       ORDER BY users.created_at`,
    );
    const stores = await pool.query<{ id: string; name: string; type: string }>(
      "SELECT id, name, type FROM stores ORDER BY name",
    );
    const roles = await pool.query<{ key: string; name: string; is_system: boolean }>(
      "SELECT role_key AS key, name, is_system FROM user_roles ORDER BY is_system DESC, name",
    );

    const users = result.rows.map((account) => ({
      ...account,
      permissions: hasCompanyWideReportAccess(account.role)
        ? []
        : normalizeCashierPermissions(account.permissions),
    }));
    return NextResponse.json({
      users,
      stores: stores.rows,
      roles: roles.rows.map(({ key, name, is_system }) => ({ key, name, isSystem: is_system })),
    });
  } catch (error) {
    console.error("Could not load user assignments.", error);
    return NextResponse.json(
      { error: "User assignments could not be loaded." },
      { status: 503 },
    );
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let actor;
  try {
    actor = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for user creation.", error);
    return NextResponse.json({ error: "User management is unavailable." }, { status: 503 });
  }
  if (!actor || !hasCompanyWideReportAccess(actor.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Enter valid account details." }, { status: 400 });
  }

  if (
    !isRecord(body) ||
    typeof body.fullName !== "string" ||
    typeof body.username !== "string" ||
    typeof body.password !== "string" ||
    typeof body.role !== "string" ||
    !Array.isArray(body.permissions) ||
    !body.permissions.every((permission) => typeof permission === "string" && ALL_PERMISSION_KEYS.has(permission)) ||
    !Array.isArray(body.storeIds) ||
    !body.storeIds.every((storeId) => typeof storeId === "string")
  ) {
    return NextResponse.json({ error: "Enter valid account details." }, { status: 400 });
  }

  const fullName = body.fullName.trim();
  const username = body.username.trim().toLowerCase();
  const password = body.password;
  const role: UserRole = body.role;
  const isPrivilegedRole = hasCompanyWideReportAccess(role);
  const permissions = isPrivilegedRole ? [] : normalizeCashierPermissions(body.permissions);
  const canManageCredit = permissions.includes("pos.credit_payment");
  const storeIds = [...new Set(body.storeIds as string[])];
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    return NextResponse.json(
      { error: "Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens." },
      { status: 400 },
    );
  }
  if (password.length < 5 || password.length > 200) {
    return NextResponse.json(
      { error: "Password must be between 5 and 200 characters." },
      { status: 400 },
    );
  }
  if (
    fullName.length < 2 ||
    fullName.length > 120 ||
    storeIds.length > 20 ||
    storeIds.some((storeId) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId))
  ) {
    return NextResponse.json({ error: "Some account details are invalid." }, { status: 400 });
  }

  try {
    if ((role === "owner" || role === "admin") && actor.role !== "owner") {
      return NextResponse.json({ error: "Only an Owner can create Owner or Admin accounts." }, { status: 403 });
    }
    if (!isPrivilegedRole) {
      const roleExists = await getPool().query(
        "SELECT 1 FROM user_roles WHERE role_key = $1",
        [role],
      );
      if (!roleExists.rowCount) {
        return NextResponse.json({ error: "Choose an available role." }, { status: 400 });
      }
    }
    if ((role === "admin" || role === "owner") && storeIds.length > 0) {
      return NextResponse.json({ error: "Owner and Admin accounts already have company-wide store access." }, { status: 400 });
    }
    if (!isPrivilegedRole && storeIds.length !== 1) {
      return NextResponse.json({ error: "Assign exactly one store to this role." }, { status: 400 });
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (storeIds.length > 0) {
        const stores = await client.query(
          "SELECT id FROM stores WHERE id = ANY($1)",
          [storeIds],
        );
        if (stores.rowCount !== storeIds.length) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Choose only stores that exist in the database." }, { status: 400 });
        }
      }

      const passwordHash = await hashPassword(password);
      const userId = randomUUID();
      await client.query(
        `INSERT INTO users (id, username, full_name, password_hash, role, can_manage_credit, permissions)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [userId, username, fullName, passwordHash, role, canManageCredit, JSON.stringify(permissions)],
      );
      for (const storeId of storeIds) {
        await client.query(
          "INSERT INTO store_memberships (user_id, store_id) VALUES ($1, $2)",
          [userId, storeId],
        );
      }
      await client.query("COMMIT");
      return NextResponse.json({ success: true, userId }, { status: 201 });
    } catch (error) {
      await client.query("ROLLBACK");
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "23505"
      ) {
        return NextResponse.json({ error: "An account with that username already exists." }, { status: 409 });
      }
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Could not create a user account.", error);
    return NextResponse.json(
      { error: "The account could not be created." },
      { status: 503 },
    );
  }
}

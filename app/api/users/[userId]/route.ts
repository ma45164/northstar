import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
  type UserRole,
} from "@/lib/auth";
import { getPool } from "@/lib/db";
import { ALL_PERMISSION_KEYS, normalizeCashierPermissions } from "@/lib/permissions";

export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ userId: string }> },
) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let actor;
  try {
    actor = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for user updates.", error);
    return NextResponse.json({ error: "User management is unavailable." }, { status: 503 });
  }
  if (!actor || !hasCompanyWideReportAccess(actor.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
  }

  const { userId } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return NextResponse.json({ error: "Invalid user account." }, { status: 400 });
  }
  if (userId === actor.id) {
    return NextResponse.json({ error: "You cannot change your own account access here." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Enter valid access settings." }, { status: 400 });
  }
  if (
    !isRecord(body) ||
    typeof body.role !== "string" ||
    !body.role ||
    body.role === "owner" ||
    typeof body.enabled !== "boolean" ||
    !Array.isArray(body.permissions) ||
    !body.permissions.every((permission) => typeof permission === "string" && ALL_PERMISSION_KEYS.has(permission)) ||
    !Array.isArray(body.storeIds) ||
    !body.storeIds.every((storeId) => typeof storeId === "string")
  ) {
    return NextResponse.json({ error: "Enter valid access settings." }, { status: 400 });
  }

  const role: UserRole = body.role;
  const isPrivilegedRole = hasCompanyWideReportAccess(role);
  const permissions = isPrivilegedRole ? [] : normalizeCashierPermissions(body.permissions);
  const canManageCredit = permissions.includes("pos.credit_payment");
  const storeIds = [...new Set(body.storeIds as string[])];
  if (
    storeIds.length > 20 ||
    storeIds.some((storeId) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId)) ||
    (isPrivilegedRole && storeIds.length > 0) ||
    (!isPrivilegedRole && storeIds.length !== 1)
  ) {
    return NextResponse.json({ error: "Choose a valid role and store assignment." }, { status: 400 });
  }
  if (actor.role === "admin" && role === "admin") {
    return NextResponse.json({ error: "Only an Owner can assign the Admin role." }, { status: 403 });
  }
  if (!isPrivilegedRole) {
    try {
      const roleExists = await getPool().query(
        "SELECT 1 FROM user_roles WHERE role_key = $1",
        [role],
      );
      if (!roleExists.rowCount) {
        return NextResponse.json({ error: "Choose an available role." }, { status: 400 });
      }
    } catch (error) {
      console.error("Could not validate the selected role.", error);
      return NextResponse.json({ error: "User access could not be updated." }, { status: 503 });
    }
  }

  let client;
  try {
    client = await getPool().connect();
  } catch (error) {
    console.error("Could not connect to PostgreSQL for user access update.", error);
    return NextResponse.json({ error: "User access could not be updated." }, { status: 503 });
  }
  try {
    await client.query("BEGIN");
    const targetResult = await client.query<{ role: UserRole }>(
      "SELECT role FROM users WHERE id = $1 FOR UPDATE",
      [userId],
    );
    const target = targetResult.rows[0];
    if (!target) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "User account was not found." }, { status: 404 });
    }
    if (target.role === "owner") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Owner access cannot be changed here." }, { status: 403 });
    }
    if (actor.role === "admin" && target.role === "admin") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Admins cannot change another Admin account." }, { status: 403 });
    }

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

    await client.query(
      "UPDATE users SET role = $1, enabled = $2, can_manage_credit = $3, permissions = $4::jsonb WHERE id = $5",
      [role, body.enabled, canManageCredit, JSON.stringify(permissions), userId],
    );
    await client.query("DELETE FROM store_memberships WHERE user_id = $1", [userId]);
    for (const storeId of storeIds) {
      await client.query(
        "INSERT INTO store_memberships (user_id, store_id) VALUES ($1, $2)",
        [userId, storeId],
      );
    }
    if (!body.enabled) {
      await client.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
    }
    await client.query("COMMIT");
    return NextResponse.json({ success: true });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Could not update user access.", error);
    return NextResponse.json({ error: "User access could not be updated." }, { status: 503 });
  } finally {
    client.release();
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ userId: string }> },
) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let actor;
  try {
    actor = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for user deletion.", error);
    return NextResponse.json({ error: "User management is unavailable." }, { status: 503 });
  }
  if (!actor || !hasCompanyWideReportAccess(actor.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
  }

  const { userId } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return NextResponse.json({ error: "Invalid user account." }, { status: 400 });
  }
  if (userId === actor.id) {
    return NextResponse.json({ error: "You cannot delete your own account." }, { status: 403 });
  }

  let client;
  try {
    client = await getPool().connect();
  } catch (error) {
    console.error("Could not connect to PostgreSQL for user deletion.", error);
    return NextResponse.json({ error: "The user account could not be deleted." }, { status: 503 });
  }

  try {
    await client.query("BEGIN");
    const targetResult = await client.query<{ role: UserRole }>(
      "SELECT role FROM users WHERE id = $1 FOR UPDATE",
      [userId],
    );
    const target = targetResult.rows[0];
    if (!target) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "User account was not found." }, { status: 404 });
    }
    if (target.role === "owner") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The Owner account cannot be deleted here." }, { status: 403 });
    }
    if (actor.role === "admin" && target.role === "admin") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Only an Owner can delete an Admin account." }, { status: 403 });
    }

    await client.query("DELETE FROM users WHERE id = $1", [userId]);
    await client.query("COMMIT");
    return NextResponse.json({ success: true });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Could not delete user account.", error);
    return NextResponse.json({ error: "The user account could not be deleted." }, { status: 503 });
  } finally {
    client.release();
  }
}

import { cookies } from "next/headers";
import { getPool } from "@/lib/db";
import {
  isSameOriginMutationRequest,
  isSecureNetworkRequest,
} from "@/lib/network-proxy-auth";
import { normalizeCashierPermissions } from "@/lib/permissions";
import { createSessionToken, hashSessionToken } from "@/lib/security";

export const SESSION_COOKIE_NAME = "northstar_session";
export const SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 7;

export type UserRole = string;

export type AuthorizedStore = {
  id: string;
  name: string;
  type: string;
};

export type AuthenticatedUser = {
  id: string;
  username: string;
  fullName: string;
  role: UserRole;
  roleName: string;
  permissions: string[];
  canManageCredit: boolean;
  stores: AuthorizedStore[];
};

export function hasCompanyWideReportAccess(role: string): boolean {
  return role === "owner" || role === "admin";
}

export function hasPermission(user: AuthenticatedUser, permission: string): boolean {
  if (hasCompanyWideReportAccess(user.role)) return true;
  const moduleAccess = permission.split(".")[0] + ".access";
  return user.permissions.includes(permission) &&
    (permission === moduleAccess || user.permissions.includes(moduleAccess));
}

export function isSameOriginMutation(request: Request): boolean {
  return isSameOriginMutationRequest(request);
}

export function isSecureRequest(request: Request): boolean {
  return isSecureNetworkRequest(request);
}

export function shouldUseSecureSessionCookie(request: Request): boolean {
  if (isSecureRequest(request)) return true;

  try {
    const requestHost = request.headers.get("host");
    const hostname = new URL(
      requestHost ? `http://${requestHost}` : request.url,
    ).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
      return false;
    }
  } catch {
    return process.env.NODE_ENV === "production";
  }

  return process.env.NODE_ENV === "production";
}

export async function createSession(userId: string): Promise<string> {
  const token = createSessionToken();
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + SESSION_LIFETIME_SECONDS * 1000);

  await getPool().query(
    `WITH inserted_session AS (
       INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, $3)
       RETURNING user_id
     )
     UPDATE users
     SET last_access_at = now()
     FROM inserted_session
     WHERE users.id = inserted_session.user_id`,
    [tokenHash, userId, expiresAt],
  );

  return token;
}

export async function getAuthenticatedUser(): Promise<AuthenticatedUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) return null;

  const tokenHash = hashSessionToken(token);
  const pool = getPool();
  const result = await pool.query<{
    id: string;
    username: string;
    full_name: string;
    role: UserRole;
    role_name: string | null;
    permissions: unknown;
  }>(
    `SELECT users.id, users.username, users.full_name, users.role, user_roles.name AS role_name, users.permissions
     FROM sessions
     JOIN users ON users.id = sessions.user_id
     LEFT JOIN user_roles ON user_roles.role_key = users.role
     WHERE sessions.token_hash = $1
       AND sessions.expires_at > now()
       AND users.enabled = true`,
    [tokenHash],
  );

  const user = result.rows[0];
  if (!user) return null;
  const permissions = hasCompanyWideReportAccess(user.role)
    ? []
    : normalizeCashierPermissions(user.permissions);

  const memberships = await pool.query<AuthorizedStore>(
    `SELECT stores.id, stores.name, stores.type
     FROM store_memberships
     JOIN stores ON stores.id = store_memberships.store_id
     WHERE store_memberships.user_id = $1
     ORDER BY stores.name`,
    [user.id],
  );

  return {
    id: user.id,
    username: user.username,
    fullName: user.full_name,
    role: user.role,
    roleName: user.role_name ?? (
      user.role === "owner" ? "Owner" : user.role === "admin" ? "Admin" : user.role.replace(/_/g, " ")
    ),
    permissions,
    canManageCredit: hasCompanyWideReportAccess(user.role) ||
      (permissions.includes("pos.access") && permissions.includes("pos.credit_payment")),
    stores: memberships.rows,
  };
}

export async function deleteCurrentSession(): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) return;

  await getPool().query("DELETE FROM sessions WHERE token_hash = $1", [
    hashSessionToken(token),
  ]);
}

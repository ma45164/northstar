import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  isSameOriginMutation,
  shouldUseSecureSessionCookie,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";
import { getPool } from "@/lib/db";
import type { PoolClient } from "pg";

export const runtime = "nodejs";
const RESET_CONFIRMATION = "RESET EVERYTHING";
const OWNER_SETUP_LOCK_ID = "1574682053";

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for the global reset.", error);
    return NextResponse.json({ error: "The global reset is unavailable." }, { status: 503 });
  }
  if (!user || user.role !== "owner") {
    return NextResponse.json({ error: "Owner access is required to reset everything." }, { status: 403 });
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > 2_000) {
      return NextResponse.json({ error: "Invalid reset confirmation." }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid reset confirmation." }, { status: 400 });
  }
  if (
    typeof body !== "object" || body === null || Array.isArray(body) ||
    !("confirmation" in body) || body.confirmation !== RESET_CONFIRMATION
  ) {
    return NextResponse.json({ error: "Type RESET EVERYTHING to confirm this action." }, { status: 400 });
  }

  let client: PoolClient;
  try {
    client = await getPool().connect();
  } catch (error) {
    console.error("Could not connect to the database for the global reset.", error);
    return NextResponse.json({ error: "The global reset is unavailable." }, { status: 503 });
  }

  let lockAcquired = false;
  try {
    await client.query(`SELECT pg_advisory_lock(${OWNER_SETUP_LOCK_ID}::bigint)`);
    lockAcquired = true;
    await client.query("BEGIN");
    await client.query("LOCK TABLE users, stores IN ACCESS EXCLUSIVE MODE");
    const owner = await client.query<{ role: string }>(
      "SELECT role FROM users WHERE id = $1 FOR UPDATE",
      [user.id],
    );
    if (owner.rows[0]?.role !== "owner") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Owner access is required to reset everything." }, { status: 403 });
    }

    await client.query(
      `UPDATE application_setup_state
       SET owner_setup_required = true, updated_at = now()
       WHERE id = 1`,
    );
    await client.query("DELETE FROM stores");
    await client.query("DELETE FROM users");
    await client.query("DELETE FROM user_roles WHERE is_system = false");
    await client.query(
      `UPDATE sale_email_settings
       SET recipient_email = '', enabled = false, smtp_host = '', smtp_port = 465,
           smtp_secure = true, smtp_user = '', smtp_password_encrypted = '',
           smtp_from_email = '', updated_at = now()
       WHERE id = 1`,
    );
    await client.query("COMMIT");

    const response = NextResponse.json({ success: true });
    response.cookies.set(SESSION_COOKIE_NAME, "", {
      httpOnly: true,
      secure: shouldUseSecureSessionCookie(request),
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
    return response;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Could not roll back the global reset.", rollbackError);
    }
    console.error("Could not reset all Northstar data.", error);
    return NextResponse.json({ error: "Everything could not be reset. No data was intentionally cleared." }, { status: 503 });
  } finally {
    try {
      if (lockAcquired) {
        await client.query(`SELECT pg_advisory_unlock(${OWNER_SETUP_LOCK_ID}::bigint)`);
      }
    } catch (error) {
      console.error("Could not release the Owner setup lock after global reset.", error);
    } finally {
      client.release();
    }
  }
}

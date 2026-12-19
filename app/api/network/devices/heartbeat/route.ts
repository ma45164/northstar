import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  isSameOriginMutation,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";
import { getPool } from "@/lib/db";
import { hashSessionToken } from "@/lib/security";

export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify the active LAN device.", error);
    return NextResponse.json({ error: "Device registration is unavailable." }, { status: 503 });
  }
  if (!user) {
    return NextResponse.json({ error: "Sign in to register this device." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Device details are invalid." }, { status: 400 });
  }
  if (
    !isRecord(body) ||
    typeof body.deviceId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.deviceId) ||
    typeof body.name !== "string" ||
    body.name.trim().length < 1 ||
    body.name.trim().length > 80
  ) {
    return NextResponse.json({ error: "Device details are invalid." }, { status: 400 });
  }

  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
    return NextResponse.json({ error: "Sign in to register this device." }, { status: 401 });
  }

  const clientAddress = (request.headers.get("x-northstar-lan-ip") ?? "Unknown")
    .replace(/^::ffff:/, "")
    .slice(0, 80);
  const userAgent = (request.headers.get("user-agent") ?? "").slice(0, 500);

  try {
    const result = await getPool().query(
      `WITH current_session AS (
         UPDATE sessions
         SET device_id = $1, device_name = $2
         WHERE token_hash = $3 AND user_id = $4 AND expires_at > now()
         RETURNING user_id
       )
       INSERT INTO network_devices (device_id, user_id, name, ip_address, user_agent)
       SELECT $1, current_session.user_id, $2, $5, $6
       FROM current_session
       ON CONFLICT (device_id) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           name = EXCLUDED.name,
           ip_address = EXCLUDED.ip_address,
           user_agent = EXCLUDED.user_agent,
           last_seen_at = now()
       RETURNING device_id`,
      [
        body.deviceId.toLowerCase(),
        body.name.trim(),
        hashSessionToken(token),
        user.id,
        clientAddress,
        userAgent,
      ],
    );
    if (!result.rowCount) {
      return NextResponse.json({ error: "This sign-in session could not be registered." }, { status: 401 });
    }
    return NextResponse.json({ success: true }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Could not register the active LAN device.", error);
    return NextResponse.json({ error: "Device registration could not be saved." }, { status: 503 });
  }
}

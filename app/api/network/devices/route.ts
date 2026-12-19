import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
} from "@/lib/auth";
import { getPool } from "@/lib/db";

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

    const result = await getPool().query<{
      device_id: string;
      name: string;
      username: string;
      ip_address: string;
      created_at: Date;
      last_seen_at: Date;
      active: boolean;
    }>(
      `SELECT network_devices.device_id, network_devices.name, users.username,
         network_devices.ip_address, network_devices.created_at, network_devices.last_seen_at,
         network_devices.last_seen_at > now() - interval '90 seconds'
           AND EXISTS (
             SELECT 1
             FROM sessions
             WHERE sessions.device_id = network_devices.device_id
               AND sessions.user_id = network_devices.user_id
               AND sessions.expires_at > now()
           ) AS active
       FROM network_devices
       JOIN users ON users.id = network_devices.user_id
       ORDER BY network_devices.last_seen_at DESC, network_devices.name`,
    );
    return NextResponse.json({ devices: result.rows }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Could not load registered LAN devices.", error);
    return NextResponse.json(
      { error: "Registered devices could not be loaded." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access to registered devices.", error);
    return NextResponse.json({ error: "Device management is unavailable." }, { status: 503 });
  }
  if (!user || !hasCompanyWideReportAccess(user.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Choose a registered device to remove." }, { status: 400 });
  }
  if (
    !isRecord(body) ||
    typeof body.deviceId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.deviceId)
  ) {
    return NextResponse.json({ error: "Choose a registered device to remove." }, { status: 400 });
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const device = await client.query(
      "DELETE FROM network_devices WHERE device_id = $1 RETURNING device_id",
      [body.deviceId],
    );
    if (!device.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "That device is no longer registered." }, { status: 404 });
    }
    await client.query("DELETE FROM sessions WHERE device_id = $1", [body.deviceId]);
    await client.query("COMMIT");
    return NextResponse.json({ success: true });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Could not remove the registered LAN device.", error);
    return NextResponse.json({ error: "The device could not be removed." }, { status: 503 });
  } finally {
    client.release();
  }
}

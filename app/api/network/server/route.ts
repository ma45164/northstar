import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
} from "@/lib/auth";
import {
  getLanIPv4Addresses,
  getLanServerStatus,
  scheduleLanServerStop,
  startLanServer,
} from "@/lib/network-server";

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
    return NextResponse.json(await getLanServerStatus(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Could not read LAN server status.", error);
    return NextResponse.json(
      { error: "LAN server status is unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access to LAN server controls.", error);
    return NextResponse.json({ error: "LAN server controls are unavailable." }, { status: 503 });
  }
  if (!user || !hasCompanyWideReportAccess(user.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Choose Start Server or Stop Server." }, { status: 400 });
  }
  if (!isRecord(body)) {
    return NextResponse.json({ error: "Choose Start Server or Stop Server." }, { status: 400 });
  }

  if (body.action === "stop") {
    scheduleLanServerStop();
    return NextResponse.json({ success: true, stopping: true });
  }
  if (
    body.action !== "start" ||
    !Number.isInteger(body.port) ||
    (body.port as number) < 1024 ||
    (body.port as number) > 65535
  ) {
    return NextResponse.json({ error: "Port must be a whole number between 1024 and 65535." }, { status: 400 });
  }

  const port = body.port as number;
  const bindAddress = body.bindAddress === undefined ? null : body.bindAddress;
  if (bindAddress !== null && typeof bindAddress !== "string") {
    return NextResponse.json({ error: "Choose an available network adapter." }, { status: 400 });
  }
  if (typeof bindAddress === "string" && !getLanIPv4Addresses().includes(bindAddress)) {
    return NextResponse.json(
      { error: "The selected network adapter is no longer available. Choose an active adapter and try again." },
      { status: 400 },
    );
  }

  try {
    await startLanServer(port, bindAddress);
    return NextResponse.json({
      success: true,
      ...(await getLanServerStatus()),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not start the LAN server.", error);
    const errorCode = typeof error === "object" && error !== null && "code" in error
      ? error.code
      : null;
    const message = errorCode === "EADDRINUSE"
      ? `Port ${port} is already in use. Stop the other program or choose another port.`
      : errorCode === "EACCES"
        ? `Windows denied access to port ${port}. Choose another port or check the Windows Firewall settings.`
        : error instanceof Error
          ? error.message
          : "The LAN server could not be started.";
    return NextResponse.json(
      { error: message },
      { status: 503 },
    );
  }
}

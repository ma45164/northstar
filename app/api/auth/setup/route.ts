import { NextResponse } from "next/server";
import {
  createSession,
  isSameOriginMutation,
  shouldUseSecureSessionCookie,
  SESSION_COOKIE_NAME,
  SESSION_LIFETIME_SECONDS,
} from "@/lib/auth";
import { createFirstOwner, requiresFirstOwnerSetup } from "@/lib/owner-setup";

export const runtime = "nodejs";
const MAX_SETUP_BODY_BYTES = 8_192;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }
  if (process.env.NORTHSTAR_ELECTRON_DESKTOP !== "1") {
    try {
      if (!await requiresFirstOwnerSetup()) {
        return NextResponse.json({ error: "Not found." }, { status: 404 });
      }
    } catch (error) {
      console.error("Could not verify whether Owner setup is required.", error);
      return NextResponse.json({ error: "Owner setup is unavailable." }, { status: 503 });
    }
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_SETUP_BODY_BYTES) {
      return NextResponse.json({ error: "Enter valid account details." }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Enter valid account details." }, { status: 400 });
  }
  if (!isRecord(body)) {
    return NextResponse.json({ error: "Enter valid account details." }, { status: 400 });
  }

  const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const confirmPassword = typeof body.confirmPassword === "string" ? body.confirmPassword : "";

  if (!fullName || fullName.length > 120) {
    return NextResponse.json({ error: "Enter your name (up to 120 characters)." }, { status: 400 });
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  if (password.length < 12 || password.length > 200) {
    return NextResponse.json({ error: "Choose a password between 12 and 200 characters." }, { status: 400 });
  }
  if (password !== confirmPassword) {
    return NextResponse.json({ error: "The passwords do not match." }, { status: 400 });
  }

  try {
    const userId = await createFirstOwner({ email, fullName, password });
    if (!userId) {
      return NextResponse.json(
        { error: "Owner setup is already complete. Sign in with an existing account." },
        { status: 409 },
      );
    }

    const token = await createSession(userId);
    const response = NextResponse.json({ success: true });
    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      secure: shouldUseSecureSessionCookie(request),
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_LIFETIME_SECONDS,
    });
    return response;
  } catch (error) {
    console.error("Initial Owner setup failed.", error);
    return NextResponse.json(
      { error: "Owner setup could not be completed. Check the database connection and try again." },
      { status: 503 },
    );
  }
}

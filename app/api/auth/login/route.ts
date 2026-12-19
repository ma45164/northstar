import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  createSession,
  isSameOriginMutation,
  shouldUseSecureSessionCookie,
  SESSION_COOKIE_NAME,
  SESSION_LIFETIME_SECONDS,
} from "@/lib/auth";
import { getPool } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/security";

export const runtime = "nodejs";
const MAX_LOGIN_BODY_BYTES = 8_192;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formErrorResponse(message: string, status: number): NextResponse {
  return new NextResponse(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign-in failed</title><body><main><h1>Sign-in failed</h1><p>${message}</p><a href="/">Return to sign in</a></main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const isHtmlForm = contentType === "application/x-www-form-urlencoded";
  let body: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_LOGIN_BODY_BYTES) {
      return isHtmlForm
        ? formErrorResponse("Enter a valid username and password.", 413)
        : NextResponse.json({ error: "Enter a valid username and password." }, { status: 413 });
    }
    if (isHtmlForm) {
      const fields = new URLSearchParams(raw);
      body = { username: fields.get("username"), password: fields.get("password") };
    } else {
      body = JSON.parse(raw);
    }
  } catch {
    return isHtmlForm
      ? formErrorResponse("Enter a valid username and password.", 400)
      : NextResponse.json({ error: "Enter a valid username and password." }, { status: 400 });
  }

  if (!isRecord(body)) {
    return isHtmlForm
      ? formErrorResponse("Enter a valid username and password.", 400)
      : NextResponse.json({ error: "Enter a valid username and password." }, { status: 400 });
  }

  const identifier = typeof body.username === "string" ? body.username : body.email;
  if (typeof identifier !== "string" || typeof body.password !== "string") {
    return isHtmlForm
      ? formErrorResponse("Enter a valid username and password.", 400)
      : NextResponse.json({ error: "Enter a valid username and password." }, { status: 400 });
  }

  const username = identifier.trim().toLowerCase();
  const password = body.password;
  if (
    username.length > 254 ||
    (!/^[a-z0-9._-]{3,32}$/.test(username) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username)) ||
    password.length < 5 ||
    password.length > 200
  ) {
    return isHtmlForm
      ? formErrorResponse("Enter a valid username and password.", 400)
      : NextResponse.json({ error: "Enter a valid username and password." }, { status: 400 });
  }

  try {
    const result = await getPool().query<{
      id: string;
      password_hash: string;
      enabled: boolean;
    }>(
      "SELECT id, password_hash, enabled FROM users WHERE lower(username) = $1 OR lower(email) = $1",
      [username],
    );
    const user = result.rows[0];
    if (!user) await hashPassword(`invalid-${randomUUID()}`);
    const validPassword = user
      ? await verifyPassword(password, user.password_hash)
      : false;

    if (!user || !user.enabled || !validPassword) {
      return isHtmlForm
        ? formErrorResponse("Username or password is incorrect.", 401)
        : NextResponse.json({ error: "Username or password is incorrect." }, { status: 401 });
    }

    const token = await createSession(user.id);
    const response = isHtmlForm
      ? new NextResponse(null, { status: 303, headers: { Location: "/" } })
      : NextResponse.json({ success: true });
    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      secure: shouldUseSecureSessionCookie(request),
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_LIFETIME_SECONDS,
    });
    return response;
  } catch (error) {
    console.error("Authentication request failed.", error);
    return isHtmlForm
      ? formErrorResponse("Sign-in is unavailable. Check the database setup and try again.", 503)
      : NextResponse.json(
        { error: "Sign-in is unavailable. Check the database setup and try again." },
        { status: 503 },
      );
  }
}

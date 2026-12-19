import { NextResponse } from "next/server";
import {
  deleteCurrentSession,
  isSameOriginMutation,
  shouldUseSecureSessionCookie,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";

export const runtime = "nodejs";

function logoutErrorResponse(): NextResponse {
  return new NextResponse(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign-out incomplete</title><body><main><h1>Sign-out incomplete</h1><p>Your browser session was cleared, but the server could not revoke it.</p><a href="/">Return to sign in</a></main></body></html>',
    {
      status: 503,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    },
  );
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  const isHtmlForm = request.headers.get("content-type")
    ?.split(";", 1)[0].trim().toLowerCase() === "application/x-www-form-urlencoded";
  let response: NextResponse;
  try {
    await deleteCurrentSession();
    response = isHtmlForm
      ? new NextResponse(null, {
        status: 303,
        headers: { Location: "/", "Cache-Control": "no-store" },
      })
      : NextResponse.json({ success: true });
  } catch (error) {
    console.error("Could not revoke the current session in PostgreSQL.", error);
    response = isHtmlForm
      ? logoutErrorResponse()
      : NextResponse.json(
        { error: "Your browser was signed out, but the server could not revoke the session." },
        { status: 503 },
      );
  }

  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: shouldUseSecureSessionCookie(request),
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}

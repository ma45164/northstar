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

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let actor;
  try {
    actor = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for role creation.", error);
    return NextResponse.json({ error: "Role management is unavailable." }, { status: 503 });
  }
  if (!actor || !hasCompanyWideReportAccess(actor.role)) {
    return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Enter a valid role name." }, { status: 400 });
  }
  if (!isRecord(body) || typeof body.name !== "string") {
    return NextResponse.json({ error: "Enter a valid role name." }, { status: 400 });
  }

  const name = body.name.trim().replace(/\s+/g, " ");
  if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{1,47}$/.test(name)) {
    return NextResponse.json(
      { error: "Role names must be 2–48 characters using letters, numbers, spaces, hyphens, or underscores." },
      { status: 400 },
    );
  }
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const roleKey = `custom_${slug}`;

  try {
    await getPool().query(
      "INSERT INTO user_roles (role_key, name, is_system) VALUES ($1, $2, false)",
      [roleKey, name],
    );
    return NextResponse.json({ role: { key: roleKey, name, isSystem: false } }, { status: 201 });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      return NextResponse.json({ error: "A role with that name already exists." }, { status: 409 });
    }
    console.error("Could not create a custom role.", error);
    return NextResponse.json({ error: "The role could not be created." }, { status: 503 });
  }
}

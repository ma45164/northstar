import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET() {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ user: null }, { status: 401 });
    return NextResponse.json({ user });
  } catch (error) {
    console.error("Could not read the authenticated user.", error);
    return NextResponse.json(
      { error: "Authentication is unavailable. Check the database setup." },
      { status: 503 },
    );
  }
}

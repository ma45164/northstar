import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const responseHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-store",
};

export async function GET() {
  try {
    await getPool().query("SELECT 1");
    return NextResponse.json(
      { status: "ok", service: "northstar-pos" },
      { headers: responseHeaders },
    );
  } catch (error) {
    console.error("Northstar POS health check failed.", error);
    return NextResponse.json(
      { status: "unavailable", service: "northstar-pos", error: "The service is unavailable." },
      { status: 503, headers: responseHeaders },
    );
  }
}

import { NextResponse } from "next/server";
import { getLanRootCertificate } from "@/lib/network-server";

export const runtime = "nodejs";

export async function GET() {
  try {
    const certificate = await getLanRootCertificate();
    return new Response(certificate, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="northstar-pos-lan-root-ca.crt"',
        "Content-Type": "application/x-pem-file",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return NextResponse.json({ error: "Start the LAN server before downloading its trust certificate." }, { status: 404 });
    }
    console.error("Could not load the LAN trust certificate.", error);
    return NextResponse.json({ error: "The LAN trust certificate could not be loaded." }, { status: 503 });
  }
}

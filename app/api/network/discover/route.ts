import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasPermission,
  isSameOriginMutation,
} from "@/lib/auth";
import { discoverLanServers } from "@/lib/network-discovery";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ error: "Sign in before discovering POS servers." }, { status: 401 });
    }
    if (!hasPermission(user, "settings.access")) {
      return NextResponse.json({ error: "Network settings access is not enabled for this account." }, { status: 403 });
    }

    const servers = await discoverLanServers();
    return NextResponse.json({
      servers: servers.map((server) => ({
        address: server.address,
        port: server.port,
        url: `https://${server.address}:${server.port}/`,
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not discover POS servers on the local network.", error);
    return NextResponse.json(
      { error: "Auto-discovery could not search this network. Enter the server address manually." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

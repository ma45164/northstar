import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
} from "@/lib/auth";
import { subscribeToStoreEvents } from "@/lib/store-events";

export const runtime = "nodejs";

export async function GET(request: Request) {
  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not authenticate store event subscription.", error);
    return NextResponse.json({ error: "Store updates are unavailable." }, { status: 503 });
  }
  if (!user) {
    return NextResponse.json({ error: "Sign in to receive store updates." }, { status: 401 });
  }

  const storeId = new URL(request.url).searchParams.get("storeId");
  if (!storeId || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId)) {
    return NextResponse.json({ error: "Invalid store selection." }, { status: 400 });
  }
  if (
    !hasCompanyWideReportAccess(user.role) &&
    !user.stores.some((store) => store.id === storeId)
  ) {
    return NextResponse.json({ error: "You can only receive updates for your assigned store." }, { status: 403 });
  }

  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let unsubscribe: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const send = (event: string, data?: unknown) => {
    if (!controller || closed) return;
    try {
      controller.enqueue(
        encoder.encode(data === undefined
          ? `: ${event}\n\n`
          : `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
      );
    } catch {
      closed = true;
      if (unsubscribe) unsubscribe();
      if (heartbeat) clearInterval(heartbeat);
    }
  };

  let stop: () => void;
  try {
    stop = await subscribeToStoreEvents(storeId, (event) => send("revision", event));
  } catch (error) {
    console.error("Could not start store event subscription.", error);
    return NextResponse.json({ error: "Live store updates are unavailable." }, { status: 503 });
  }
  unsubscribe = stop;

  const stream = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
      send("connected");
      heartbeat = setInterval(() => send("keep-alive"), 20_000);
      if (request.signal.aborted) {
        closed = true;
        unsubscribe?.();
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // The stream may already have been closed by the client.
        }
      } else {
        request.signal.addEventListener("abort", () => {
          closed = true;
          unsubscribe?.();
          if (heartbeat) clearInterval(heartbeat);
          try {
            controller?.close();
          } catch {
            // The stream may already have been closed by the client.
          }
        }, { once: true });
      }
    },
    cancel() {
      closed = true;
      unsubscribe?.();
      if (heartbeat) clearInterval(heartbeat);
    },
  });

  return new Response(stream, {
    headers: {
      "Cache-Control": "no-cache, no-transform",
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    },
  });
}

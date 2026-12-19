import type { PoolClient } from "pg";
import { getPool } from "@/lib/db";

type StoreRevisionEvent = { storeId: string; version: number };
type Subscriber = {
  storeId: string;
  notify: (event: StoreRevisionEvent) => void;
};
type EventHub = {
  client: PoolClient | null;
  connecting: Promise<void> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  subscribers: Set<Subscriber>;
};

declare global {
  // eslint-disable-next-line no-var
  var northstarStoreEventHub: EventHub | undefined;
}

function getHub(): EventHub {
  if (!globalThis.northstarStoreEventHub) {
    globalThis.northstarStoreEventHub = {
      client: null,
      connecting: null,
      retryTimer: null,
      subscribers: new Set(),
    };
  }
  return globalThis.northstarStoreEventHub;
}

function dispatchNotification(payload: string | undefined) {
  if (!payload) return;
  let event: unknown;
  try {
    event = JSON.parse(payload);
  } catch (error) {
    console.error("Ignoring malformed store revision notification.", error);
    return;
  }
  if (
    typeof event !== "object" ||
    event === null ||
    !("storeId" in event) ||
    typeof event.storeId !== "string" ||
    !("version" in event) ||
    !Number.isSafeInteger(event.version) ||
    (event.version as number) < 0
  ) {
    console.error("Ignoring invalid store revision notification.");
    return;
  }

  for (const subscriber of getHub().subscribers) {
    if (subscriber.storeId === event.storeId) {
      try {
        subscriber.notify({ storeId: event.storeId, version: event.version as number });
      } catch (error) {
        console.error("Could not deliver a store revision notification.", error);
      }
    }
  }
}

function scheduleReconnect(hub: EventHub) {
  if (!hub.subscribers.size || hub.retryTimer) return;
  hub.retryTimer = setTimeout(() => {
    hub.retryTimer = null;
    void startListener(hub).catch((error) => {
      console.error("Could not reconnect the store event listener.", error);
      scheduleReconnect(hub);
    });
  }, 3000);
}

async function startListener(hub: EventHub): Promise<void> {
  if (hub.client) return;
  if (hub.connecting) return hub.connecting;

  hub.connecting = (async () => {
    const client = await getPool().connect();
    let released = false;
    let onFailure: ((error: Error) => void) | undefined;
    const onNotification = (message: { channel?: string; payload?: string }) => {
      if (message.channel === "northstar_store_data") {
        dispatchNotification(message.payload);
      }
    };
    const onEnd = () => onFailure?.(new Error("PostgreSQL store event connection ended."));
    const release = (error?: Error | boolean) => {
      if (released) return;
      released = true;
      client.removeListener("notification", onNotification);
      if (onFailure) client.removeListener("error", onFailure);
      client.removeListener("end", onEnd);
      client.release(error);
    };
    hub.client = client;
    onFailure = (error: Error) => {
      if (hub.client !== client) return;
      hub.client = null;
      release(error);
      console.error("PostgreSQL store event listener disconnected.", error);
      scheduleReconnect(hub);
    };
    client.on("notification", onNotification);
    client.on("error", onFailure);
    client.on("end", onEnd);

    try {
      await client.query("LISTEN northstar_store_data");
    } catch (error) {
      if (hub.client === client) hub.client = null;
      release(error instanceof Error ? error : true);
      throw error;
    }
  })();

  try {
    await hub.connecting;
  } finally {
    hub.connecting = null;
  }
}

export async function subscribeToStoreEvents(
  storeId: string,
  notify: Subscriber["notify"],
): Promise<() => void> {
  const hub = getHub();
  await startListener(hub);
  const subscriber = { storeId, notify };
  hub.subscribers.add(subscriber);
  if (!hub.client) scheduleReconnect(hub);
  return () => {
    hub.subscribers.delete(subscriber);
    if (!hub.subscribers.size && hub.retryTimer) {
      clearTimeout(hub.retryTimer);
      hub.retryTimer = null;
    }
    if (!hub.subscribers.size && hub.client) {
      const client = hub.client;
      hub.client = null;
      client.removeAllListeners("notification");
      void client.query("UNLISTEN northstar_store_data").then(
        () => {
          client.removeAllListeners("error");
          client.removeAllListeners("end");
          client.release();
        },
        (error: Error) => {
          client.removeAllListeners("error");
          client.removeAllListeners("end");
          client.release(error);
        },
      );
    }
  };
}

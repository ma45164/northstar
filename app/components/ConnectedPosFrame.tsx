"use client";

import { useCallback, useEffect, useState } from "react";

const POS_DATA_KEYS = [
  "northstar-inventory-data",
  "northstar-pos-sales",
  "northstar-customers",
  "northstar-suppliers",
  "northstar-purchases",
  "northstar-material-records",
  "northstar-pos-held-sales",
  "northstar-report-expenses",
  "northstar-store-profile",
  "northstar-receipt-settings",
  "northstar-label-settings",
  "northstar-inventory-settings",
];

type StoreSnapshot = {
  id: string;
  name: string;
  type: string;
  version: number;
  hasData: boolean;
  data: Record<string, string | null>;
};
type StoreDataResponse = {
  stores?: StoreSnapshot[];
  permissions?: {
    canManageCredit?: boolean;
    cashierPermissions?: string[] | null;
    cashierDataKeys?: string[] | null;
    cashierSyncKeys?: string[] | null;
  };
  error?: string;
};
type PendingStoreSnapshot = {
  id: number;
  storeId: string;
  data: Record<string, string | null>;
  expectedVersion: number | null;
};

function localStorageKey(storeId: string, dataKey: string) {
  return storeId === "downtown-store"
    ? dataKey
    : `northstar-location-${storeId}-${dataKey}`;
}

function getNetworkDeviceIdentity(): { deviceId: string; name: string } {
  const deviceIdStorageKey = "northstar-network-device-id";
  const deviceNameStorageKey = "northstar-network-device-name";
  let deviceId = window.localStorage.getItem(deviceIdStorageKey);
  if (!deviceId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) {
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    deviceId = [...bytes].map((byte, index) => {
      const hex = byte.toString(16).padStart(2, "0");
      return [4, 6, 8, 10].includes(index) ? `-${hex}` : hex;
    }).join("");
    window.localStorage.setItem(deviceIdStorageKey, deviceId);
  }

  let name = window.localStorage.getItem(deviceNameStorageKey);
  if (!name) {
    const userAgent = window.navigator.userAgent;
    const browser = /Edg\//.test(userAgent)
      ? "Edge"
      : /Firefox\//.test(userAgent)
        ? "Firefox"
        : /Chrome\//.test(userAgent)
          ? "Chrome"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : "Web Browser";
    const platform = /Android/i.test(userAgent)
      ? "Android"
      : /iPhone|iPad|iPod/i.test(userAgent)
        ? "iOS"
        : /Windows/i.test(userAgent)
          ? "Windows"
          : /Macintosh|Mac OS/i.test(userAgent)
            ? "macOS"
            : /Linux/i.test(userAgent)
              ? "Linux"
              : "";
    name = platform ? `${browser} on ${platform}` : browser;
    window.localStorage.setItem(deviceNameStorageKey, name);
  }

  return { deviceId, name };
}

function getPendingStoreSnapshots(storeId: string): Promise<PendingStoreSnapshot[]> {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("This browser does not support durable offline sales."));
      return;
    }

    let database: IDBDatabase | null = null;
    let settled = false;
    const timeout = window.setTimeout(() => {
      finish(new Error("Checking offline sales storage timed out. Close other POS tabs and retry."));
    }, 15_000);
    const finish = (error?: Error, snapshots?: PendingStoreSnapshot[]) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      database?.close();
      if (error) reject(error);
      else resolve(snapshots ?? []);
    };

    const request = window.indexedDB.open("northstar-pos-sync-queue", 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      const queue = database.objectStoreNames.contains("pending")
        ? request.transaction!.objectStore("pending")
        : database.createObjectStore("pending", { keyPath: "id", autoIncrement: true });
      if (!queue.indexNames.contains("storeId")) {
        queue.createIndex("storeId", "storeId", { unique: false });
      }
    };
    request.onerror = () => finish(request.error || new Error("Could not open offline sales storage."));
    request.onblocked = () => finish(new Error("Offline sales storage is blocked by another open POS window."));
    request.onsuccess = () => {
      const openedDatabase = request.result;
      database = openedDatabase;
      if (settled) {
        openedDatabase.close();
        return;
      }
      openedDatabase.onversionchange = () => openedDatabase.close();
      if (!openedDatabase.objectStoreNames.contains("pending")) {
        finish(new Error("Offline sales storage has an unsupported format."));
        return;
      }

      try {
        const transaction = openedDatabase.transaction("pending", "readonly");
        const records = transaction.objectStore("pending").getAll();
        let snapshots: PendingStoreSnapshot[] = [];
        records.onsuccess = () => {
          snapshots = (records.result as PendingStoreSnapshot[])
            .filter((snapshot) => snapshot.storeId === storeId)
            .sort((left, right) => left.id - right.id);
        };
        records.onerror = () => finish(records.error || new Error("Could not inspect queued sales."));
        transaction.oncomplete = () => finish(undefined, snapshots);
        transaction.onerror = () => finish(transaction.error || new Error("Could not inspect queued sales."));
        transaction.onabort = () => finish(transaction.error || new Error("Could not inspect queued sales."));
      } catch (error) {
        finish(error instanceof Error ? error : new Error("Could not inspect queued sales."));
      }
    };
  });
}

function removePendingStoreSnapshots(storeId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      resolve();
      return;
    }

    const request = window.indexedDB.open("northstar-pos-sync-queue", 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      const queue = database.objectStoreNames.contains("pending")
        ? request.transaction!.objectStore("pending")
        : database.createObjectStore("pending", { keyPath: "id", autoIncrement: true });
      if (!queue.indexNames.contains("storeId")) {
        queue.createIndex("storeId", "storeId", { unique: false });
      }
    };
    request.onerror = () => reject(request.error || new Error("Could not open offline sales storage."));
    request.onblocked = () => reject(new Error("Offline sales storage is blocked by another open POS window."));
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      try {
        const transaction = database.transaction("pending", "readwrite");
        const cursorRequest = transaction.objectStore("pending").index("storeId").openCursor(storeId);
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          cursor.delete();
          cursor.continue();
        };
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => {
          database.close();
          reject(transaction.error || new Error("Could not clear offline sales storage."));
        };
        transaction.onabort = () => {
          database.close();
          reject(transaction.error || new Error("Could not clear offline sales storage."));
        };
      } catch (error) {
        database.close();
        reject(error instanceof Error ? error : new Error("Could not clear offline sales storage."));
      }
    };
  });
}

function clearOfflineQueueAfterGlobalReset(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      resolve();
      return;
    }

    const request = window.indexedDB.deleteDatabase("northstar-pos-sync-queue");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("Could not clear offline sales after the global reset."));
    request.onblocked = () => reject(new Error("Close other POS windows to finish clearing offline data after the global reset."));
  });
}

export default function ConnectedPosFrame({
  backendSyncEnabled,
}: {
  backendSyncEnabled: boolean;
}) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loadingMessage, setLoadingMessage] = useState("Connecting to store data…");

  const bootstrap = useCallback(async () => {
    setError("");
    setLoadingMessage("Connecting to store data…");
    if (!backendSyncEnabled) {
      window.localStorage.removeItem("northstar-backend-sync-enabled");
      window.localStorage.removeItem("northstar-server-managed-stores");
      window.localStorage.removeItem("northstar-cashier-permissions");
      window.localStorage.removeItem("northstar-cashier-data-keys");
      window.localStorage.removeItem("northstar-cashier-sync-keys");
      window.localStorage.setItem("northstar-cashier-credit-permission", "true");
      setReady(true);
      return;
    }

    try {
      if (window.localStorage.getItem("northstar-reset-everything-pending") === "true") {
        const localKeys: string[] = [];
        for (let index = 0; index < window.localStorage.length; index += 1) {
          const key = window.localStorage.key(index);
          if (key?.startsWith("northstar-") && key !== "northstar-reset-everything-pending") {
            localKeys.push(key);
          }
        }
        localKeys.forEach((key) => window.localStorage.removeItem(key));
        await clearOfflineQueueAfterGlobalReset();
        window.localStorage.removeItem("northstar-reset-everything-pending");
      }

      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 30_000);
      let response: Response;
      let result: StoreDataResponse;
      try {
        response = await fetch("/api/stores/data", {
          cache: "no-store",
          signal: controller.signal,
        });
        result = await response.json();
      } catch (error) {
        if (controller.signal.aborted) {
          throw new Error("Loading store data timed out. Check the phone’s Wi-Fi connection and retry.");
        }
        throw error;
      } finally {
        window.clearTimeout(timeout);
      }
      if (!response.ok) throw new Error(result.error || "Store data could not be loaded.");
      window.localStorage.setItem(
        "northstar-cashier-credit-permission",
        result.permissions?.canManageCredit === false ? "false" : "true",
      );
      if (result.permissions?.cashierPermissions) {
        window.localStorage.setItem(
          "northstar-cashier-permissions",
          JSON.stringify(result.permissions.cashierPermissions),
        );
      } else {
        window.localStorage.removeItem("northstar-cashier-permissions");
      }
      const stores = result.stores ?? [];
      const savedLocations = window.localStorage.getItem("northstar-store-locations");
      const previousLocations: Array<{ id: string }> = savedLocations ? JSON.parse(savedLocations) : [];
      if (!Array.isArray(previousLocations) ||
          previousLocations.some((location) =>
            !location || typeof location !== "object" || typeof location.id !== "string",
          )) {
        throw new Error("Saved store locations have an invalid format. Clear local POS site data and retry.");
      }
      const currentStoreIds = new Set(stores.map((store) => store.id));
      const removedStoreIds = previousLocations
        .map((location) => location.id)
        .filter((storeId) => !currentStoreIds.has(storeId));
      for (const storeId of removedStoreIds) {
        for (const key of [...POS_DATA_KEYS, "northstar-backup-settings", "northstar-backup-history"]) {
          window.localStorage.removeItem(localStorageKey(storeId, key));
        }
        try {
          await removePendingStoreSnapshots(storeId);
        } catch (error) {
          console.error(`Could not clear offline data for removed store ${storeId}.`, error);
          throw new Error("A removed store still has offline sync data. Close other POS windows and retry.");
        }
      }
      if (!stores.length) {
        window.localStorage.removeItem("northstar-store-locations");
        window.localStorage.removeItem("northstar-current-store-id");
        window.localStorage.removeItem("northstar-pos-store-data-versions");
        throw new Error("No stores are assigned to your account. Ask an Owner or Admin to assign a store.");
      }
      const allowedDataKeys = result.permissions?.cashierDataKeys ?? POS_DATA_KEYS;
      if (result.permissions?.cashierDataKeys) {
        window.localStorage.setItem("northstar-cashier-data-keys", JSON.stringify(allowedDataKeys));
        window.localStorage.setItem(
          "northstar-cashier-sync-keys",
          JSON.stringify(result.permissions.cashierSyncKeys ?? []),
        );
      } else {
        window.localStorage.removeItem("northstar-cashier-data-keys");
        window.localStorage.removeItem("northstar-cashier-sync-keys");
      }
      stores.forEach((store) => {
        POS_DATA_KEYS.forEach((key) => {
          if (allowedDataKeys.includes(key)) return;
          window.localStorage.removeItem(localStorageKey(store.id, key));
        });
      });

      setLoadingMessage("Checking offline sales recovery…");
      const queuedSnapshots = await Promise.all(
        stores.map(async (store) => [store.id, await getPendingStoreSnapshots(store.id)] as const),
      );
      const queuedByStore = new Map(queuedSnapshots);
      const versions: Record<string, number> = {};
      stores.forEach((store) => {
        const queued = queuedByStore.get(store.id) ?? [];
        versions[store.id] = queued.length &&
          Number.isSafeInteger(queued[0].expectedVersion) &&
          (queued[0].expectedVersion as number) >= 0
          ? queued[0].expectedVersion as number
          : store.version;
        if (queued.length) {
          const hasLocalData = POS_DATA_KEYS.some((key) =>
            window.localStorage.getItem(localStorageKey(store.id, key)) !== null,
          );
          if (!hasLocalData) {
            const latestData = queued[queued.length - 1].data;
            POS_DATA_KEYS.forEach((key) => {
              if (!allowedDataKeys.includes(key)) return;
              if (!Object.prototype.hasOwnProperty.call(latestData, key)) return;
              const localKey = localStorageKey(store.id, key);
              const value = latestData[key];
              if (value === null) window.localStorage.removeItem(localKey);
              else window.localStorage.setItem(localKey, value);
            });
          }
          return;
        }
        if (!store.hasData) return;
        POS_DATA_KEYS.forEach((key) => {
          const localKey = localStorageKey(store.id, key);
          if (Object.prototype.hasOwnProperty.call(store.data, key)) {
            const value = store.data[key];
            if (value === null) window.localStorage.removeItem(localKey);
            else window.localStorage.setItem(localKey, value);
          }
        });
      });

      window.localStorage.setItem(
        "northstar-store-locations",
        JSON.stringify(stores.map(({ id, name, type }) => ({ id, name, type }))),
      );
      const currentStoreId = window.localStorage.getItem("northstar-current-store-id");
      if (!stores.some((store) => store.id === currentStoreId)) {
        window.localStorage.setItem("northstar-current-store-id", stores[0].id);
      }
      window.localStorage.setItem("northstar-pos-store-data-versions", JSON.stringify(versions));
      window.localStorage.setItem("northstar-server-managed-stores", "true");
      window.localStorage.setItem("northstar-backend-sync-enabled", "true");
      setReady(true);
    } catch (bootstrapError) {
      setError(bootstrapError instanceof Error
        ? bootstrapError.message
        : "Store data could not be loaded.");
    }
  }, [backendSyncEnabled]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap, attempt]);

  useEffect(() => {
    if (!ready || !backendSyncEnabled) return;

    let active = true;
    let reportedFailure = false;
    const heartbeat = async () => {
      try {
        const identity = getNetworkDeviceIdentity();
        const response = await fetch("/api/network/devices/heartbeat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(identity),
          cache: "no-store",
        });
        if (!response.ok) {
          const result: { error?: string } = await response.json();
          throw new Error(result.error || "This device could not be registered.");
        }
        reportedFailure = false;
      } catch (heartbeatError) {
        if (active && !reportedFailure) {
          console.error("Could not register this POS device.", heartbeatError);
          reportedFailure = true;
        }
      }
    };

    void heartbeat();
    const interval = window.setInterval(() => void heartbeat(), 30_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [backendSyncEnabled, ready]);

  if (error) {
    return (
      <main className="pos-bootstrap-page" role="alert">
        <section className="pos-bootstrap-card">
          <h1>POS data is unavailable</h1>
          <p>{error}</p>
          <button className="button button-primary" onClick={() => setAttempt((value) => value + 1)} type="button">
            Retry
          </button>
        </section>
      </main>
    );
  }
  if (!ready) {
    return (
      <main className="pos-bootstrap-page">
        <section className="pos-bootstrap-card">
          <form action="/api/auth/logout" method="post">
            <button className="button button-primary" type="submit">Return to sign-in</button>
          </form>
          <p role="status" aria-live="polite">{loadingMessage}</p>
          <p>If loading does not continue, return to sign-in and ask an Owner or Admin to check the server connection.</p>
        </section>
      </main>
    );
  }

  return (
    <main className="pos-stage">
      <iframe
        className="legacy-pos-frame"
        src="/legacy-pos.html"
        title="Northstar point of sale"
      />
    </main>
  );
}

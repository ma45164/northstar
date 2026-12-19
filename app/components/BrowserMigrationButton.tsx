"use client";

import { useState } from "react";

type StoreLocation = { id: string; name: string; type: string };
type MigrationResult = {
  error?: string;
  storesImported?: number;
  recordsImported?: number;
  browserCopiesRetained?: boolean;
};

const DEFAULT_STORES: StoreLocation[] = [
  { id: "downtown-store", name: "Downtown Store", type: "Retail location" },
  { id: "main-branch", name: "Main Branch", type: "Retail location" },
];

function isStoreLocation(value: unknown): value is StoreLocation {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const store = value as Record<string, unknown>;
  return (
    typeof store.id === "string" &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(store.id) &&
    typeof store.name === "string" &&
    store.name.trim().length > 0 &&
    store.name.length <= 80 &&
    typeof store.type === "string" &&
    store.type.trim().length > 0 &&
    store.type.length <= 60
  );
}

function collectStores() {
  const savedLocations = window.localStorage.getItem("northstar-store-locations");
  const parsed: unknown = savedLocations ? JSON.parse(savedLocations) : DEFAULT_STORES;
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    parsed.length > 20 ||
    !parsed.every(isStoreLocation)
  ) {
    throw new Error("The browser's store list is invalid. No data was imported.");
  }

  const locations = parsed as StoreLocation[];
  const stores = locations.map((location) => {
    const data: Record<string, string> = {};
    const branchPrefix = `northstar-location-${location.id}-`;
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (
        !key ||
        key === "northstar-store-locations" ||
        key === "northstar-current-store-id"
      ) {
        continue;
      }
      if (location.id === "downtown-store") {
        if (key.startsWith("northstar-location-")) continue;
        const value = window.localStorage.getItem(key);
        if (value !== null) data[key] = value;
      } else if (key.startsWith(branchPrefix)) {
        const value = window.localStorage.getItem(key);
        if (value !== null) data[key.slice(branchPrefix.length)] = value;
      }
    }
    return { ...location, data };
  });

  return stores;
}

export default function BrowserMigrationButton() {
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);

  async function importData() {
    setMessage("");
    setPending(true);
    try {
      const stores = collectStores();
      const response = await fetch("/api/stores/migrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stores }),
      });
      const result: MigrationResult = await response.json();
      if (!response.ok) {
        setMessage(result.error || "Browser data could not be imported.");
        return;
      }
      setMessage(
        `Imported ${result.recordsImported ?? 0} records from ${result.storesImported ?? 0} stores. Browser copies were retained.`,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Browser data could not be imported.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="migration-control">
      <button className="button button-quiet" disabled={pending} onClick={importData} type="button">
        {pending ? "Importing..." : "Import browser data"}
      </button>
      {message ? <span className="migration-message" role="status">{message}</span> : null}
    </div>
  );
}

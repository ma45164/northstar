import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  hasPermission,
} from "@/lib/auth";
import { getPool } from "@/lib/db";

export const runtime = "nodejs";

type ProductRecord = {
  id?: string;
  name?: string;
  sku?: string;
  category?: string;
  stock?: number;
  cost?: number;
  minimum?: number;
};

type SaleItem = {
  productId?: string;
  name?: string;
  sku?: string;
  quantity?: number;
};

type SaleRecord = {
  timestamp?: number;
  total?: number;
  voided?: boolean;
  status?: string;
  paymentMethod?: string;
  paymentBreakdown?: Array<{ method?: string }>;
  items?: SaleItem[];
};

type ReportProduct = {
  id: string;
  name: string;
  sku: string;
  category: string;
  stock: number;
  minimum: number;
  stockValue: number;
  unitsSold: number;
  stockStatus: "in" | "low" | "out";
};

type StoreDataRow = {
  id: string;
  name: string;
  type: string;
  storage_key: string;
  value: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseArray<T>(value: string | undefined, key: string): T[] {
  if (value === undefined) return [];
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every(isRecord)) {
    throw new Error(`Stored ${key} data contains invalid records.`);
  }
  return parsed as T[];
}

function readDate(value: string | null): number | undefined {
  if (value === null) return undefined;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return Number.NaN;
  return timestamp;
}

function numberOrZero(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ error: "Sign in to view Reports." }, { status: 401 });
    }
    if (!hasPermission(user, "reports.access")) {
      return NextResponse.json({ error: "Reports access is not enabled for this account." }, { status: 403 });
    }

    const canViewInventory = hasPermission(user, "reports.inventory");
    const canViewSales = hasPermission(user, "reports.sales");
    const canViewCredit = hasPermission(user, "reports.credit");
    const canReadSales = canViewSales || canViewCredit;

    const url = new URL(request.url);
    const start = readDate(url.searchParams.get("start"));
    const end = readDate(url.searchParams.get("end"));
    if (
      Number.isNaN(start) ||
      Number.isNaN(end) ||
      (start !== undefined && end !== undefined && start > end)
    ) {
      return NextResponse.json({ error: "Choose a valid report date range." }, { status: 400 });
    }

    const requestedStoreId = url.searchParams.get("storeId");
    const companyWide = hasCompanyWideReportAccess(user.role);
    if (
      requestedStoreId &&
      !companyWide &&
      !user.stores.some((store) => store.id === requestedStoreId)
    ) {
      return NextResponse.json(
        { error: "You can only view Reports for your assigned store." },
        { status: 403 },
      );
    }
    const allowedStoreIds = companyWide
      ? undefined
      : user.stores.map((store) => store.id);
    if (!companyWide && allowedStoreIds?.length === 0) {
      return NextResponse.json({ error: "No store is assigned to this account." }, { status: 403 });
    }

    const pool = getPool();
    const accessibleStores = await pool.query<{ id: string; name: string; type: string }>(
      `SELECT id, name, type FROM stores
       WHERE ($1::text[] IS NULL OR id = ANY($1))
       ORDER BY name`,
      [allowedStoreIds ?? null],
    );
    if (requestedStoreId && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(requestedStoreId)) {
      return NextResponse.json({ error: "Invalid store selection." }, { status: 400 });
    }
    if (requestedStoreId && !accessibleStores.rows.some((store) => store.id === requestedStoreId)) {
      return NextResponse.json({ error: "That store is not available." }, { status: 404 });
    }

    const storeResult = {
      rows: requestedStoreId
        ? accessibleStores.rows.filter((store) => store.id === requestedStoreId)
        : accessibleStores.rows,
    };
    const storeIds = storeResult.rows.map((store) => store.id);
    const reportDataKeys = [
      ...(canViewInventory ? ["northstar-inventory-data"] : []),
      ...(canReadSales ? ["northstar-pos-sales"] : []),
    ];
    const dataResult = storeIds.length && reportDataKeys.length
      ? await pool.query<StoreDataRow>(
          `SELECT stores.id, stores.name, stores.type, store_data.storage_key, store_data.value
           FROM stores
           LEFT JOIN store_data ON store_data.store_id = stores.id
           WHERE stores.id = ANY($1)
             AND store_data.storage_key = ANY($2)
           ORDER BY stores.name`,
          [storeIds, reportDataKeys],
        )
      : { rows: [] as StoreDataRow[] };

    const byStore = new Map<string, {
      id: string;
      name: string;
      type: string;
      inventory: string | undefined;
      sales: string | undefined;
    }>();
    for (const store of storeResult.rows) {
      byStore.set(store.id, {
        ...store,
        inventory: undefined,
        sales: undefined,
      });
    }
    for (const row of dataResult.rows) {
      const store = byStore.get(row.id);
      if (!store) continue;
      if (row.storage_key === "northstar-inventory-data") store.inventory = row.value;
      if (row.storage_key === "northstar-pos-sales") store.sales = row.value;
    }

    const reports = [...byStore.values()].map((store) => {
      const products = canViewInventory
        ? parseArray<ProductRecord>(store.inventory, `${store.name} inventory`)
        : [];
      const sales = canReadSales
        ? parseArray<SaleRecord>(store.sales, `${store.name} sales`)
        : [];
      const productById = new Map<string, ProductRecord>();
      const productBySku = new Map<string, ProductRecord>();
      let unitsOnHand = 0;
      let stockValue = 0;
      let lowStockCount = 0;

      for (const product of products) {
        const stock = Math.max(0, numberOrZero(product.stock));
        const cost = Math.max(0, numberOrZero(product.cost));
        const minimum = Math.max(0, numberOrZero(product.minimum));
        unitsOnHand += stock;
        stockValue += stock * cost;
        if (stock <= minimum) lowStockCount += 1;
        if (typeof product.id === "string" && product.id) productById.set(product.id, product);
        if (typeof product.sku === "string" && product.sku) {
          productBySku.set(product.sku.toLowerCase(), product);
        }
      }

      let salesCount = 0;
      let salesTotal = 0;
      const soldByProduct = new Map<string, {
        name: string;
        sku: string;
        quantity: number;
      }>();

      for (const sale of sales) {
        const timestamp = numberOrZero(sale.timestamp);
        const isCreditSale = sale.paymentMethod === "Credit" ||
          (sale.paymentMethod === "Split" &&
            Array.isArray(sale.paymentBreakdown) &&
            sale.paymentBreakdown.some((payment) => isRecord(payment) && payment.method === "Credit"));
        if (
          (isCreditSale ? !canViewCredit : !canViewSales) ||
          sale.voided === true ||
          (typeof sale.status === "string" && sale.status.toLowerCase() === "voided") ||
          (start !== undefined && timestamp < start) ||
          (end !== undefined && timestamp > end + 86_399_999)
        ) {
          continue;
        }
        salesCount += 1;
        salesTotal += Math.max(0, numberOrZero(sale.total));

        if (sale.items !== undefined && !Array.isArray(sale.items)) {
          throw new Error(`Stored ${store.name} sales data contains invalid line items.`);
        }
        for (const item of sale.items ?? []) {
          if (!isRecord(item)) {
            throw new Error(`Stored ${store.name} sales data contains an invalid line item.`);
          }
          const itemProductId = typeof item.productId === "string" ? item.productId : undefined;
          const itemSku = typeof item.sku === "string" ? item.sku : undefined;
          const itemName = typeof item.name === "string" ? item.name : undefined;
          const product =
            (itemProductId ? productById.get(itemProductId) : undefined) ??
            (itemSku ? productBySku.get(itemSku.toLowerCase()) : undefined);
          const key = product?.id ?? itemProductId ?? itemSku ?? itemName ?? "unknown";
          const current = soldByProduct.get(key) ?? {
            name: product ? stringOr(product.name, "Unknown product") : itemName ?? "Unknown product",
            sku: product ? stringOr(product.sku, "") : itemSku ?? "",
            quantity: 0,
          };
          current.quantity += Math.max(0, numberOrZero(item.quantity));
          soldByProduct.set(key, current);
        }
      }

      const reportProducts: ReportProduct[] = products.map((product) => {
        const stock = Math.max(0, numberOrZero(product.stock));
        const minimum = Math.max(0, numberOrZero(product.minimum));
        const cost = Math.max(0, numberOrZero(product.cost));
        const id = stringOr(product.id, "");
        const sku = stringOr(product.sku, "");
        const name = stringOr(product.name, "Unknown product");
        const category = stringOr(product.category, "Uncategorized");
        const soldKey = id || sku || name;
        return {
          id: id || soldKey,
          name,
          sku,
          category,
          stock,
          minimum,
          stockValue: stock * cost,
          unitsSold: soldByProduct.get(soldKey)?.quantity ?? 0,
          stockStatus: stock <= 0 ? "out" : stock <= minimum ? "low" : "in",
        };
      });

      return {
        id: store.id,
        name: store.name,
        type: store.type,
        metrics: {
          products: products.length,
          unitsOnHand: canViewInventory ? unitsOnHand : 0,
          stockValue: canViewInventory ? stockValue : 0,
          lowStockCount: canViewInventory ? lowStockCount : 0,
          salesCount: canReadSales ? salesCount : 0,
          salesTotal: canReadSales ? salesTotal : 0,
        },
        products: canViewInventory
          ? reportProducts.sort(
              (left, right) => right.unitsSold - left.unitsSold || left.name.localeCompare(right.name),
            )
          : [],
      };
    });

    return NextResponse.json({
      user: { fullName: user.fullName, role: user.role },
      availableStores: accessibleStores.rows,
      stores: reports,
      totals: reports.reduce(
        (total, store) => ({
          products: total.products + store.metrics.products,
          unitsOnHand: total.unitsOnHand + store.metrics.unitsOnHand,
          stockValue: total.stockValue + store.metrics.stockValue,
          lowStockCount: total.lowStockCount + store.metrics.lowStockCount,
          salesCount: total.salesCount + store.metrics.salesCount,
          salesTotal: total.salesTotal + store.metrics.salesTotal,
        }),
        {
          products: 0,
          unitsOnHand: 0,
          stockValue: 0,
          lowStockCount: 0,
          salesCount: 0,
          salesTotal: 0,
        },
      ),
    });
  } catch (error) {
    console.error("Could not build authorized Reports.", error);
    return NextResponse.json(
      { error: "Reports could not be loaded. Check the database and imported store data." },
      { status: 503 },
    );
  }
}

import { createHash } from "node:crypto";
import {
  hasCompanyWideReportAccess,
  hasPermission,
  type AuthenticatedUser,
} from "@/lib/auth";
import { ACCOUNTING_SOURCE_KEYS, syncAccountingStoreData } from "@/lib/accounting";
import { getPool } from "@/lib/db";

export const STORE_DATA_KEYS = [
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
] as const;

const ARRAY_DATA_KEYS = new Set<string>([
  "northstar-inventory-data",
  "northstar-pos-sales",
  "northstar-customers",
  "northstar-suppliers",
  "northstar-purchases",
  "northstar-material-records",
  "northstar-pos-held-sales",
  "northstar-report-expenses",
]);

export type StoreDataValues = Record<string, string | null>;

export type StoreDataCommitResult =
  | { ok: true; version: number; changed: boolean; replayed: boolean }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseStoreData(value: unknown): StoreDataValues | null {
  if (!isRecord(value)) return null;

  const entries = Object.entries(value);
  if (entries.length > STORE_DATA_KEYS.length) return null;

  const result: StoreDataValues = {};
  let totalBytes = 0;
  for (const [key, entry] of entries) {
    if (!STORE_DATA_KEYS.includes(key as (typeof STORE_DATA_KEYS)[number])) return null;
    if (entry !== null && (typeof entry !== "string" || entry.length > 5_000_000)) return null;
    if (typeof entry === "string") {
      totalBytes += Buffer.byteLength(entry, "utf8");
      if (totalBytes > 15_000_000) return null;
      try {
        const parsed: unknown = JSON.parse(entry);
        if (ARRAY_DATA_KEYS.has(key) ? !Array.isArray(parsed) : !isRecord(parsed)) return null;
        if (
          key === "northstar-inventory-settings" &&
          (!isRecord(parsed) ||
            !["weighted-average", "fifo", "lifo"].includes(String(parsed.method)))
        ) return null;
      } catch {
        return null;
      }
    }
    result[key] = entry as string | null;
  }
  return result;
}

function isCreditSaleRecord(sale: Record<string, unknown>): boolean {
  return sale.paymentMethod === "Credit" ||
    (sale.paymentMethod === "Split" &&
      Array.isArray(sale.paymentBreakdown) &&
      sale.paymentBreakdown.some((payment) => isRecord(payment) && payment.method === "Credit"));
}

function getSaleCustomerKey(
  sale: Record<string, unknown>,
  customers: unknown[],
): string | null {
  if (typeof sale.customerId === "string") return `id:${sale.customerId}`;
  if (typeof sale.customer !== "string") return null;
  const normalizedName = sale.customer.trim().toLocaleLowerCase();
  const customer = customers.find((entry) =>
    isRecord(entry) && typeof entry.name === "string" &&
    entry.name.trim().toLocaleLowerCase() === normalizedName,
  );
  if (isRecord(customer) && typeof customer.id === "string") return `id:${customer.id}`;
  return normalizedName ? `name:${normalizedName}` : null;
}

function getCreditReceivables(
  salesValue: string | null,
  customersValue: string | null,
): Map<string, number> {
  const sales = parseArrayValue(salesValue, "Stored sale data has an invalid format.");
  const customers = parseArrayValue(customersValue, "Stored customer data has an invalid format.");
  const receivables = new Map<string, number>();
  for (const sale of sales) {
    if (!isRecord(sale) || sale.voided === true || !isCreditSaleRecord(sale)) continue;
    const balanceDue = sale.balanceDue === undefined
      ? Number(sale.total) - Number(sale.amountTendered ?? 0)
      : Number(sale.balanceDue);
    if (!Number.isFinite(balanceDue) || balanceDue < 0) {
      throw new Error("Stored credit invoice has an invalid balance.");
    }
    if (balanceDue === 0) continue;
    const customerKey = getSaleCustomerKey(sale, customers);
    if (!customerKey) throw new Error("A credit invoice is missing its customer.");
    receivables.set(customerKey, (receivables.get(customerKey) ?? 0) + balanceDue);
  }
  return receivables;
}

function creditBalanceChangeError(
  currentSalesValue: string | null,
  nextSalesValue: string | null,
  currentCustomersValue: string | null,
  nextCustomersValue: string | null,
): string | null {
  const currentCustomers = parseArrayValue(currentCustomersValue, "Stored customer data has an invalid format.");
  const nextCustomers = parseArrayValue(nextCustomersValue, "Customer data has an invalid format.");
  const currentReceivables = getCreditReceivables(currentSalesValue, currentCustomersValue);
  const nextReceivables = getCreditReceivables(nextSalesValue, nextCustomersValue);
  const receivableChanges = new Map<string, number>();
  for (const [key, balance] of currentReceivables) receivableChanges.set(key, -balance);
  for (const [key, balance] of nextReceivables) {
    receivableChanges.set(key, (receivableChanges.get(key) ?? 0) + balance);
  }

  const currentById = new Map(
    currentCustomers.flatMap((customer) =>
      isRecord(customer) && typeof customer.id === "string" ? [[customer.id, customer] as const] : [],
    ),
  );
  const nextById = new Map(
    nextCustomers.flatMap((customer) =>
      isRecord(customer) && typeof customer.id === "string" ? [[customer.id, customer] as const] : [],
    ),
  );
  for (const [customerId, currentCustomer] of currentById) {
    const nextCustomer = nextById.get(customerId);
    const payments = currentCustomer.payments ?? [];
    if (!nextCustomer) {
      if (Number(currentCustomer.balance) !== 0 ||
          (Array.isArray(payments) && payments.length > 0) ||
          (receivableChanges.get(`id:${customerId}`) ?? 0) !== 0) {
        return "A customer with a credit balance or payment history cannot be removed.";
      }
      continue;
    }
    if (JSON.stringify(payments) !== JSON.stringify(nextCustomer.payments ?? [])) {
      return "This account is not permitted to change customer payment history.";
    }
  }
  for (const [customerId, nextCustomer] of nextById) {
    const currentCustomer = currentById.get(customerId);
    const previousBalance = currentCustomer ? Number(currentCustomer.balance) : 0;
    const nextBalance = Number(nextCustomer.balance);
    const expectedBalance = previousBalance + (receivableChanges.get(`id:${customerId}`) ?? 0);
    if (!currentCustomer && Array.isArray(nextCustomer.payments) && nextCustomer.payments.length > 0) {
      return "This account is not permitted to add customer payment history.";
    }
    if (!Number.isFinite(previousBalance) || !Number.isFinite(nextBalance) ||
        Math.abs(nextBalance - expectedBalance) > 0.011) {
      return "Customer balances must match the outstanding credit invoices.";
    }
  }
  for (const [key, change] of receivableChanges) {
    if (key.startsWith("id:") && !nextById.has(key.slice(3)) && Math.abs(change) > 0.001) {
      return "A credit invoice refers to a customer that is no longer available.";
    }
    if (key.startsWith("name:") && Math.abs(change) > 0.001) {
      return "A credit invoice is missing its linked customer record.";
    }
  }
  return null;
}

export function roleCanWriteStoreKey(user: AuthenticatedUser, key: string): boolean {
  const anyPermission = (permissions: string[]) => permissions.some((permission) => hasPermission(user, permission));
  switch (key) {
    case "northstar-inventory-data":
      return anyPermission([
        "pos.create_sales", "pos.quick_create_product", "products.create", "products.edit", "products.delete",
        "stock.receive", "stock.adjust", "purchases.create", "purchases.edit", "sales.edit", "sales.void",
      ]);
    case "northstar-pos-sales":
      return anyPermission(["pos.create_sales", "pos.quick_create_customer", "sales.edit", "sales.void"]);
    case "northstar-customers":
      return anyPermission([
        "pos.quick_create_customer", "pos.credit_payment", "customers.create",
        "customers.edit", "customers.delete", "customer_payments.record", "sales.edit", "sales.void",
      ]);
    case "northstar-suppliers":
      return hasPermission(user, "purchases.manage_suppliers");
    case "northstar-purchases":
    case "northstar-material-records":
      return anyPermission([
        "purchases.create", "purchases.edit", "purchases.delete", "purchases.record_payment",
      ]);
    case "northstar-pos-held-sales":
      return anyPermission(["pos.hold_sales", "pos.recall_sales", "pos.cancel_sales", "pos.quick_create_customer"]);
    case "northstar-report-expenses":
      return hasPermission(user, "reports.expenses");
    case "northstar-store-profile":
      return hasPermission(user, "settings.store_profile");
    case "northstar-receipt-settings":
      return hasPermission(user, "settings.receipts");
    case "northstar-label-settings":
      return hasPermission(user, "settings.labels");
    case "northstar-inventory-settings":
      return hasPermission(user, "settings.access");
    default:
      return false;
  }
}

export function roleCanReadStoreKey(user: AuthenticatedUser, key: string): boolean {
  const anyPermission = (permissions: string[]) => permissions.some((permission) => hasPermission(user, permission));
  switch (key) {
    case "northstar-inventory-data":
      return anyPermission([
        "dashboard.low_stock", "dashboard.recent_transactions", "pos.access", "products.access", "products.create", "products.edit",
        "products.delete", "stock.access", "stock.receive", "stock.adjust", "reports.inventory", "sales.edit", "sales.void",
      ]);
    case "northstar-pos-sales":
      return anyPermission([
        "dashboard.sales_total", "dashboard.transaction_count", "dashboard.recent_transactions",
        "dashboard.payment_breakdown", "pos.access", "sales.access", "reports.sales", "reports.credit",
      ]);
    case "northstar-customers":
      return anyPermission([
        "pos.select_customer", "pos.quick_create_customer", "pos.credit_payment",
        "customers.access", "customers.create", "customers.edit", "customers.delete",
        "customer_payments.access", "reports.credit", "sales.edit", "sales.void",
      ]);
    case "northstar-suppliers":
      return hasPermission(user, "purchases.access");
    case "northstar-purchases":
    case "northstar-material-records":
      return hasPermission(user, "purchases.access");
    case "northstar-pos-held-sales":
      return anyPermission(["pos.hold_sales", "pos.recall_sales"]);
    case "northstar-report-expenses":
      return hasPermission(user, "reports.access");
    case "northstar-store-profile":
    case "northstar-receipt-settings":
      return anyPermission(["pos.access", "settings.access"]);
    case "northstar-label-settings":
      return anyPermission(["products.access", "settings.access"]);
    case "northstar-inventory-settings":
      return anyPermission(["pos.create_sales", "settings.access"]);
    default:
      return false;
  }
}

function parseArrayValue(value: string | null, errorMessage: string): unknown[] {
  const parsed: unknown = value === null ? [] : JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error(errorMessage);
  return parsed;
}

function equalExceptFields(
  first: Record<string, unknown>,
  second: Record<string, unknown>,
  excludedFields: string[],
): boolean {
  const firstCopy = { ...first };
  const secondCopy = { ...second };
  excludedFields.forEach((field) => {
    delete firstCopy[field];
    delete secondCopy[field];
  });
  return JSON.stringify(firstCopy) === JSON.stringify(secondCopy);
}

function cashierInventoryPermissionError(
  user: AuthenticatedUser,
  currentInventoryValue: string | null,
  nextInventoryValue: string | null,
): string | null {
  if (currentInventoryValue === null) return null;
  const currentInventory = parseArrayValue(currentInventoryValue, "Stored inventory data has an invalid format.");
  const nextInventory = parseArrayValue(nextInventoryValue, "Inventory data has an invalid format.");
  const currentById = new Map(
    currentInventory.flatMap((product) =>
      isRecord(product) && typeof product.id === "string" ? [[product.id, product] as const] : [],
    ),
  );
  const nextById = new Map(
    nextInventory.flatMap((product) =>
      isRecord(product) && typeof product.id === "string" ? [[product.id, product] as const] : [],
    ),
  );
  if (currentById.size !== currentInventory.length || nextById.size !== nextInventory.length) {
    return "Inventory data contains an invalid or duplicate product.";
  }

  for (const [productId, currentProduct] of currentById) {
    if (!nextById.has(productId) && !hasPermission(user, "products.delete")) {
      return "This account is not permitted to delete products.";
    }
  }
  for (const [productId, nextProduct] of nextById) {
    const currentProduct = currentById.get(productId);
    if (!currentProduct) {
      if (!hasPermission(user, "products.create") &&
          !hasPermission(user, "pos.quick_create_product")) {
        return "This account is not permitted to create products.";
      }
      continue;
    }
    if (!isRecord(currentProduct) || !isRecord(nextProduct)) {
      return "Inventory data contains an invalid product.";
    }
    if (!equalExceptFields(currentProduct, nextProduct, ["stock", "movements"]) &&
        !hasPermission(user, "products.edit") &&
        !hasPermission(user, "purchases.create") &&
        !hasPermission(user, "purchases.edit")) {
      return "This account is not permitted to change product details.";
    }
  }
  return null;
}

function cashierSaleInventoryError(
  currentInventoryValue: string | null,
  nextInventoryValue: string | null,
  currentSalesValue: string | null,
  nextSalesValue: string | null,
): string | null {
  const currentInventory = parseArrayValue(currentInventoryValue, "Stored inventory data has an invalid format.");
  const nextInventory = parseArrayValue(nextInventoryValue, "Inventory data has an invalid format.");
  const currentSales = parseArrayValue(currentSalesValue, "Stored sale data has an invalid format.");
  const nextSales = parseArrayValue(nextSalesValue, "Sale data has an invalid format.");
  const currentByReference = new Map(
    currentSales.flatMap((sale) =>
      isRecord(sale) && typeof sale.reference === "string" ? [[sale.reference, sale] as const] : [],
    ),
  );
  const nextByReference = new Map(
    nextSales.flatMap((sale) =>
      isRecord(sale) && typeof sale.reference === "string" ? [[sale.reference, sale] as const] : [],
    ),
  );
  const references = new Set([...currentByReference.keys(), ...nextByReference.keys()]);
  const expectedStockChanges = new Map<string, number>();
  const affectedReferences = new Set<string>();
  const addSaleQuantities = (sale: unknown, multiplier: number) => {
    if (!isRecord(sale) || !Array.isArray(sale.items)) return;
    for (const item of sale.items) {
      if (!isRecord(item) || typeof item.productId !== "string" ||
          typeof item.quantity !== "number" || !Number.isFinite(item.quantity) || item.quantity <= 0) {
        return;
      }
      expectedStockChanges.set(
        item.productId,
        (expectedStockChanges.get(item.productId) ?? 0) + item.quantity * multiplier,
      );
    }
  };
  for (const reference of references) {
    const currentSale = currentByReference.get(reference);
    const nextSale = nextByReference.get(reference);
    if (JSON.stringify(currentSale) === JSON.stringify(nextSale)) continue;
    affectedReferences.add(reference);
    if (currentSale && isRecord(currentSale) && currentSale.voided !== true) {
      addSaleQuantities(currentSale, 1);
    }
    if (nextSale && isRecord(nextSale) && nextSale.voided !== true) {
      addSaleQuantities(nextSale, -1);
    }
  }
  const currentById = new Map(
    currentInventory.flatMap((product) =>
      isRecord(product) && typeof product.id === "string" ? [[product.id, product] as const] : [],
    ),
  );
  const nextById = new Map(
    nextInventory.flatMap((product) =>
      isRecord(product) && typeof product.id === "string" ? [[product.id, product] as const] : [],
    ),
  );
  if (currentById.size !== currentInventory.length || nextById.size !== nextInventory.length ||
      currentById.size !== nextById.size) {
    return "Sales-only accounts cannot create or remove products while adjusting an invoice.";
  }
  const movementReferences = new Set<string>();
  affectedReferences.forEach((reference) => {
    movementReferences.add(`#${reference}`);
    movementReferences.add(`#VOID-${reference}`);
  });
  for (const [productId, currentProduct] of currentById) {
    const nextProduct = nextById.get(productId);
    if (!isRecord(currentProduct) || !isRecord(nextProduct)) {
      return "Inventory data contains an invalid product.";
    }
    const currentStock = Number(currentProduct.stock);
    const nextStock = Number(nextProduct.stock);
    const expectedChange = expectedStockChanges.get(productId) ?? 0;
    if (!Number.isFinite(currentStock) || !Number.isFinite(nextStock) ||
        Math.abs(nextStock - currentStock - expectedChange) > 0.001) {
      return "Inventory stock changes must match the edited or voided invoices.";
    }
    const currentMovements = Array.isArray(currentProduct.movements) ? currentProduct.movements : [];
    const nextMovements = Array.isArray(nextProduct.movements) ? nextProduct.movements : [];
    const unrelatedCurrentMovements = currentMovements.filter((movement) =>
      !isRecord(movement) || typeof movement.reference !== "string" ||
      !movementReferences.has(movement.reference),
    );
    const unrelatedNextMovements = nextMovements.filter((movement) =>
      !isRecord(movement) || typeof movement.reference !== "string" ||
      !movementReferences.has(movement.reference),
    );
    if (JSON.stringify(unrelatedCurrentMovements) !== JSON.stringify(unrelatedNextMovements)) {
      return "Sales-only accounts cannot change unrelated inventory movements.";
    }
  }
  return null;
}

function cashierNewSalePermissionError(
  user: AuthenticatedUser,
  currentSalesValue: string | null,
  nextSalesValue: string | null,
  inventoryValue: string | null,
  purchasesValue: string | null,
  costingSettingsValue: string | null,
): string | null {
  const currentSales = parseArrayValue(currentSalesValue, "Stored sale data has an invalid format.");
  const nextSales = parseArrayValue(nextSalesValue, "Sale data has an invalid format.");
  const existingReferences = new Set(
    currentSales.flatMap((sale) =>
      isRecord(sale) && typeof sale.reference === "string" ? [sale.reference] : [],
    ),
  );
  const newSaleReferences = new Set(
    nextSales.flatMap((sale) =>
      isRecord(sale) && typeof sale.reference === "string" && !existingReferences.has(sale.reference)
        ? [`#${sale.reference}`]
        : [],
    ),
  );
  const inventory = parseArrayValue(inventoryValue, "Stored inventory data has an invalid format.");
  const purchases = parseArrayValue(purchasesValue, "Stored purchase data has an invalid format.");
  const costingSettings: unknown = costingSettingsValue === null ? null : JSON.parse(costingSettingsValue);
  const costingMethod = isRecord(costingSettings) &&
    ["weighted-average", "fifo", "lifo"].includes(String(costingSettings.method))
    ? String(costingSettings.method)
    : "weighted-average";
  const products = new Map(
    inventory.flatMap((product) =>
      isRecord(product) && typeof product.id === "string" ? [[product.id, product] as const] : [],
    ),
  );
  const currentByReference = new Map(
    currentSales.flatMap((sale) =>
      isRecord(sale) && typeof sale.reference === "string" ? [[sale.reference, sale] as const] : [],
    ),
  );
  const nextByReference = new Map(
    nextSales.flatMap((sale) =>
      isRecord(sale) && typeof sale.reference === "string" ? [[sale.reference, sale] as const] : [],
    ),
  );
  if (nextByReference.size !== nextSales.length) return "Sale data contains duplicate invoice references.";

  for (const [reference, currentSale] of currentByReference) {
    const nextSale = nextByReference.get(reference);
    if (!nextSale) {
      if (!hasPermission(user, "sales.void")) {
        return "This account is not permitted to remove sales.";
      }
      continue;
    }
    if (JSON.stringify(currentSale) === JSON.stringify(nextSale)) continue;
    if (!isRecord(currentSale) || !isRecord(nextSale)) return "Sale data has an invalid format.";
    if (!isCreditSaleRecord(currentSale) && isCreditSaleRecord(nextSale) &&
        !hasPermission(user, "pos.credit_payment")) {
      return "This account is not permitted to create credit invoices.";
    }
    if (equalExceptFields(currentSale, nextSale, ["voided", "voidedAt", "voidedBy"])) {
      if (!hasPermission(user, "sales.void")) {
        return "This account is not permitted to void sales.";
      }
    } else if (equalExceptFields(currentSale, nextSale, ["customer", "customerId"])) {
      if (!hasPermission(user, "sales.edit") && !hasPermission(user, "pos.quick_create_customer")) {
        return "This account is not permitted to change sales.";
      }
    } else if (!hasPermission(user, "sales.edit")) {
      return "This account is not permitted to edit sales.";
    }
  }

  for (const sale of nextSales) {
    if (!isRecord(sale) || typeof sale.reference !== "string") {
      return "Sale data is missing a valid invoice reference.";
    }
    if (existingReferences.has(sale.reference)) continue;
    if (!hasPermission(user, "pos.create_sales")) {
      return "This account is not permitted to create sales.";
    }
    if (sale.paymentMethod === "Split" && !hasPermission(user, "pos.use_split_payment")) {
      return "This account is not permitted to use split payments.";
    }
    if (isCreditSaleRecord(sale) && !hasPermission(user, "pos.credit_payment")) {
      return "This account is not permitted to create credit invoices.";
    }
    if (!Array.isArray(sale.items)) return "Sale data has an invalid item list.";

    for (const item of sale.items) {
      if (!isRecord(item) || typeof item.productId !== "string") {
        return "Sale data contains an invalid product.";
      }
      const product = products.get(item.productId);
      if (!product) return "Sale data refers to a product that is not available.";
      const quantity = typeof item.quantity === "number" ? item.quantity : Number.NaN;
      const unitPrice = typeof item.unitPrice === "number" ? item.unitPrice : Number.NaN;
      const discount = item.discountPerUnit === undefined
        ? 0
        : typeof item.discountPerUnit === "number" ? item.discountPerUnit : Number.NaN;
      const cost = typeof product.cost === "number" ? product.cost : Number.NaN;
      const costSnapshot = item.unitCostSnapshot;
      if (!Number.isFinite(quantity) || quantity <= 0 ||
          !Number.isFinite(unitPrice) || unitPrice < 0 ||
          !Number.isFinite(discount) || discount < 0 ||
          !Number.isFinite(cost) ||
          (costSnapshot !== undefined &&
            (typeof costSnapshot !== "number" || !Number.isFinite(costSnapshot) ||
              costSnapshot < 0))) {
        return "Sale data contains invalid prices or quantities.";
      }
      if (costSnapshot !== undefined) {
        if (costingMethod === "weighted-average" && Math.abs(costSnapshot - cost) > 0.001) {
          return "Sale data contains an invalid cost snapshot for the saved costing method.";
        }
        if (costingMethod !== "weighted-average") {
          let minCost = cost;
          let maxCost = cost;
          const includeCandidateCost = (candidateCost: number) => {
            minCost = Math.min(minCost, candidateCost);
            maxCost = Math.max(maxCost, candidateCost);
          };
          if (Array.isArray(product.movements)) {
            for (const movement of product.movements) {
              if (isRecord(movement) && typeof movement.unitCostSnapshot === "number" &&
                  Number.isFinite(movement.unitCostSnapshot) && movement.unitCostSnapshot >= 0 &&
                  !(typeof movement.reference === "string" && newSaleReferences.has(movement.reference))) {
                includeCandidateCost(movement.unitCostSnapshot);
              }
            }
          }
          for (const purchase of purchases) {
            if (isRecord(purchase) && purchase.productId === item.productId &&
                typeof purchase.unitCost === "number" && Number.isFinite(purchase.unitCost) &&
                purchase.unitCost >= 0) {
              includeCandidateCost(purchase.unitCost);
            }
          }
          for (const priorSale of currentSales) {
            if (!isRecord(priorSale) || !Array.isArray(priorSale.items)) continue;
            for (const priorItem of priorSale.items) {
              if (isRecord(priorItem) && priorItem.productId === item.productId &&
                  typeof priorItem.unitCostSnapshot === "number" &&
                  Number.isFinite(priorItem.unitCostSnapshot) && priorItem.unitCostSnapshot >= 0) {
                includeCandidateCost(priorItem.unitCostSnapshot);
              }
            }
          }
          if (costSnapshot < minCost - 0.001 || costSnapshot > maxCost + 0.001) {
            return "Sale data contains a cost snapshot outside this product's recorded cost range.";
          }
        }
      }
      if (discount > 0 && !hasPermission(user, "pos.apply_discount")) {
        return "This account is not permitted to apply discounts.";
      }
      if (unitPrice - discount < cost - 0.001 &&
          !hasPermission(user, "pos.discount_below_cost")) {
        return "This account is not permitted to sell below cost.";
      }

      const wholesaleQuantity = Number(product.minimumWholesaleQuantity);
      const wholesalePrice = Number(product.wholesalePrice);
      const standardPrice = Number(product.price);
      const expectedPrice = Number.isFinite(wholesaleQuantity) && wholesaleQuantity > 0 &&
        Number.isFinite(wholesalePrice) && wholesalePrice > 0 &&
        Number.isInteger(quantity) && quantity >= wholesaleQuantity
        ? wholesalePrice
        : standardPrice;
      if (!Number.isFinite(expectedPrice) ||
          Math.abs(unitPrice - expectedPrice) > 0.001 &&
          !hasPermission(user, "pos.override_price")) {
        return "This account is not permitted to override product prices.";
      }
    }
  }
  return null;
}

export async function commitStoreData(input: {
  user: AuthenticatedUser;
  storeId: string;
  expectedVersion: number;
  requestId: string;
  data: StoreDataValues;
}): Promise<StoreDataCommitResult> {
  const { user, storeId, expectedVersion, requestId, data } = input;
  const pool = getPool();
  const client = await pool.connect();
  const payloadHash = createHash("sha256").update(JSON.stringify(data)).digest("hex");

  try {
    await client.query("BEGIN");

    if (!hasCompanyWideReportAccess(user.role) && !user.stores.some((item) => item.id === storeId)) {
      await client.query("ROLLBACK");
      return { ok: false, status: 403, error: "You can only sync your assigned store." };
    }

    const store = await client.query<{ id: string }>(
      "SELECT id FROM stores WHERE id = $1 FOR SHARE",
      [storeId],
    );
    if (!store.rowCount) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, error: "That store is not available in the database." };
    }

    await client.query(
      `INSERT INTO store_data_revisions (store_id, version)
       VALUES ($1, 0)
       ON CONFLICT (store_id) DO NOTHING`,
      [storeId],
    );
    const revision = await client.query<{ version: string }>(
      "SELECT version FROM store_data_revisions WHERE store_id = $1 FOR UPDATE",
      [storeId],
    );
    const currentVersion = Number(revision.rows[0]?.version);
    if (!Number.isSafeInteger(currentVersion) || currentVersion < 0) {
      throw new Error("Store data has an invalid revision.");
    }

    const previousRequest = await client.query<{
      payload_hash: string;
      result_version: string;
    }>(
      `SELECT payload_hash, result_version FROM store_data_sync_requests
       WHERE store_id = $1 AND request_id = $2`,
      [storeId, requestId],
    );
    if (previousRequest.rowCount) {
      if (previousRequest.rows[0].payload_hash !== payloadHash) {
        await client.query("ROLLBACK");
        return { ok: false, status: 409, error: "That sync request ID was already used for different data." };
      }
      const resultVersion = Number(previousRequest.rows[0].result_version);
      if (!Number.isSafeInteger(resultVersion) || resultVersion < 0) {
        throw new Error("A store sync request has an invalid revision.");
      }
      await client.query("COMMIT");
      return { ok: true, version: resultVersion, changed: false, replayed: true };
    }

    if (currentVersion !== expectedVersion) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        error: "This store changed on another device. Reload the POS before saving more changes.",
      };
    }

    const keys = Object.keys(data);
    const savedKeys = [...new Set([
      ...keys,
      ...ACCOUNTING_SOURCE_KEYS,
      "northstar-inventory-data",
    ])];
    const saved = savedKeys.length
      ? await client.query<{ storage_key: string; value: string }>(
          `SELECT storage_key, value FROM store_data
           WHERE store_id = $1 AND storage_key = ANY($2::text[])`,
          [storeId, savedKeys],
        )
      : { rows: [] as Array<{ storage_key: string; value: string }> };
    const tombstones = keys.length
      ? await client.query<{ storage_key: string }>(
          `SELECT storage_key FROM store_data_tombstones
           WHERE store_id = $1 AND storage_key = ANY($2::text[])`,
          [storeId, keys],
        )
      : { rows: [] as Array<{ storage_key: string }> };
    const savedByKey = new Map(saved.rows.map((row) => [row.storage_key, row.value]));
    const tombstonesByKey = new Set(tombstones.rows.map((row) => row.storage_key));
    if (!hasCompanyWideReportAccess(user.role) && !user.canManageCredit) {
      const currentSales = savedByKey.get("northstar-pos-sales") ?? null;
      const nextSales = Object.prototype.hasOwnProperty.call(data, "northstar-pos-sales")
        ? data["northstar-pos-sales"]
        : currentSales;
      const currentCustomers = savedByKey.get("northstar-customers") ?? null;
      const nextCustomers = Object.prototype.hasOwnProperty.call(data, "northstar-customers")
        ? data["northstar-customers"]
        : currentCustomers;
      const creditBalanceError = creditBalanceChangeError(
        currentSales,
        nextSales,
        currentCustomers,
        nextCustomers,
      );
      if (creditBalanceError) {
        await client.query("ROLLBACK");
        return {
          ok: false,
          status: 403,
          error: creditBalanceError,
        };
      }
    }
    const changedKeys = Object.entries(data).filter(([key, value]) =>
      value === null
        ? savedByKey.has(key) || !tombstonesByKey.has(key)
        : savedByKey.get(key) !== value || tombstonesByKey.has(key),
    );
    if (changedKeys.some(([key]) =>
      ACCOUNTING_SOURCE_KEYS.includes(key as (typeof ACCOUNTING_SOURCE_KEYS)[number]) ||
      key === "northstar-inventory-data",
    )) {
      const currentAccountingSnapshot: Record<string, string | null> = {};
      const nextAccountingSnapshot: Record<string, string | null> = {};
      for (const key of [...ACCOUNTING_SOURCE_KEYS, "northstar-inventory-data"]) {
        currentAccountingSnapshot[key] = savedByKey.get(key) ?? null;
        nextAccountingSnapshot[key] = Object.prototype.hasOwnProperty.call(data, key)
          ? data[key]
          : currentAccountingSnapshot[key];
      }
      await syncAccountingStoreData(
        client,
        storeId,
        currentAccountingSnapshot,
        nextAccountingSnapshot,
      );
    }
    if (!hasCompanyWideReportAccess(user.role)) {
      const forbiddenKey = changedKeys.find(([key]) => !roleCanWriteStoreKey(user, key));
      if (forbiddenKey) {
        await client.query("ROLLBACK");
        return {
          ok: false,
          status: 403,
          error: "This account is not permitted to change data in that section.",
        };
      }
      if (changedKeys.some(([key]) => key === "northstar-inventory-data")) {
        const inventoryError = cashierInventoryPermissionError(
          user,
          savedByKey.get("northstar-inventory-data") ?? null,
          data["northstar-inventory-data"] ?? null,
        );
        if (inventoryError) {
          await client.query("ROLLBACK");
          return { ok: false, status: 403, error: inventoryError };
        }
        const canChangeInventoryOutsideSales = [
          "pos.create_sales", "pos.quick_create_product", "products.create", "products.delete",
          "stock.receive", "stock.adjust", "purchases.create", "purchases.edit",
        ].some((permission) => hasPermission(user, permission));
        if (!canChangeInventoryOutsideSales) {
          const saleInventoryError = cashierSaleInventoryError(
            savedByKey.get("northstar-inventory-data") ?? null,
            data["northstar-inventory-data"] ?? null,
            savedByKey.get("northstar-pos-sales") ?? null,
            data["northstar-pos-sales"] ?? savedByKey.get("northstar-pos-sales") ?? null,
          );
          if (saleInventoryError) {
            await client.query("ROLLBACK");
            return { ok: false, status: 403, error: saleInventoryError };
          }
        }
      }
      if (changedKeys.some(([key]) => key === "northstar-pos-sales")) {
        const saleError = cashierNewSalePermissionError(
          user,
          savedByKey.get("northstar-pos-sales") ?? null,
          data["northstar-pos-sales"] ?? savedByKey.get("northstar-pos-sales") ?? null,
          data["northstar-inventory-data"] ?? savedByKey.get("northstar-inventory-data") ?? null,
          data["northstar-purchases"] ?? savedByKey.get("northstar-purchases") ?? null,
          data["northstar-inventory-settings"] ?? savedByKey.get("northstar-inventory-settings") ?? null,
        );
        if (saleError) {
          await client.query("ROLLBACK");
          return { ok: false, status: 403, error: saleError };
        }
      }
    }
    const changed = changedKeys.length > 0;
    const nextVersion = changed ? currentVersion + 1 : currentVersion;

    for (const [key, value] of changedKeys) {
      if (value === null) {
        await client.query(
          "DELETE FROM store_data WHERE store_id = $1 AND storage_key = $2",
          [storeId, key],
        );
        await client.query(
          `INSERT INTO store_data_tombstones (store_id, storage_key, updated_at)
           VALUES ($1, $2, now())
           ON CONFLICT (store_id, storage_key) DO UPDATE
           SET updated_at = now()`,
          [storeId, key],
        );
      } else {
        await client.query(
          `INSERT INTO store_data (store_id, storage_key, value, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (store_id, storage_key) DO UPDATE
           SET value = EXCLUDED.value, updated_at = now()`,
          [storeId, key, value],
        );
        await client.query(
          "DELETE FROM store_data_tombstones WHERE store_id = $1 AND storage_key = $2",
          [storeId, key],
        );
      }
    }

    if (changed) {
      await client.query(
        `UPDATE store_data_revisions
         SET version = $2, updated_at = now()
         WHERE store_id = $1`,
        [storeId, nextVersion],
      );
      await client.query(
        "SELECT pg_notify('northstar_store_data', $1)",
        [JSON.stringify({ storeId, version: nextVersion })],
      );
    }
    await client.query(
      `INSERT INTO store_data_sync_requests (store_id, request_id, payload_hash, result_version)
       VALUES ($1, $2, $3, $4)`,
      [storeId, requestId, payloadHash, nextVersion],
    );
    await client.query(
      "DELETE FROM store_data_sync_requests WHERE store_id = $1 AND created_at < now() - interval '30 days'",
      [storeId],
    );
    await client.query("COMMIT");
    return { ok: true, version: nextVersion, changed, replayed: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

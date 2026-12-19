type RecordValue = Record<string, unknown>;

export type ProfitLossAccountBalance = {
  systemKey: string | null;
  accountType: string;
  debits: number;
  credits: number;
};

export type ProfitLossStoreSource = {
  id: string;
  name: string;
  inventory: string | null;
  sales: string | null;
  purchases: string | null;
  expenses: string | null;
  customers: string | null;
  accounts: ProfitLossAccountBalance[];
  reviewRequired: number;
};

type ProfitAmountRow = {
  name: string;
  units: number;
  sales: number;
  cost: number;
  grossProfit: number;
};

export type InvoiceRow = {
  storeId: string;
  invoice: string;
  date: string;
  customer: string;
  location: string;
  sales: number;
  cost: number;
  grossProfit: number;
};

export type ProfitLossInvoiceDetail = {
  storeId: string;
  invoice: string;
  date: string;
  status: string;
  paymentStatus: string;
  customer: string;
  customerAddress: string;
  customerPhone: string;
  shipping: number | null;
  paymentMethod: string;
  note: string;
  items: Array<{
    sku: string;
    name: string;
    lotExpiry: string;
    quantity: number;
    unit: string;
    unitPrice: number;
    discount: number;
    tax: number | null;
    priceWithTax: number | null;
    subtotal: number;
  }>;
  payments: Array<{
    date: string;
    reference: string;
    amount: number;
    method: string;
    note: string;
  }>;
  subtotal: number;
  discount: number;
  tax: number | null;
  roundOff: number | null;
  total: number;
  paid: number;
  balanceDue: number;
  change: number;
};

type PeriodRow = {
  name: string;
  invoices: number;
  sales: number;
  grossProfit: number;
};

export type ProfitLossReport = {
  start: string;
  end: string;
  summary: {
    openingStockCost: number;
    openingStockRetail: number;
    closingStockCost: number;
    closingStockRetail: number;
    purchases: number;
    purchaseDiscounts: number;
    sales: number;
    salesDiscounts: number;
    netSales: number;
    cogs: number;
    grossProfit: number;
    operatingExpenses: number;
    netProfit: number;
    stockAdjustmentLoss: number;
    stockRecovered: number;
    reviewRequired: number;
    estimatedCostLines: number;
  };
  stores: Array<{
    id: string;
    name: string;
    sales: number;
    cogs: number;
    expenses: number;
    netProfit: number;
  }>;
  products: Array<ProfitAmountRow & { sku: string; category: string; brand: string }>;
  categories: ProfitAmountRow[];
  brands: ProfitAmountRow[];
  invoices: InvoiceRow[];
  customers: PeriodRow[];
  dates: PeriodRow[];
  days: PeriodRow[];
};

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRecords(value: string | null, label: string): RecordValue[] {
  if (value === null) return [];
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every(isRecord)) {
    throw new Error(`Stored ${label} data contains invalid records.`);
  }
  return parsed;
}

function numberValue(value: unknown, label: string, fallback = 0): number {
  if (value === undefined || value === null || value === "") return fallback;
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount)) throw new Error(`${label} contains an invalid amount.`);
  return amount;
}

function dateValue(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} is missing a valid date.`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${label} contains an invalid date.`);
  }
  return value;
}

function timestampDate(value: unknown, label: string): string {
  const timestamp = numberValue(value, label, Number.NaN);
  if (!Number.isFinite(timestamp) || Math.abs(timestamp) > 8_640_000_000_000_000) {
    throw new Error(`${label} is missing a valid timestamp.`);
  }
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(timestamp);
  const dateParts = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
}

function isWithin(date: string, start: string, end: string): boolean {
  return date >= start && date <= end;
}

function addAmount(target: Map<string, ProfitAmountRow>, key: string, units: number, sales: number, cost: number): void {
  const current = target.get(key) ?? { name: key, units: 0, sales: 0, cost: 0, grossProfit: 0 };
  current.units += units;
  current.sales += sales;
  current.cost += cost;
  current.grossProfit += sales - cost;
  target.set(key, current);
}

function addPeriod(target: Map<string, PeriodRow>, name: string, sales: number, grossProfit: number): void {
  const current = target.get(name) ?? { name, invoices: 0, sales: 0, grossProfit: 0 };
  current.invoices += 1;
  current.sales += sales;
  current.grossProfit += grossProfit;
  target.set(name, current);
}

function rounded(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function accountAmount(accounts: ProfitLossAccountBalance[], accountType: string, systemKey?: string): number {
  return accounts
    .filter((account) => account.accountType === accountType && (systemKey === undefined || account.systemKey === systemKey))
    .reduce((sum, account) => sum + (
      accountType === "revenue"
        ? account.credits - account.debits
        : account.debits - account.credits
    ), 0);
}

export function buildProfitLossReport(
  sources: ProfitLossStoreSource[],
  start: string,
  end: string,
): ProfitLossReport {
  const summary = {
    openingStockCost: 0,
    openingStockRetail: 0,
    closingStockCost: 0,
    closingStockRetail: 0,
    purchases: 0,
    purchaseDiscounts: 0,
    sales: 0,
    salesDiscounts: 0,
    netSales: 0,
    cogs: 0,
    grossProfit: 0,
    operatingExpenses: 0,
    netProfit: 0,
    stockAdjustmentLoss: 0,
    stockRecovered: 0,
    reviewRequired: 0,
    estimatedCostLines: 0,
  };
  const products = new Map<string, ProfitAmountRow & { sku: string; category: string; brand: string }>();
  const categories = new Map<string, ProfitAmountRow>();
  const brands = new Map<string, ProfitAmountRow>();
  const customers = new Map<string, PeriodRow>();
  const dates = new Map<string, PeriodRow>();
  const days = new Map<string, PeriodRow>();
  const invoices: InvoiceRow[] = [];
  const stores: ProfitLossReport["stores"] = [];

  for (const source of sources) {
    const inventory = parseRecords(source.inventory, `${source.name} inventory`);
    const sales = parseRecords(source.sales, `${source.name} sales`);
    const purchases = parseRecords(source.purchases, `${source.name} purchases`);
    const expenses = parseRecords(source.expenses, `${source.name} expenses`);
    const productById = new Map<string, RecordValue>();
    const productBySku = new Map<string, RecordValue>();

    let openingStockCost = 0;
    let openingStockRetail = 0;
    let closingStockCost = 0;
    let closingStockRetail = 0;
    let stockAdjustmentLoss = 0;
    let stockRecovered = 0;
    for (const product of inventory) {
      if (typeof product.id === "string" && product.id) productById.set(product.id, product);
      if (typeof product.sku === "string" && product.sku) productBySku.set(product.sku.toLowerCase(), product);
      const currentStock = Math.max(0, numberValue(product.stock, `${source.name} inventory`));
      const unitCost = Math.max(0, numberValue(product.cost, `${source.name} inventory`));
      const retailPrice = Math.max(0, numberValue(product.price, `${source.name} inventory`));
      const movements = product.movements;
      if (movements !== undefined && !Array.isArray(movements)) {
        throw new Error(`${source.name} inventory contains invalid stock movements.`);
      }
      let movementsFromStart = 0;
      let movementsAfterEnd = 0;
      for (const movementValue of (movements ?? [])) {
        if (!isRecord(movementValue)) throw new Error(`${source.name} inventory contains an invalid stock movement.`);
        const movementDate = timestampDate(movementValue.timestamp, `${source.name} stock movement`);
        const quantity = numberValue(movementValue.quantity, `${source.name} stock movement`);
        if (movementDate >= start) movementsFromStart += quantity;
        if (movementDate > end) movementsAfterEnd += quantity;
        if (isWithin(movementDate, start, end) && movementValue.type === "adjust") {
          if (quantity < 0) stockAdjustmentLoss += Math.abs(quantity) * unitCost;
          if (quantity > 0) stockRecovered += quantity * unitCost;
        }
      }
      const openingQuantity = Math.max(0, currentStock - movementsFromStart);
      const closingQuantity = Math.max(0, currentStock - movementsAfterEnd);
      openingStockCost += openingQuantity * unitCost;
      openingStockRetail += openingQuantity * retailPrice;
      closingStockCost += closingQuantity * unitCost;
      closingStockRetail += closingQuantity * retailPrice;
    }

    let purchasesInPeriod = 0;
    let purchaseDiscounts = 0;
    for (const purchase of purchases) {
      if (purchase.voided === true || purchase.deleted === true) continue;
      const date = dateValue(purchase.date, `${source.name} purchase`);
      if (!isWithin(date, start, end)) continue;
      purchasesInPeriod += Math.max(0, numberValue(purchase.total, `${source.name} purchase`));
      purchaseDiscounts += Math.max(0, numberValue(purchase.discountAmount, `${source.name} purchase`));
    }

    const grossSales = accountAmount(source.accounts, "revenue", "sales_revenue");
    const salesDiscounts = source.accounts
      .filter((account) => account.accountType === "revenue" && account.systemKey === "sales_discounts")
      .reduce((sum, account) => sum + account.debits - account.credits, 0);
    const netSales = source.accounts
      .filter((account) => account.accountType === "revenue")
      .reduce((sum, account) => sum + account.credits - account.debits, 0);
    const cogs = accountAmount(source.accounts, "expense", "cost_of_goods_sold");
    const expensesFromLedger = source.accounts
      .filter((account) => account.accountType === "expense" && account.systemKey !== "cost_of_goods_sold")
      .reduce((sum, account) => sum + account.debits - account.credits, 0);
    const storeNetProfit = netSales - cogs - expensesFromLedger;

    summary.openingStockCost += openingStockCost;
    summary.openingStockRetail += openingStockRetail;
    summary.closingStockCost += closingStockCost;
    summary.closingStockRetail += closingStockRetail;
    summary.purchases += purchasesInPeriod;
    summary.purchaseDiscounts += purchaseDiscounts;
    summary.sales += grossSales;
    summary.salesDiscounts += salesDiscounts;
    summary.netSales += netSales;
    summary.cogs += cogs;
    summary.grossProfit += netSales - cogs;
    summary.operatingExpenses += expensesFromLedger;
    summary.netProfit += storeNetProfit;
    summary.reviewRequired += source.reviewRequired;
    stores.push({
      id: source.id,
      name: source.name,
      sales: grossSales,
      cogs,
      expenses: expensesFromLedger,
      netProfit: storeNetProfit,
    });

    for (const sale of sales) {
      if (sale.voided === true || (typeof sale.status === "string" && sale.status.toLowerCase() === "voided")) continue;
      const date = timestampDate(sale.timestamp, `${source.name} sale`);
      if (!isWithin(date, start, end)) continue;
      const invoiceId = typeof sale.reference === "string" && sale.reference ? sale.reference : "Unreferenced sale";
      const saleTotal = Math.max(0, numberValue(sale.total, `${source.name} sale`));
      const customer = typeof sale.customer === "string" && sale.customer.trim() ? sale.customer.trim() : "Walk-in Customer";
      const itemsValue = sale.items;
      if (itemsValue !== undefined && !Array.isArray(itemsValue)) {
        throw new Error(`${source.name} sales contain invalid line items.`);
      }
      if (itemsValue !== undefined && !itemsValue.every(isRecord)) {
        throw new Error(`${source.name} sales contain an invalid line item.`);
      }
      const items = (itemsValue ?? []) as RecordValue[];
      const lineBases = items.map((item) => {
        const quantity = numberValue(item.quantity, `${source.name} sale item`);
        if (quantity <= 0) throw new Error(`${source.name} sale contains an invalid item quantity.`);
        const itemProduct =
          (typeof item.productId === "string" ? productById.get(item.productId) : undefined) ??
          (typeof item.sku === "string" ? productBySku.get(item.sku.toLowerCase()) : undefined);
        const unitPrice = numberValue(item.unitPrice, `${source.name} sale item`,
          numberValue(itemProduct?.price, `${source.name} product`));
        const discountPerUnit = Math.max(0, numberValue(item.discountPerUnit, `${source.name} sale item`));
        return {
          item,
          itemProduct,
          quantity,
          base: Math.max(0, (unitPrice - discountPerUnit) * quantity),
        };
      });
      const totalLineBase = lineBases.reduce((sum, line) => sum + line.base, 0);
      let invoiceCost = 0;
      for (const line of lineBases) {
        const costSnapshot = line.item.unitCostSnapshot;
        let unitCost: number;
        if (typeof costSnapshot === "number" && Number.isFinite(costSnapshot) && costSnapshot >= 0) {
          unitCost = costSnapshot;
        } else {
          unitCost = Math.max(0, numberValue(line.itemProduct?.cost, `${source.name} product`));
          summary.estimatedCostLines += 1;
        }
        const lineCost = unitCost * line.quantity;
        const lineSales = totalLineBase > 0 ? saleTotal * line.base / totalLineBase : 0;
        invoiceCost += lineCost;
        const name = typeof line.item.name === "string" && line.item.name
          ? line.item.name
          : typeof line.itemProduct?.name === "string" ? line.itemProduct.name : "Unidentified product";
        const sku = typeof line.item.sku === "string" ? line.item.sku : String(line.itemProduct?.sku ?? "");
        const category = typeof line.itemProduct?.category === "string"
          ? line.itemProduct.category
          : "Uncategorized";
        const brand = typeof line.itemProduct?.brand === "string" && line.itemProduct.brand
          ? line.itemProduct.brand
          : "Not recorded";
        const productKey = `${source.id}:${typeof line.item.productId === "string" ? line.item.productId : sku || name}`;
        const currentProduct = products.get(productKey) ?? {
          name,
          sku,
          category,
          brand,
          units: 0,
          sales: 0,
          cost: 0,
          grossProfit: 0,
        };
        currentProduct.units += line.quantity;
        currentProduct.sales += lineSales;
        currentProduct.cost += lineCost;
        currentProduct.grossProfit += lineSales - lineCost;
        products.set(productKey, currentProduct);
        addAmount(categories, category, line.quantity, lineSales, lineCost);
        addAmount(brands, brand, line.quantity, lineSales, lineCost);
      }
      const invoiceGrossProfit = saleTotal - invoiceCost;
      const invoice: InvoiceRow = {
        storeId: source.id,
        invoice: invoiceId,
        date,
        customer,
        location: source.name,
        sales: saleTotal,
        cost: invoiceCost,
        grossProfit: invoiceGrossProfit,
      };
      invoices.push(invoice);
      addPeriod(customers, customer, saleTotal, invoiceGrossProfit);
      addPeriod(dates, date, saleTotal, invoiceGrossProfit);
      const weekday = new Date(`${date}T12:00:00.000Z`).toLocaleDateString("en", {
        weekday: "long",
        timeZone: "UTC",
      });
      addPeriod(days, weekday, saleTotal, invoiceGrossProfit);
    }

    for (const expense of expenses) {
      if (expense.voided === true || expense.deleted === true) continue;
      dateValue(expense.date, `${source.name} expense`);
    }
    summary.stockAdjustmentLoss += stockAdjustmentLoss;
    summary.stockRecovered += stockRecovered;
  }

  const rowsByProfit = <T extends { grossProfit: number }>(rows: T[]) =>
    rows.map((row) => Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key, typeof value === "number" ? rounded(value) : value]),
    ) as T).sort((left, right) => right.grossProfit - left.grossProfit);
  const periodRows = (items: Map<string, PeriodRow>) =>
    [...items.values()].map((row) => ({
      ...row,
      sales: rounded(row.sales),
      grossProfit: rounded(row.grossProfit),
    }));

  return {
    start,
    end,
    summary: Object.fromEntries(
      Object.entries(summary).map(([key, value]) => [key, rounded(value)]),
    ) as ProfitLossReport["summary"],
    stores: stores.map((store) => ({
      ...store,
      sales: rounded(store.sales),
      cogs: rounded(store.cogs),
      expenses: rounded(store.expenses),
      netProfit: rounded(store.netProfit),
    })),
    products: rowsByProfit([...products.values()]),
    categories: rowsByProfit([...categories.values()]),
    brands: rowsByProfit([...brands.values()]),
    invoices: invoices
      .map((invoice) => ({
        ...invoice,
        sales: rounded(invoice.sales),
        cost: rounded(invoice.cost),
        grossProfit: rounded(invoice.grossProfit),
      }))
      .sort((left, right) => right.date.localeCompare(left.date) || right.invoice.localeCompare(left.invoice)),
    customers: periodRows(customers).sort((left, right) => right.grossProfit - left.grossProfit),
    dates: periodRows(dates).sort((left, right) => right.name.localeCompare(left.name)),
    days: periodRows(days).sort((left, right) => {
      const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
      return weekdays.indexOf(left.name) - weekdays.indexOf(right.name);
    }),
  };
}

function optionalAmount(record: RecordValue, keys: string[], label: string): number | null {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null && record[key] !== "") {
      return numberValue(record[key], label);
    }
  }
  return null;
}

export function buildProfitLossInvoiceDetail(
  input: {
    storeId: string;
    inventory: string | null;
    sales: string | null;
    customers: string | null;
  },
  reference: string,
): ProfitLossInvoiceDetail | null {
  const sales = parseRecords(input.sales, "sales");
  const matches = sales.filter((sale) => sale.reference === reference);
  if (matches.length > 1) throw new Error("Invoice reference is duplicated in the selected store.");
  const sale = matches[0];
  if (!sale) return null;

  const inventory = parseRecords(input.inventory, "inventory");
  const productById = new Map(
    inventory.flatMap((product) =>
      typeof product.id === "string" ? [[product.id, product] as const] : [],
    ),
  );
  const productBySku = new Map(
    inventory.flatMap((product) =>
      typeof product.sku === "string" ? [[product.sku.toLowerCase(), product] as const] : [],
    ),
  );
  const customers = parseRecords(input.customers, "customers");
  const customerId = typeof sale.customerId === "string" ? sale.customerId : "";
  const customerProfile = customerId
    ? customers.find((customer) => customer.id === customerId)
    : undefined;
  const date = timestampDate(sale.timestamp, "sale");
  const saleCustomer = typeof sale.customer === "string" && sale.customer.trim()
    ? sale.customer.trim()
    : "Walk-in Customer";
  const saleItems = sale.items;
  if (!Array.isArray(saleItems) || !saleItems.every(isRecord)) {
    throw new Error("Sale contains invalid line items.");
  }
  if (sale.paymentBreakdown !== undefined &&
      (!Array.isArray(sale.paymentBreakdown) || !sale.paymentBreakdown.every(isRecord))) {
    throw new Error("Sale contains invalid payment details.");
  }
  const items = saleItems.map((item) => {
    const product =
      (typeof item.productId === "string" ? productById.get(item.productId) : undefined) ??
      (typeof item.sku === "string" ? productBySku.get(item.sku.toLowerCase()) : undefined);
    const quantity = numberValue(item.quantity, "sale item");
    const unitPrice = numberValue(item.unitPrice, "sale item");
    const discountPerUnit = numberValue(item.discountPerUnit, "sale item");
    if (quantity <= 0 || unitPrice < 0 || discountPerUnit < 0 || discountPerUnit > unitPrice) {
      throw new Error("Sale contains an invalid product amount.");
    }
    const tax = optionalAmount(item, ["taxAmount"], "sale item tax");
    const subtotal = Math.max(0, (unitPrice - discountPerUnit) * quantity);
    const rawLot = typeof item.lotNumber === "string" ? item.lotNumber : "";
    const expiry = typeof item.expiryDate === "string" ? item.expiryDate : "";
    return {
      sku: typeof item.sku === "string" ? item.sku : String(product?.sku ?? ""),
      name: typeof item.name === "string" ? item.name : String(product?.name ?? "Product"),
      lotExpiry: [rawLot, expiry].filter(Boolean).join(" · ") || "—",
      quantity,
      unit: typeof item.unit === "string" ? item.unit : String(product?.unit ?? "pcs"),
      unitPrice,
      discount: discountPerUnit * quantity,
      tax,
      priceWithTax: tax === null ? null : subtotal + tax,
      subtotal,
    };
  });

  const subtotal = numberValue(sale.subtotal, "sale");
  const discount = numberValue(sale.discount, "sale");
  const total = numberValue(sale.total, "sale");
  const change = numberValue(sale.change, "sale");
  const tendered = numberValue(sale.amountTendered, "sale", total);
  const paid = Math.max(0, Math.min(total, tendered - change));
  const balanceDue = numberValue(sale.balanceDue, "sale", Math.max(0, total - paid));
  const paymentMethod = typeof sale.paymentMethod === "string" ? sale.paymentMethod : "—";
  const isVoided = sale.voided === true || sale.status === "voided";
  const paymentStatus = isVoided
    ? "Voided"
    : balanceDue <= 0 ? "Paid" : paid > 0 ? "Partial" : "Unpaid";
  const paymentNote = typeof sale.paymentNote === "string"
    ? sale.paymentNote
    : typeof sale.note === "string" ? sale.note : "—";
  const paymentRows = Array.isArray(sale.paymentBreakdown)
    ? sale.paymentBreakdown.map((payment) => ({
        date,
        reference: typeof payment.reference === "string" ? payment.reference : "—",
        amount: numberValue(payment.amount, "sale payment"),
        method: typeof payment.method === "string" ? payment.method : "—",
        note: typeof payment.note === "string" ? payment.note : paymentNote,
      }))
    : paid > 0
      ? [{
          date,
          reference: typeof sale.paymentReference === "string" ? sale.paymentReference : "—",
          amount: paid,
          method: paymentMethod,
          note: paymentNote,
        }]
      : [];

  return {
    storeId: input.storeId,
    invoice: reference,
    date,
    status: isVoided ? "Voided" : "Final",
    paymentStatus,
    customer: saleCustomer,
    customerAddress: typeof customerProfile?.address === "string" ? customerProfile.address : "—",
    customerPhone: typeof customerProfile?.phone === "string" ? customerProfile.phone : "—",
    shipping: optionalAmount(sale, ["shippingAmount", "shippingCharge"], "sale shipping"),
    paymentMethod,
    note: typeof sale.note === "string" ? sale.note : "—",
    items,
    payments: paymentRows,
    subtotal,
    discount,
    tax: optionalAmount(sale, ["taxAmount"], "sale tax"),
    roundOff: optionalAmount(sale, ["roundOff", "roundOffAmount"], "sale round off"),
    total,
    paid,
    balanceDue,
    change,
  };
}

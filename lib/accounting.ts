import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

type DataSnapshot = Record<string, string | null>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type AccountType = "asset" | "liability" | "equity" | "revenue" | "expense";

type DefaultAccount = {
  code: string;
  name: string;
  type: AccountType;
  normalBalance: "debit" | "credit";
  key: string;
};

type DraftLine = {
  accountKey: string;
  debitCents: number;
  creditCents: number;
  description: string;
};

type SourceDocument = {
  sourceType: string;
  sourceId: string;
  date: string;
  description: string;
  content: unknown;
  lines: DraftLine[];
  needsReview: boolean;
  reviewNote: string;
  voided?: boolean;
};

const DEFAULT_ACCOUNTS: DefaultAccount[] = [
  { code: "1000", name: "Cash on Hand", type: "asset", normalBalance: "debit", key: "cash" },
  { code: "1010", name: "Bank and Card Clearing", type: "asset", normalBalance: "debit", key: "bank" },
  { code: "1020", name: "Unallocated Payment Clearing", type: "asset", normalBalance: "debit", key: "clearing" },
  { code: "1100", name: "Accounts Receivable", type: "asset", normalBalance: "debit", key: "accounts_receivable" },
  { code: "1200", name: "Inventory", type: "asset", normalBalance: "debit", key: "inventory" },
  { code: "2000", name: "Accounts Payable", type: "liability", normalBalance: "credit", key: "accounts_payable" },
  { code: "2100", name: "VAT Payable", type: "liability", normalBalance: "credit", key: "vat_payable" },
  { code: "2200", name: "VAT Receivable", type: "asset", normalBalance: "debit", key: "vat_receivable" },
  { code: "3000", name: "Owner Capital", type: "equity", normalBalance: "credit", key: "owner_capital" },
  { code: "3100", name: "Retained Earnings", type: "equity", normalBalance: "credit", key: "retained_earnings" },
  { code: "4000", name: "Sales Revenue", type: "revenue", normalBalance: "credit", key: "sales_revenue" },
  { code: "4090", name: "Sales Discounts", type: "revenue", normalBalance: "debit", key: "sales_discounts" },
  { code: "5000", name: "Cost of Goods Sold", type: "expense", normalBalance: "debit", key: "cost_of_goods_sold" },
  { code: "6000", name: "Operating Expenses", type: "expense", normalBalance: "debit", key: "operating_expenses" },
];

const SOURCE_KEYS = [
  "northstar-pos-sales",
  "northstar-purchases",
  "northstar-report-expenses",
  "northstar-customers",
] as const;

function cents(value: unknown): number {
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 9_999_999_999_999) {
    throw new Error("Accounting source contains an invalid amount.");
  }
  return Math.round(amount * 100);
}

function decimal(value: number): string {
  return (value / 100).toFixed(2);
}

function parseRecords(value: string | null, label: string): Record<string, unknown>[] {
  if (value === null) return [];
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every(isRecord)) {
    throw new Error(`${label} source data has an invalid format.`);
  }
  return parsed;
}

function dateOnly(value: unknown, fallbackTimestamp?: unknown): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value) return value;
  }
  const timestamp = typeof fallbackTimestamp === "number" ? fallbackTimestamp : Number(fallbackTimestamp);
  if (Number.isFinite(timestamp) && timestamp > 0) return new Date(timestamp).toISOString().slice(0, 10);
  throw new Error("Accounting source is missing a valid transaction date.");
}

function paymentAccount(method: unknown): string {
  switch (method) {
    case "Cash": return "cash";
    case "Card":
    case "Transfer": return "bank";
    case "Other": return "clearing";
    default: return "clearing";
  }
}

function addLine(
  lines: DraftLine[],
  accountKey: string,
  amountCents: number,
  side: "debit" | "credit",
  description: string,
): void {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new Error("Accounting source contains an invalid journal amount.");
  }
  if (amountCents === 0) return;
  lines.push({
    accountKey,
    debitCents: side === "debit" ? amountCents : 0,
    creditCents: side === "credit" ? amountCents : 0,
    description: description.slice(0, 240),
  });
}

function distributeSaleReceipts(
  sale: Record<string, unknown>,
  totalCents: number,
  lines: DraftLine[],
): number {
  const breakdown = Array.isArray(sale.paymentBreakdown) ? sale.paymentBreakdown : null;
  if (sale.paymentMethod === "Split" && breakdown) {
    let remaining = totalCents;
    for (const payment of breakdown) {
      if (!isRecord(payment)) throw new Error("Split payment contains an invalid payment row.");
      const amount = Math.min(remaining, cents(payment.amount));
      addLine(
        lines,
        payment.method === "Credit" ? "accounts_receivable" : paymentAccount(payment.method),
        amount,
        "debit",
        payment.method === "Credit" ? "Credit sale receivable" : `${String(payment.method)} sale payment`,
      );
      remaining -= amount;
    }
    if (remaining > 0) addLine(lines, "clearing", remaining, "debit", "Unallocated sale payment");
    return 0;
  }

  const tendered = sale.amountTendered === undefined
    ? sale.paymentMethod === "Credit" ? 0 : totalCents
    : Math.min(totalCents, cents(sale.amountTendered));
  if (tendered > 0) {
    addLine(lines, paymentAccount(sale.paymentMethod), tendered, "debit", "Sale payment received");
  }
  return Math.max(0, totalCents - tendered);
}

function buildSaleDocument(
  sale: Record<string, unknown>,
  inventoryById: Map<string, Record<string, unknown>>,
): SourceDocument {
  if (typeof sale.reference !== "string" || !sale.reference || !Number.isFinite(Number(sale.total))) {
    throw new Error("A sale is missing its reference or total.");
  }
  const total = cents(sale.total);
  const subtotal = cents(sale.subtotal ?? sale.total);
  const discount = cents(sale.discount ?? Math.max(0, subtotal - total));
  if (Math.abs(subtotal - discount - total) > 1) {
    throw new Error(`Sale ${sale.reference} does not balance its subtotal, discount, and total.`);
  }
  const lines: DraftLine[] = [];
  const balanceDue = sale.paymentMethod === "Credit"
    ? (sale.balanceDue === undefined ? total - cents(sale.amountTendered ?? 0) : cents(sale.balanceDue))
    : distributeSaleReceipts(sale, total, lines);
  if (sale.paymentMethod === "Credit") {
    const tendered = total - balanceDue;
    if (tendered > 0) addLine(lines, "clearing", tendered, "debit", "Credit invoice amount collected");
  }
  if (balanceDue > 0) addLine(lines, "accounts_receivable", balanceDue, "debit", "Customer receivable");
  if (discount > 0) addLine(lines, "sales_discounts", discount, "debit", "Sales discount");
  if (subtotal > 0) addLine(lines, "sales_revenue", subtotal, "credit", "Product sales");

  const notes: string[] = [];
  let costKnown = true;
  let costTotal = 0;
  if (!Array.isArray(sale.items)) throw new Error(`Sale ${sale.reference} has invalid line items.`);
  for (const item of sale.items) {
    if (!isRecord(item)) throw new Error(`Sale ${sale.reference} has an invalid item.`);
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`Sale ${sale.reference} has an invalid item quantity.`);
    let unitCost = item.unitCostSnapshot;
    if (typeof unitCost !== "number") {
      const product = typeof item.productId === "string" ? inventoryById.get(item.productId) : undefined;
      unitCost = product?.cost;
      costKnown = false;
    }
    if (typeof unitCost !== "number" || !Number.isFinite(unitCost) || unitCost < 0) {
      costKnown = false;
      continue;
    }
    costTotal += Math.round(quantity * unitCost * 100);
  }
  if (sale.items.length && costTotal > 0) {
    addLine(lines, "cost_of_goods_sold", costTotal, "debit", "Cost of goods sold");
    addLine(lines, "inventory", costTotal, "credit", "Inventory relieved");
  }
  if (!costKnown) notes.push("Historical item cost is estimated from current product cost or unavailable; verify cost of goods sold.");
  if (sale.taxAmount === undefined) notes.push("No sales tax/VAT amount is present on the source sale; verify tax treatment.");
  return {
    sourceType: "sale",
    sourceId: sale.reference,
    date: dateOnly(undefined, sale.timestamp),
    description: `Sale ${sale.reference}${typeof sale.customer === "string" ? ` · ${sale.customer}` : ""}`,
    content: sale,
    lines,
    needsReview: notes.length > 0,
    reviewNote: notes.join(" "),
    voided: sale.voided === true,
  };
}

function buildPurchaseDocument(purchase: Record<string, unknown>): SourceDocument {
  if (typeof purchase.id !== "string" || !purchase.id) throw new Error("A purchase is missing its record ID.");
  const total = cents(purchase.total);
  const paid = Math.min(total, cents(purchase.paidAmount ?? 0));
  const outstanding = total - paid;
  const lines: DraftLine[] = [];
  addLine(lines, "inventory", total, "debit", "Inventory purchased");
  if (paid > 0) addLine(lines, "clearing", paid, "credit", "Purchase payment (method not captured)");
  if (outstanding > 0) addLine(lines, "accounts_payable", outstanding, "credit", "Supplier payable");
  return {
    sourceType: "purchase",
    sourceId: purchase.id,
    date: dateOnly(purchase.date, purchase.createdAt),
    description: `Purchase ${String(purchase.reference ?? purchase.id)}${typeof purchase.supplierName === "string" ? ` · ${purchase.supplierName}` : ""}`,
    content: purchase,
    lines,
    needsReview: paid > 0,
    reviewNote: paid > 0 ? "Purchase payment method is not captured in source data; payment is posted to Unallocated Payment Clearing." : "",
    voided: purchase.voided === true || purchase.deleted === true,
  };
}

function buildExpenseDocument(expense: Record<string, unknown>): SourceDocument {
  if (typeof expense.id !== "string" || !expense.id) throw new Error("An expense is missing its record ID.");
  const amount = cents(expense.amount);
  const lines: DraftLine[] = [];
  addLine(lines, "operating_expenses", amount, "debit", String(expense.category ?? "Operating expense"));
  addLine(lines, paymentAccount(expense.paymentMethod), amount, "credit", `Expense paid by ${String(expense.paymentMethod ?? "unallocated method")}`);
  return {
    sourceType: "expense",
    sourceId: expense.id,
    date: dateOnly(expense.date, expense.createdAt),
    description: `${String(expense.category ?? "Expense")} · ${String(expense.description ?? expense.id)}`,
    content: expense,
    lines,
    needsReview: false,
    reviewNote: "",
    voided: expense.voided === true || expense.deleted === true,
  };
}

function buildCustomerPaymentDocument(
  customer: Record<string, unknown>,
  payment: Record<string, unknown>,
): SourceDocument {
  if (typeof customer.id !== "string" || typeof payment.id !== "string") {
    throw new Error("A customer payment is missing its customer or payment ID.");
  }
  const amount = cents(payment.amount);
  const lines: DraftLine[] = [];
  addLine(lines, paymentAccount(payment.method), amount, "debit", `Customer payment · ${String(customer.name ?? customer.id)}`);
  addLine(lines, "accounts_receivable", amount, "credit", "Customer balance collected");
  return {
    sourceType: "customer_payment",
    sourceId: `${customer.id}:${payment.id}`,
    date: dateOnly(undefined, payment.timestamp),
    description: `Customer payment · ${String(customer.name ?? customer.id)} · ${String(payment.reference ?? payment.id)}`,
    content: { customerId: customer.id, payment },
    lines,
    needsReview: paymentAccount(payment.method) === "clearing",
    reviewNote: paymentAccount(payment.method) === "clearing" ? "Payment method was not recognized; verify payment account." : "",
  };
}

function buildDocuments(snapshot: DataSnapshot): SourceDocument[] {
  const inventory = parseRecords(snapshot["northstar-inventory-data"] ?? null, "Inventory");
  const inventoryById = new Map(
    inventory.flatMap((product) =>
      typeof product.id === "string" ? [[product.id, product] as const] : [],
    ),
  );
  const documents: SourceDocument[] = [];
  for (const sale of parseRecords(snapshot["northstar-pos-sales"] ?? null, "Sales")) {
    documents.push(buildSaleDocument(sale, inventoryById));
  }
  for (const purchase of parseRecords(snapshot["northstar-purchases"] ?? null, "Purchases")) {
    documents.push(buildPurchaseDocument(purchase));
  }
  for (const expense of parseRecords(snapshot["northstar-report-expenses"] ?? null, "Expenses")) {
    documents.push(buildExpenseDocument(expense));
  }
  for (const customer of parseRecords(snapshot["northstar-customers"] ?? null, "Customers")) {
    if (!Array.isArray(customer.payments)) continue;
    for (const payment of customer.payments) {
      if (!isRecord(payment)) throw new Error("Customer payment data has an invalid format.");
      documents.push(buildCustomerPaymentDocument(customer, payment));
    }
  }
  const unique = new Set<string>();
  for (const document of documents) {
    const key = `${document.sourceType}:${document.sourceId}`;
    if (unique.has(key)) throw new Error(`Duplicate accounting source record: ${key}.`);
    unique.add(key);
  }
  return documents;
}

export async function ensureAccountingChart(client: PoolClient, storeId: string): Promise<void> {
  await client.query(
    `INSERT INTO accounting_store_setup (store_id)
     VALUES ($1) ON CONFLICT (store_id) DO NOTHING`,
    [storeId],
  );
  for (const account of DEFAULT_ACCOUNTS) {
    await client.query(
      `INSERT INTO accounting_accounts
         (id, store_id, code, name, account_type, normal_balance, system_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (store_id, system_key) DO NOTHING`,
      [`${storeId}:${account.code}`, storeId, account.code, account.name, account.type, account.normalBalance, account.key],
    );
  }
}

async function assertOpenAccountingDate(
  client: PoolClient,
  storeId: string,
  date: string,
): Promise<void> {
  await client.query("SELECT id FROM stores WHERE id = $1 FOR SHARE", [storeId]);
  const result = await client.query(
    `SELECT 1 FROM accounting_period_locks
     WHERE store_id = $1 AND $2::date BETWEEN period_start AND period_end
     LIMIT 1`,
    [storeId, date],
  );
  if (result.rowCount) throw new Error(`Accounting period containing ${date} is closed.`);
}

async function createJournalEntry(
  client: PoolClient,
  input: {
    storeId: string;
    date: string;
    description: string;
    sourceType: string;
    sourceId: string;
    kind: "source" | "manual" | "reversal";
    lines: DraftLine[];
    needsReview?: boolean;
    reviewNote?: string;
    reversalOf?: string;
    postedBy?: string;
    enforceOpenPeriod?: boolean;
  },
): Promise<string | null> {
  const lines = input.lines.filter((line) => line.debitCents || line.creditCents);
  if (!lines.length) return null;
  const debit = lines.reduce((sum, line) => sum + line.debitCents, 0);
  const credit = lines.reduce((sum, line) => sum + line.creditCents, 0);
  if (!Number.isSafeInteger(debit) || debit <= 0 || debit !== credit) {
    throw new Error(`Journal entry "${input.description}" does not balance.`);
  }
  if (input.enforceOpenPeriod !== false) {
    await assertOpenAccountingDate(client, input.storeId, input.date);
  }
  const accountResult = await client.query<{ id: string; system_key: string }>(
    "SELECT id, system_key FROM accounting_accounts WHERE store_id = $1 AND system_key = ANY($2::text[])",
    [input.storeId, [...new Set(lines.map((line) => line.accountKey))]],
  );
  const accounts = new Map(accountResult.rows.map((row) => [row.system_key, row.id]));
  const id = randomUUID();
  await client.query(
    `INSERT INTO accounting_journal_entries
       (id, store_id, entry_number, entry_date, description, source_type,
        source_id, entry_kind, reversal_of, needs_review, review_note, posted_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id, input.storeId, `J-${id.slice(0, 12).toUpperCase()}`, input.date,
      input.description.slice(0, 500), input.sourceType, input.sourceId,
      input.kind, input.reversalOf ?? null, input.needsReview ?? false,
      input.reviewNote ?? "", input.postedBy ?? null,
    ],
  );
  for (const [index, line] of lines.entries()) {
    const accountId = accounts.get(line.accountKey);
    if (!accountId) throw new Error(`Accounting account "${line.accountKey}" is not configured for this store.`);
    await client.query(
      `INSERT INTO accounting_journal_lines
         (entry_id, line_number, account_id, description, debit, credit)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, index + 1, accountId, line.description, decimal(line.debitCents), decimal(line.creditCents)],
    );
  }
  return id;
}

async function reverseJournalEntry(
  client: PoolClient,
  storeId: string,
  entryId: string,
  sourceType: string,
  sourceId: string,
): Promise<void> {
  const existing = await client.query<{
    entry_date: string;
    description: string;
    account_key: string;
    debit: string;
    credit: string;
  }>(
    `SELECT entry.entry_date::text, entry.description, account.system_key AS account_key,
            line.debit::text, line.credit::text
     FROM accounting_journal_entries entry
     JOIN accounting_journal_lines line ON line.entry_id = entry.id
     JOIN accounting_accounts account ON account.id = line.account_id
     WHERE entry.id = $1 AND entry.store_id = $2
     ORDER BY line.line_number`,
    [entryId, storeId],
  );
  if (!existing.rowCount) return;
  const date = new Date().toISOString().slice(0, 10);
  const lines = existing.rows.map((line) => ({
    accountKey: line.account_key,
    debitCents: cents(Number(line.credit)),
    creditCents: cents(Number(line.debit)),
    description: `Reversal: ${line.description}`.slice(0, 240),
  }));
  await createJournalEntry(client, {
    storeId,
    date,
    description: `Reversal of ${existing.rows[0].description}`.slice(0, 500),
    sourceType,
    sourceId,
    kind: "reversal",
    reversalOf: entryId,
    lines,
  });
}

async function upsertSourceDocument(
  client: PoolClient,
  storeId: string,
  document: SourceDocument,
): Promise<void> {
  const contentHash = createHash("sha256")
    .update(JSON.stringify({ content: document.content, voided: document.voided ?? false }))
    .digest("hex");
  const stateResult = await client.query<{ content_hash: string; current_entry_id: string | null }>(
    `SELECT content_hash, current_entry_id FROM accounting_source_state
     WHERE store_id = $1 AND source_type = $2 AND source_id = $3
     FOR UPDATE`,
    [storeId, document.sourceType, document.sourceId],
  );
  const state = stateResult.rows[0];
  if (state?.content_hash === contentHash) return;
  const isCorrection = Boolean(state);
  if (state?.current_entry_id) {
    await reverseJournalEntry(client, storeId, state.current_entry_id, document.sourceType, document.sourceId);
  }
  let currentEntryId: string | null = null;
  let needsReview = document.needsReview;
  let reviewNote = document.reviewNote;
  if (!document.voided) {
    const effectiveDate = isCorrection ? new Date().toISOString().slice(0, 10) : document.date;
    if (isCorrection) {
      needsReview = true;
      reviewNote = [reviewNote, "Source record changed after posting; reversal and corrected entry were posted on the change date."].filter(Boolean).join(" ");
    }
    currentEntryId = await createJournalEntry(client, {
      storeId,
      date: effectiveDate,
      description: document.description,
      sourceType: document.sourceType,
      sourceId: document.sourceId,
      kind: "source",
      lines: document.lines,
      needsReview,
      reviewNote,
    });
  }
  await client.query(
    `INSERT INTO accounting_source_state
       (store_id, source_type, source_id, content_hash, current_entry_id,
        needs_review, review_note, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (store_id, source_type, source_id) DO UPDATE
     SET content_hash = EXCLUDED.content_hash,
         current_entry_id = EXCLUDED.current_entry_id,
         needs_review = EXCLUDED.needs_review,
         review_note = EXCLUDED.review_note,
         updated_at = now()`,
    [storeId, document.sourceType, document.sourceId, contentHash, currentEntryId, needsReview, reviewNote],
  );
}

export async function syncAccountingStoreData(
  client: PoolClient,
  storeId: string,
  current: DataSnapshot,
  next: DataSnapshot,
): Promise<void> {
  await ensureAccountingChart(client, storeId);
  const nextDocuments = buildDocuments(next);
  const nextKeys = new Set(nextDocuments.map((document) => `${document.sourceType}:${document.sourceId}`));
  const priorDocuments = buildDocuments(current);
  const documentsByKey = new Map(nextDocuments.map((document) => [
    `${document.sourceType}:${document.sourceId}`,
    document,
  ]));
  for (const document of priorDocuments) {
    const key = `${document.sourceType}:${document.sourceId}`;
    if (nextKeys.has(key)) continue;
    if (document.sourceType === "sale") continue;
    documentsByKey.set(key, {
      ...document,
      content: { deleted: true, previousContent: document.content },
      lines: [],
      voided: true,
      needsReview: true,
      reviewNote: "Source record was removed; the prior journal entry was reversed.",
    });
  }
  for (const document of documentsByKey.values()) {
    await upsertSourceDocument(client, storeId, document);
  }
}

export async function backfillAccountingStore(
  client: PoolClient,
  storeId: string,
  snapshot: DataSnapshot,
): Promise<void> {
  await syncAccountingStoreData(client, storeId, {}, snapshot);
  await client.query(
    `INSERT INTO accounting_store_setup (store_id, history_backfilled, history_backfilled_at, updated_at)
     VALUES ($1, true, now(), now())
     ON CONFLICT (store_id) DO UPDATE
     SET history_backfilled = true, history_backfilled_at = now(), updated_at = now()`,
    [storeId],
  );
}

export async function createManualJournal(
  client: PoolClient,
  input: {
    storeId: string;
    date: string;
    description: string;
    postedBy: string;
    lines: Array<{ accountId: string; description: string; debit: number; credit: number }>;
  },
): Promise<string> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) ||
      new Date(`${input.date}T00:00:00.000Z`).toISOString().slice(0, 10) !== input.date) {
    throw new Error("Enter a valid journal date.");
  }
  if (!input.description.trim() || input.description.length > 500 || input.lines.length < 2 || input.lines.length > 100) {
    throw new Error("Manual journals require a description and between 2 and 100 lines.");
  }
  await ensureAccountingChart(client, input.storeId);
  const accountRows = await client.query<{ id: string; system_key: string | null }>(
    "SELECT id, system_key FROM accounting_accounts WHERE store_id = $1",
    [input.storeId],
  );
  const allowed = new Map(accountRows.rows.map((row) => [row.id, row.system_key]));
  const draft: DraftLine[] = input.lines.map((line) => {
    if (!allowed.has(line.accountId) ||
        !Number.isFinite(line.debit) || line.debit < 0 ||
        !Number.isFinite(line.credit) || line.credit < 0 ||
        (line.debit > 0) === (line.credit > 0)) {
      throw new Error("Each journal line must use an account in this store and have either a debit or a credit.");
    }
    return {
      accountKey: allowed.get(line.accountId) ?? `manual:${line.accountId}`,
      debitCents: cents(line.debit),
      creditCents: cents(line.credit),
      description: line.description.slice(0, 240),
    };
  });
  const debitTotal = draft.reduce((sum, line) => sum + line.debitCents, 0);
  const creditTotal = draft.reduce((sum, line) => sum + line.creditCents, 0);
  if (debitTotal <= 0 || debitTotal !== creditTotal) {
    throw new Error("Journal debits and credits must be equal and greater than zero.");
  }

  const journalId = randomUUID();
  const entryNumber = `J-${journalId.slice(0, 12).toUpperCase()}`;
  await assertOpenAccountingDate(client, input.storeId, input.date);
  await client.query(
    `INSERT INTO accounting_journal_entries
       (id, store_id, entry_number, entry_date, description, source_type,
        source_id, entry_kind, posted_by)
     VALUES ($1, $2, $3, $4, $5, 'manual', $6, 'manual', $7)`,
    [journalId, input.storeId, entryNumber, input.date, input.description.trim(), journalId, input.postedBy],
  );
  for (const [index, line] of input.lines.entries()) {
    await client.query(
      `INSERT INTO accounting_journal_lines
         (entry_id, line_number, account_id, description, debit, credit)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [journalId, index + 1, line.accountId, line.description.slice(0, 240), decimal(draft[index].debitCents), decimal(draft[index].creditCents)],
    );
  }
  return journalId;
}

export async function closeAccountingPeriod(
  client: PoolClient,
  input: { storeId: string; start: string; end: string; closedBy: string },
): Promise<void> {
  for (const value of [input.start, input.end]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) {
      throw new Error("Enter valid accounting period dates.");
    }
  }
  if (input.end < input.start) throw new Error("Period end cannot be before its start.");
  await client.query(
    `INSERT INTO accounting_period_locks (store_id, period_start, period_end, closed_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (store_id, period_start, period_end) DO NOTHING`,
    [input.storeId, input.start, input.end, input.closedBy],
  );
}

export const ACCOUNTING_SOURCE_KEYS = SOURCE_KEYS;

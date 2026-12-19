"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Summary = {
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

type ProfitAmountRow = {
  name: string;
  units: number;
  sales: number;
  cost: number;
  grossProfit: number;
};

type ProfitLossRow = {
  storeId: string;
  invoice: string;
  date: string;
  customer: string;
  location: string;
  sales: number;
  cost: number;
  grossProfit: number;
};

type InvoiceDetail = {
  storeId: string;
  invoice: string;
  date: string;
  status: string;
  paymentStatus: string;
  customer: string;
  customerAddress: string;
  customerPhone: string;
  location: string;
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

type ProfitLossResponse = {
  error?: string;
  start: string;
  end: string;
  summary: Summary;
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
  invoices: ProfitLossRow[];
  customers: PeriodRow[];
  dates: PeriodRow[];
  days: PeriodRow[];
  availableStores: Array<{ id: string; name: string }>;
};

type TableRow = Record<string, string | number>;
type Column = { key: string; label: string; currency?: boolean };
type Tab = {
  id: string;
  label: string;
  icon: string;
  columns: Column[];
  rows: TableRow[];
};

const currency = new Intl.NumberFormat("en-NG", {
  style: "currency",
  currency: "NGN",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const number = new Intl.NumberFormat("en-NG", { maximumFractionDigits: 2 });

function currentDateRange() {
  const today = new Date().toISOString().slice(0, 10);
  return { start: `${today.slice(0, 7)}-01`, end: today };
}

function downloadCsv(filename: string, columns: Column[], rows: TableRow[]) {
  const csvRows = [
    columns.map((column) => column.label),
    ...rows.map((row) => columns.map((column) => String(row[column.key] ?? ""))),
  ];
  const csv = csvRows
    .map((row) => row.map((value) => `"${value.replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function ProfitLossReport() {
  const dateRange = currentDateRange();
  const [report, setReport] = useState<ProfitLossResponse | null>(null);
  const [storeId, setStoreId] = useState("all");
  const [start, setStart] = useState(dateRange.start);
  const [end, setEnd] = useState(dateRange.end);
  const [applied, setApplied] = useState({ ...dateRange, storeId: "all" });
  const [activeTab, setActiveTab] = useState("products");
  const [search, setSearch] = useState("");
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [hiddenColumns, setHiddenColumns] = useState<string[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedInvoice, setSelectedInvoice] = useState<ProfitLossRow | null>(null);
  const [invoiceDetail, setInvoiceDetail] = useState<InvoiceDetail | null>(null);
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoiceError, setInvoiceError] = useState("");
  const invoiceDialogRef = useRef<HTMLDialogElement>(null);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ start: applied.start, end: applied.end });
      if (applied.storeId !== "all") params.set("storeId", applied.storeId);
      const response = await fetch(`/api/reports/profit-loss?${params.toString()}`, { cache: "no-store" });
      const result = await response.json() as ProfitLossResponse;
      if (!response.ok) {
        setReport(null);
        setError(result.error || "The Profit / Loss report could not be loaded.");
        return;
      }
      setReport(result);
    } catch {
      setReport(null);
      setError("The Profit / Loss report is unavailable. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [applied]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  useEffect(() => {
    const dialog = invoiceDialogRef.current;
    if (selectedInvoice && dialog && !dialog.open) dialog.showModal();
    if (!selectedInvoice && dialog?.open) dialog.close();
  }, [selectedInvoice]);

  useEffect(() => {
    if (!selectedInvoice) {
      setInvoiceDetail(null);
      setInvoiceError("");
      return;
    }

    const invoiceToLoad = selectedInvoice;
    const controller = new AbortController();
    async function loadInvoiceDetail() {
      setInvoiceLoading(true);
      setInvoiceError("");
      setInvoiceDetail(null);
      try {
        const params = new URLSearchParams({
          storeId: invoiceToLoad.storeId,
          invoice: invoiceToLoad.invoice,
        });
        const response = await fetch(`/api/reports/profit-loss/invoice?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const result = await response.json() as InvoiceDetail & { error?: string };
        if (!response.ok) throw new Error(result.error || "Invoice details could not be loaded.");
        if (!controller.signal.aborted) setInvoiceDetail(result);
      } catch (error) {
        if (controller.signal.aborted) return;
        setInvoiceError(error instanceof Error ? error.message : "Invoice details could not be loaded.");
      } finally {
        if (!controller.signal.aborted) setInvoiceLoading(false);
      }
    }
    void loadInvoiceDetail();
    return () => controller.abort();
  }, [selectedInvoice]);

  const summary = report?.summary;
  const tabs = useMemo<Tab[]>(() => {
    if (!report) return [];
    const moneyColumns: Column[] = [
      { key: "sales", label: "Sales", currency: true },
      { key: "cost", label: "Cost of sales", currency: true },
      { key: "grossProfit", label: "Gross profit", currency: true },
    ];
    return [
      {
        id: "products",
        label: "Profit by products",
        icon: "▦",
        columns: [
          { key: "name", label: "Product" },
          { key: "sku", label: "SKU" },
          { key: "category", label: "Category" },
          { key: "brand", label: "Brand" },
          { key: "units", label: "Units sold" },
          ...moneyColumns,
        ],
        rows: report.products,
      },
      {
        id: "categories",
        label: "Profit by categories",
        icon: "◆",
        columns: [
          { key: "name", label: "Category" },
          { key: "units", label: "Units sold" },
          ...moneyColumns,
        ],
        rows: report.categories,
      },
      {
        id: "brands",
        label: "Profit by brands",
        icon: "◈",
        columns: [
          { key: "name", label: "Brand" },
          { key: "units", label: "Units sold" },
          ...moneyColumns,
        ],
        rows: report.brands,
      },
      {
        id: "locations",
        label: "Profit by locations",
        icon: "⌖",
        columns: [
          { key: "name", label: "Location" },
          { key: "sales", label: "Sales", currency: true },
          { key: "cogs", label: "Cost of sales", currency: true },
          { key: "expenses", label: "Expenses", currency: true },
          { key: "netProfit", label: "Net profit", currency: true },
        ],
        rows: report.stores.map((store) => ({
          name: store.name,
          sales: store.sales,
          cogs: store.cogs,
          expenses: store.expenses,
          netProfit: store.netProfit,
        })),
      },
      {
        id: "invoices",
        label: "Profit by invoice",
        icon: "▤",
        columns: [
          { key: "invoice", label: "Invoice No." },
          { key: "date", label: "Date" },
          { key: "customer", label: "Customer" },
          { key: "location", label: "Location" },
          { key: "sales", label: "Sales", currency: true },
          { key: "cost", label: "Cost of sales", currency: true },
          { key: "grossProfit", label: "Gross profit", currency: true },
        ],
        rows: report.invoices.map((invoice) => ({
          storeId: invoice.storeId,
          invoice: invoice.invoice,
          date: invoice.date,
          customer: invoice.customer,
          location: invoice.location,
          sales: invoice.sales,
          cost: invoice.cost,
          grossProfit: invoice.grossProfit,
        })),
      },
      {
        id: "dates",
        label: "Profit by date",
        icon: "▦",
        columns: [
          { key: "name", label: "Date" },
          { key: "invoices", label: "Invoices" },
          { key: "sales", label: "Sales", currency: true },
          { key: "grossProfit", label: "Gross profit", currency: true },
        ],
        rows: report.dates,
      },
      {
        id: "customers",
        label: "Profit by customer",
        icon: "●",
        columns: [
          { key: "name", label: "Customer" },
          { key: "invoices", label: "Invoices" },
          { key: "sales", label: "Sales", currency: true },
          { key: "grossProfit", label: "Gross profit", currency: true },
        ],
        rows: report.customers,
      },
      {
        id: "days",
        label: "Profit by day",
        icon: "▦",
        columns: [
          { key: "name", label: "Day" },
          { key: "invoices", label: "Invoices" },
          { key: "sales", label: "Sales", currency: true },
          { key: "grossProfit", label: "Gross profit", currency: true },
        ],
        rows: report.days,
      },
    ];
  }, [report]);
  const active = tabs.find((tab) => tab.id === activeTab) ?? tabs[0];
  const visibleColumns = active?.columns.filter((column) => !hiddenColumns.includes(column.key)) ?? [];
  const filteredRows = useMemo(() => {
    if (!active) return [];
    const query = search.trim().toLocaleLowerCase();
    return active.rows.filter((row) =>
      !query || Object.values(row).some((value) => String(value).toLocaleLowerCase().includes(query)),
    );
  }, [active, search]);
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageRows = filteredRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => {
    setPage(1);
  }, [activeTab, applied, search]);

  useEffect(() => {
    setHiddenColumns([]);
  }, [activeTab]);

  function applyFilters(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setApplied({ storeId, start, end });
    setShowFilters(false);
  }

  function renderAmount(value: string | number, column: Column) {
    if (column.currency) return currency.format(Number(value) || 0);
    if (typeof value === "number") return number.format(value);
    return value || "—";
  }

  return (
    <>
    <section className="profit-loss-report" aria-labelledby="profit-loss-title">
      <header className="profit-loss-heading">
        <div>
          <p className="eyebrow">Financial performance</p>
          <h1 id="profit-loss-title">Profit / Loss Report</h1>
          <p className="muted-copy">Review sales, cost of goods sold, operating expenses, and profit by business dimension.</p>
        </div>
        <button className="button button-primary profit-loss-print" onClick={() => window.print()} type="button">
          <span aria-hidden="true">▣</span> Print
        </button>
      </header>

      <div className="profit-loss-filter-bar">
        <label className="profit-location-filter">
          <span aria-hidden="true">⌖</span>
          <select
            aria-label="Filter by location"
            value={storeId}
            onChange={(event) => {
              const nextStoreId = event.target.value;
              setStoreId(nextStoreId);
              setApplied((current) => ({ ...current, storeId: nextStoreId }));
            }}
          >
            <option value="all">All locations</option>
            {(report?.availableStores ?? []).map((store) => (
              <option key={store.id} value={store.id}>{store.name}</option>
            ))}
          </select>
        </label>
        <button
          className="button button-primary profit-date-toggle"
          type="button"
          aria-expanded={showFilters}
          onClick={() => setShowFilters((visible) => !visible)}
        >
          <span aria-hidden="true">▦</span> Filter by date
        </button>
      </div>

      {showFilters ? (
        <form className="profit-date-panel" onSubmit={applyFilters}>
          <label>Start date<input type="date" value={start} max={end} onChange={(event) => setStart(event.target.value)} required /></label>
          <label>End date<input type="date" value={end} min={start} onChange={(event) => setEnd(event.target.value)} required /></label>
          <button className="button button-primary" type="submit">Apply filters</button>
        </form>
      ) : null}

      {error ? <div className="notice notice-error" role="alert">{error}</div> : null}
      {loading && !report ? <div className="loading-panel">Loading Profit / Loss report...</div> : null}

      {report && summary ? (
        <>
          <div className="profit-summary-grid">
            <section className="profit-summary-card" aria-label="Stock and operating costs">
              <SummaryLine label="Opening stock (purchase cost, estimated)" value={summary.openingStockCost} />
              <SummaryLine label="Opening stock (retail value, estimated)" value={summary.openingStockRetail} />
              <SummaryLine label="Total purchases" value={summary.purchases} />
              <SummaryLine label="Purchase discounts recorded" value={summary.purchaseDiscounts} />
              <SummaryLine label="Operating expenses (ledger)" value={summary.operatingExpenses} />
              <SummaryLine label="Inventory adjustment loss (not posted)" value={summary.stockAdjustmentLoss} />
            </section>
            <section className="profit-summary-card" aria-label="Sales and closing stock">
              <SummaryLine label="Closing stock (purchase cost, estimated)" value={summary.closingStockCost} />
              <SummaryLine label="Closing stock (retail value, estimated)" value={summary.closingStockRetail} />
              <SummaryLine label="Total sales before discounts" value={summary.sales} />
              <SummaryLine label="Sales discounts" value={summary.salesDiscounts} />
              <SummaryLine label="Net sales (ledger)" value={summary.netSales} />
              <SummaryLine label="Stock recovered (not posted)" value={summary.stockRecovered} />
            </section>
          </div>

          <section className="profit-result-panel" aria-label="Profit and loss totals">
            <article><span>Cost of goods sold</span><strong>{currency.format(summary.cogs)}</strong><small>Posted inventory costs in the ledger</small></article>
            <article className={summary.grossProfit < 0 ? "profit-negative" : ""}><span>Gross profit</span><strong>{currency.format(summary.grossProfit)}</strong><small>Net sales less cost of goods sold</small></article>
            <article className={summary.netProfit < 0 ? "profit-negative" : "profit-positive"}><span>Net profit</span><strong>{currency.format(summary.netProfit)}</strong><small>Gross profit less operating expenses</small></article>
          </section>

          <div className="profit-data-note" role="note">
            <strong>Data notes:</strong> Profit totals use posted accounting entries. Opening/closing stock and product-level costs are estimates from retained inventory history. Brand, shipping, tax, and return details are not fully recorded in POS data.
            {summary.reviewRequired > 0 ? <span> {number.format(summary.reviewRequired)} ledger entries in this period need review.</span> : null}
            {summary.estimatedCostLines > 0 ? <span> {number.format(summary.estimatedCostLines)} product cost lines use current cost estimates.</span> : null}
          </div>

          <section className="profit-detail-section" aria-label="Profit details">
            <div className="profit-tabs" role="group" aria-label="Profit breakdown">
              {tabs.map((tab) => (
                <button
                  className={tab.id === activeTab ? "active" : ""}
                  key={tab.id}
                  type="button"
                  aria-pressed={tab.id === activeTab}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <span aria-hidden="true">{tab.icon}</span>{tab.label}
                </button>
              ))}
            </div>
            {active ? (
              <div className="profit-table-card" aria-label={active.label}>
                <div className="profit-table-tools">
                  <label>
                    <span>Show</span>
                    <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
                      {[10, 25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
                    </select>
                    <span>entries</span>
                  </label>
                  <div className="profit-table-actions">
                    <button type="button" onClick={() => downloadCsv(`profit-loss-${active.id}.csv`, visibleColumns, filteredRows)}>Export CSV</button>
                    <details className="profit-column-menu">
                      <summary>Columns</summary>
                      <div>
                        {active.columns.map((column) => (
                          <label key={column.key}>
                            <input
                              type="checkbox"
                              checked={!hiddenColumns.includes(column.key)}
                              onChange={(event) => setHiddenColumns((current) =>
                                event.target.checked
                                  ? current.filter((key) => key !== column.key)
                                  : [...current, column.key],
                              )}
                            />
                            {column.label}
                          </label>
                        ))}
                      </div>
                    </details>
                  </div>
                  <label className="profit-table-search">Search<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search..." /></label>
                </div>
                <div className="table-scroll">
                  <table className="reports-table profit-table">
                    <thead>
                      <tr>{visibleColumns.map((column) => (
                        <th className={column.currency || column.key === "units" || column.key === "invoices" ? "numeric-cell" : ""} key={column.key}>
                          {column.label}
                        </th>
                      ))}</tr>
                    </thead>
                    <tbody>
                      {pageRows.map((row, index) => (
                        <tr key={`${active.id}-${index}`}>
                          {visibleColumns.map((column) => (
                            <td className={column.currency || column.key === "units" || column.key === "invoices" ? "numeric-cell" : ""} key={column.key}>
                              {active.id === "invoices" && column.key === "invoice" ? (
                                <button
                                  className="profit-invoice-link"
                                  type="button"
                                  onClick={() => {
                                    const invoice = report.invoices.find((item) =>
                                      item.storeId === String(row.storeId) && item.invoice === String(row.invoice),
                                    );
                                    if (invoice) setSelectedInvoice(invoice);
                                  }}
                                >
                                  #{String(row.invoice)}
                                </button>
                              ) : renderAmount(row[column.key] ?? "", column)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!filteredRows.length ? <div className="empty-panel">No profit records match these filters.</div> : null}
                </div>
                <footer className="profit-table-footer">
                  <span>
                    {filteredRows.length
                      ? `Showing ${(currentPage - 1) * pageSize + 1} to ${Math.min(currentPage * pageSize, filteredRows.length)} of ${filteredRows.length} entries`
                      : "Showing 0 entries"}
                  </span>
                  <div>
                    <button type="button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={currentPage <= 1}>Previous</button>
                    <span>{currentPage} / {pageCount}</span>
                    <button type="button" onClick={() => setPage((current) => Math.min(pageCount, current + 1))} disabled={currentPage >= pageCount}>Next</button>
                  </div>
                </footer>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </section>
    <dialog
      className="profit-invoice-dialog"
      ref={invoiceDialogRef}
      onClose={() => setSelectedInvoice(null)}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="profit-invoice-dialog-content">
        <header className="profit-invoice-dialog-header">
          <div>
            <p className="eyebrow">Invoice detail</p>
            <h2>Invoice #{selectedInvoice?.invoice ?? ""}</h2>
          </div>
          <button type="button" className="profit-invoice-close" onClick={() => setSelectedInvoice(null)} aria-label="Close invoice details">
            ×
          </button>
        </header>
        {invoiceLoading ? <div className="loading-panel">Loading invoice details...</div> : null}
        {invoiceError ? <div className="notice notice-error" role="alert">{invoiceError}</div> : null}
        {invoiceDetail ? <InvoiceDetailContents detail={invoiceDetail} /> : null}
      </div>
    </dialog>
    </>
  );
}

function formatInvoiceDate(value: string) {
  const date = new Date(`${value}T12:00:00.000Z`);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" })
    : value;
}

function formatOptionalMoney(value: number | null) {
  return value === null ? "Not recorded" : currency.format(value);
}

function InvoiceDetailContents({ detail }: { detail: InvoiceDetail }) {
  return (
    <div className="profit-invoice-content">
      <div className="profit-invoice-date"><strong>Date:</strong> {formatInvoiceDate(detail.date)}</div>
      <section className="profit-invoice-meta" aria-label="Invoice information">
        <div>
          <p><strong>Invoice No.:</strong> #{detail.invoice}</p>
          <p><strong>Status:</strong> {detail.status}</p>
          <p><strong>Payment Status:</strong> {detail.paymentStatus}</p>
        </div>
        <div>
          <p><strong>Customer name:</strong> {detail.customer}</p>
          <p><strong>Address:</strong> {detail.customerAddress}</p>
          <p><strong>Mobile:</strong> {detail.customerPhone}</p>
        </div>
        <div>
          <p><strong>Location:</strong> {detail.location}</p>
          <p><strong>Shipping:</strong> {formatOptionalMoney(detail.shipping)}</p>
          <p><strong>Payment method:</strong> {detail.paymentMethod}</p>
        </div>
      </section>

      <section className="profit-invoice-products">
        <h3>Products</h3>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>#</th><th>Product</th><th>Lot &amp; Expiry</th><th>Quantity</th>
                <th>Unit Price</th><th>Discount</th><th>Tax</th><th>Price inc. tax</th><th>Subtotal</th>
              </tr>
            </thead>
            <tbody>
              {detail.items.map((item, index) => (
                <tr key={`${item.sku}-${index}`}>
                  <td>{index + 1}</td>
                  <td>{item.name}{item.sku ? <small>{item.sku}</small> : null}</td>
                  <td>{item.lotExpiry}</td>
                  <td>{number.format(item.quantity)} {item.unit}</td>
                  <td>{currency.format(item.unitPrice)}</td>
                  <td>{currency.format(item.discount)}</td>
                  <td>{formatOptionalMoney(item.tax)}</td>
                  <td>{formatOptionalMoney(item.priceWithTax)}</td>
                  <td>{currency.format(item.subtotal)}</td>
                </tr>
              ))}
              {!detail.items.length ? <tr><td colSpan={9} className="profit-invoice-empty">No product lines are recorded for this invoice.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>

      <section className="profit-invoice-payment-section">
        <div className="profit-invoice-payments">
          <h3>Payment info</h3>
          <div className="table-scroll">
            <table>
              <thead><tr><th>#</th><th>Date</th><th>Reference No.</th><th>Amount</th><th>Payment mode</th><th>Payment note</th></tr></thead>
              <tbody>
                {detail.payments.map((payment, index) => (
                  <tr key={`${payment.date}-${payment.method}-${index}`}>
                    <td>{index + 1}</td>
                    <td>{formatInvoiceDate(payment.date)}</td>
                    <td>{payment.reference}</td>
                    <td>{currency.format(payment.amount)}</td>
                    <td>{payment.method}</td>
                    <td>{payment.note}</td>
                  </tr>
                ))}
                {!detail.payments.length ? <tr><td colSpan={6} className="profit-invoice-empty">No payment has been recorded.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </div>
        <div className="profit-invoice-totals">
          <div><strong>Subtotal:</strong><span>{currency.format(detail.subtotal)}</span></div>
          <div><strong>Discount:</strong><span>{currency.format(detail.discount)}</span></div>
          <div><strong>Order tax:</strong><span>{formatOptionalMoney(detail.tax)}</span></div>
          <div><strong>Shipping:</strong><span>{formatOptionalMoney(detail.shipping)}</span></div>
          <div><strong>Round off:</strong><span>{formatOptionalMoney(detail.roundOff)}</span></div>
          <div className="profit-invoice-total"><strong>Total payable:</strong><span>{currency.format(detail.total)}</span></div>
          <div><strong>Total paid:</strong><span>{currency.format(detail.paid)}</span></div>
          <div><strong>Balance due:</strong><span>{currency.format(detail.balanceDue)}</span></div>
          <div><strong>Change:</strong><span>{currency.format(detail.change)}</span></div>
        </div>
      </section>
      {detail.note !== "—" ? <p className="profit-invoice-note"><strong>Note:</strong> {detail.note}</p> : null}
    </div>
  );
}

function SummaryLine({ label, value }: { label: string; value: number }) {
  return (
    <div className="profit-summary-line">
      <strong>{label}</strong>
      <span>{currency.format(value)}</span>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type StoreReport = {
  id: string;
  name: string;
  type: string;
  metrics: {
    products: number;
    unitsOnHand: number;
    stockValue: number;
    lowStockCount: number;
    salesCount: number;
    salesTotal: number;
  };
  products: Array<{
    id: string;
    name: string;
    sku: string;
    category: string;
    stock: number;
    minimum: number;
    stockValue: number;
    unitsSold: number;
    stockStatus: "in" | "low" | "out";
  }>;
};

type ReportResponse = {
  error?: string;
  stores?: StoreReport[];
  availableStores?: Array<{ id: string; name: string; type: string }>;
  totals?: StoreReport["metrics"];
  user?: { fullName: string; role: string };
};

const currency = new Intl.NumberFormat("en-NG", {
  style: "currency",
  currency: "NGN",
  maximumFractionDigits: 0,
});
const number = new Intl.NumberFormat("en-NG");

function downloadCsv(stores: StoreReport[]) {
  const rows = [
    ["Store", "Product", "SKU", "Category", "Units sold", "Qty on hand", "Minimum", "Stock status"],
    ...stores.flatMap((store) =>
      store.products.map((product) => [
        store.name,
        product.name,
        product.sku,
        product.category,
        String(product.unitsSold),
        String(product.stock),
        String(product.minimum),
        product.stockStatus,
      ]),
    ),
  ];
  const csv = rows
    .map((row) =>
      row
        .map((value) => `"${value.replace(/"/g, '""')}"`)
        .join(","),
    )
    .join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = "northstar-store-reports.csv";
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function ReportDashboard({
  companyWide,
  canViewSales,
  canViewCredit,
  canViewInventory,
  canExport,
}: {
  companyWide: boolean;
  canViewSales: boolean;
  canViewCredit: boolean;
  canViewInventory: boolean;
  canExport: boolean;
}) {
  const [report, setReport] = useState<ReportResponse | null>(null);
  const [storeId, setStoreId] = useState("all");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (storeId !== "all") params.set("storeId", storeId);
      if (start) params.set("start", start);
      if (end) params.set("end", end);
      const query = params.toString();
      const response = await fetch(`/api/reports${query ? `?${query}` : ""}`, {
        cache: "no-store",
      });
      const result: ReportResponse = await response.json();
      if (!response.ok) {
        setError(result.error || "Reports could not be loaded.");
        setReport(null);
        return;
      }
      setReport(result);
    } catch {
      setError("Reports are unavailable. Check your connection and try again.");
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [end, start, storeId]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const totals = report?.totals ?? {
    products: 0,
    unitsOnHand: 0,
    stockValue: 0,
    lowStockCount: 0,
    salesCount: 0,
    salesTotal: 0,
  };
  const stores = report?.stores ?? [];
  const canViewSaleTotals = canViewSales || canViewCredit;
  const categories = useMemo(
    () => [...new Set(stores.flatMap((store) => store.products.map((product) => product.category)))].sort(),
    [stores],
  );
  const productRows = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return stores.flatMap((store) =>
      store.products
        .filter((product) =>
          (category === "all" || product.category === category) &&
          (!query || `${product.name} ${product.sku} ${product.category}`.toLocaleLowerCase().includes(query)),
        )
        .map((product) => ({ ...product, storeName: store.name })),
    );
  }, [category, search, stores]);
  const categoryValues = useMemo(() => {
    const sums = new Map<string, number>();
    for (const product of stores.flatMap((store) => store.products)) {
      sums.set(product.category, (sums.get(product.category) ?? 0) + product.stockValue);
    }
    return [...sums.entries()].sort((left, right) => right[1] - left[1]);
  }, [stores]);
  const maxCategoryValue = Math.max(1, ...categoryValues.map(([, value]) => value));

  return (
    <div className="reports-workspace">
      <header className="section-heading">
        <div>
          <p className="eyebrow">Inventory management</p>
          <h1>Reports</h1>
          <p className="muted-copy">
            {companyWide
              ? "Company-wide performance with a clear view of every retail location."
              : "Performance for the store assigned to your account."}
          </p>
        </div>
        <div className="heading-actions">
          {canExport ? (
            <button className="button button-quiet" onClick={() => downloadCsv(stores)} type="button" disabled={!stores.length}>
              Export CSV
            </button>
          ) : null}
          <button className="button button-primary" onClick={() => void loadReport()} type="button" disabled={loading}>
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </header>

      <section className="report-filters" aria-label="Report filters">
        {companyWide ? (
          <label>
            Location
            <select value={storeId} onChange={(event) => setStoreId(event.target.value)}>
              <option value="all">All locations</option>
              {(report?.availableStores ?? stores).map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select>
          </label>
        ) : (
          <div className="assigned-location">
            <span>Assigned location</span>
            <strong>{stores[0]?.name || "Your assigned store"}</strong>
          </div>
        )}
        <label>
          Start date
          <input type="date" value={start} onChange={(event) => setStart(event.target.value)} />
        </label>
        <label>
          End date
          <input type="date" value={end} onChange={(event) => setEnd(event.target.value)} />
        </label>
      </section>

      {error ? <div className="notice notice-error" role="alert">{error}</div> : null}
      {loading && !report ? <div className="loading-panel">Loading authorized store reports...</div> : null}
      {report ? (
        <>
          {!canViewInventory && !canViewSaleTotals ? (
            <div className="empty-panel">No report sections are enabled for this account.</div>
          ) : null}
          <section className="report-kpis" aria-label="Company report summary">
            {canViewSaleTotals ? (
              <article className="report-kpi">
                <span>Sales in period</span>
                <strong>{currency.format(totals.salesTotal)}</strong>
                <small>{number.format(totals.salesCount)} completed sales</small>
              </article>
            ) : null}
            {canViewInventory ? (
              <>
                <article className="report-kpi">
                  <span>Stock value</span>
                  <strong>{currency.format(totals.stockValue)}</strong>
                  <small>Across {number.format(totals.products)} products</small>
                </article>
                <article className="report-kpi">
                  <span>Units on hand</span>
                  <strong>{number.format(totals.unitsOnHand)}</strong>
                  <small>Current inventory</small>
                </article>
                <article className="report-kpi report-kpi-alert">
                  <span>Low stock</span>
                  <strong>{number.format(totals.lowStockCount)}</strong>
                  <small>Products at or below minimum</small>
                </article>
              </>
            ) : null}
          </section>

          {canViewInventory || canViewSaleTotals ? <section className="store-report-section">
            <div className="section-title-row">
              <div>
                <h2>Store performance</h2>
                <p className="muted-copy">Inventory totals are current; sales follow the selected date range.</p>
              </div>
              <span className="section-count">{stores.length} {stores.length === 1 ? "location" : "locations"}</span>
            </div>
            {stores.length ? (
              <div className="store-report-grid">
                {stores.map((store) => (
                  <article className="store-report-card" key={store.id}>
                    <div className="store-card-heading">
                      <span className="store-icon" aria-hidden="true">⌂</span>
                      <div><h3>{store.name}</h3><span>{store.type}</span></div>
                    </div>
                    <div className="store-card-stats">
                      {canViewSaleTotals ? <div><span>Sales</span><strong>{currency.format(store.metrics.salesTotal)}</strong></div> : null}
                      {canViewInventory ? (
                        <>
                          <div><span>Stock value</span><strong>{currency.format(store.metrics.stockValue)}</strong></div>
                          <div><span>Units on hand</span><strong>{number.format(store.metrics.unitsOnHand)}</strong></div>
                          <div><span>Low stock</span><strong>{number.format(store.metrics.lowStockCount)}</strong></div>
                        </>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="empty-panel">
                No stores are available to this account. Ask an Owner or Admin to assign a location.
              </div>
            )}
          </section> : null}

          {canViewInventory ? <section className="report-category-section">
            <div className="section-title-row">
              <div><h2>Stock value by category</h2><p className="muted-copy">Current on-hand inventory at unit cost.</p></div>
            </div>
            {categoryValues.length ? (
              <div className="category-value-list">
                {categoryValues.map(([label, value]) => (
                  <div className="category-value-row" key={label}>
                    <span>{label}</span>
                    <div className="category-value-track"><span style={{ width: `${Math.max(3, value / maxCategoryValue * 100)}%` }} /></div>
                    <strong>{currency.format(value)}</strong>
                  </div>
                ))}
              </div>
            ) : <div className="empty-panel">No inventory is available in this report yet.</div>}
          </section> : null}

          {canViewInventory ? <section className="report-table-section">
            <div className="section-title-row">
              <div>
                <h2>Product sales &amp; on-hand quantity</h2>
                <p className="muted-copy">Search products and compare units sold with current stock.</p>
              </div>
              <span className="section-count">{productRows.length} products</span>
            </div>
            <div className="product-report-tools">
              <label>
                Search products
                <input
                  type="search"
                  placeholder="Name, SKU, or category"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              <label>
                Category
                <select value={category} onChange={(event) => setCategory(event.target.value)}>
                  <option value="all">All categories</option>
                  {categories.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
              </label>
            </div>
            <div className="table-scroll">
              <table className="reports-table">
                <thead><tr><th>Product</th><th>SKU</th><th>Category</th><th>Store</th>{canViewSaleTotals ? <th>Units sold</th> : null}<th>Qty on hand</th><th>Stock status</th></tr></thead>
                <tbody>
                  {productRows.map((product, index) => (
                    <tr key={`${product.storeName}-${product.id}-${index}`}>
                      <td><strong>{product.name}</strong></td>
                      <td>{product.sku || "—"}</td>
                      <td>{product.category}</td>
                      <td>{product.storeName}</td>
                      {canViewSaleTotals ? <td className="numeric-cell">{number.format(product.unitsSold)}</td> : null}
                      <td className="numeric-cell">{number.format(product.stock)}</td>
                      <td><span className={`stock-pill stock-pill-${product.stockStatus}`}>
                        {product.stockStatus === "out" ? "Out of stock" : product.stockStatus === "low" ? "Low stock" : "In stock"}
                      </span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!productRows.length ? (
                <div className="empty-panel">No products match these filters.</div>
              ) : null}
            </div>
          </section> : null}

          {canViewInventory ? <section className="report-table-section">
            <div className="section-title-row">
              <div><h2>Low stock report</h2><p className="muted-copy">Products at or below their minimum level.</p></div>
            </div>
            <div className="table-scroll">
              <table className="reports-table">
                <thead><tr><th>Product</th><th>SKU</th><th>Category</th><th>Store</th><th>Current</th><th>Minimum</th></tr></thead>
                <tbody>
                  {productRows.filter((product) => product.stockStatus !== "in").map((product, index) => (
                    <tr key={`low-${product.storeName}-${product.id}-${index}`}>
                      <td><strong>{product.name}</strong></td>
                      <td>{product.sku || "—"}</td>
                      <td>{product.category}</td>
                      <td>{product.storeName}</td>
                      <td className="numeric-cell">{number.format(product.stock)}</td>
                      <td className="numeric-cell">{number.format(product.minimum)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!productRows.some((product) => product.stockStatus !== "in") ? (
                <div className="empty-panel">No low-stock products match these filters.</div>
              ) : null}
            </div>
          </section> : null}
        </>
      ) : null}
    </div>
  );
}

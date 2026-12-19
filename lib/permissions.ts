export type PermissionItem = {
  key: string;
  label: string;
  description: string;
  category: "access" | "visibility" | "create" | "action";
  locked?: boolean;
};

export type PermissionGroup = {
  key: string;
  label: string;
  items: PermissionItem[];
  notice?: string;
};

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    key: "dashboard",
    label: "Dashboard",
    items: [
      { key: "dashboard.access", label: "View Dashboard", description: "Access the dashboard page", category: "access" },
      { key: "dashboard.sales_total", label: "View Sales Total", description: "See today's sales revenue figure", category: "visibility" },
      { key: "dashboard.transaction_count", label: "View Transaction Count", description: "See transaction count summary", category: "visibility" },
      { key: "dashboard.low_stock", label: "View Low Stock Alerts", description: "See low stock count and watchlist", category: "visibility" },
      { key: "dashboard.recent_transactions", label: "View Recent Transactions", description: "See the recent transaction feed", category: "visibility" },
      { key: "dashboard.payment_breakdown", label: "View Payment Breakdown", description: "See cash, transfer, POS, and credit totals", category: "visibility" },
    ],
  },
  {
    key: "pos",
    label: "POS",
    items: [
      { key: "pos.access", label: "Access POS", description: "Open the Point of Sale page", category: "access" },
      { key: "pos.create_sales", label: "Create Sales", description: "Complete sales transactions", category: "create" },
      { key: "pos.override_price", label: "Override Price", description: "Change a line item's price", category: "action" },
      { key: "pos.apply_discount", label: "Apply Discount", description: "Apply line-level or sale discounts", category: "action" },
      { key: "pos.quick_create_customer", label: "Quick Create Customer", description: "Create customers from POS", category: "create" },
      { key: "pos.quick_create_product", label: "Quick Create Product", description: "Create products from POS", category: "create" },
      { key: "pos.credit_payment", label: "Allow Credit Payment", description: "Complete credit sales and record credit payments", category: "action" },
      { key: "pos.hold_sales", label: "Hold Sales", description: "Save a cart to complete later", category: "action" },
      { key: "pos.recall_sales", label: "Recall Held Sales", description: "Resume a saved sale", category: "action" },
      { key: "pos.cancel_sales", label: "Cancel Sales", description: "Clear an active cart", category: "action" },
      { key: "pos.change_quantity", label: "Change Quantity", description: "Change item quantities in the cart", category: "action" },
      { key: "pos.remove_items", label: "Remove Items", description: "Remove items from the cart", category: "action" },
      { key: "pos.select_customer", label: "Select Customer", description: "Attach a customer to a sale", category: "action" },
      { key: "pos.scan_barcode", label: "Scan Barcode", description: "Add products by scanning a barcode", category: "action" },
      { key: "pos.print_receipt", label: "Print Receipt", description: "Print receipts after a sale", category: "action" },
      { key: "pos.reprint_receipt", label: "Reprint Receipt", description: "Reprint a completed sale receipt", category: "action" },
      { key: "pos.view_sales_summary", label: "View POS Sales Summary", description: "See today's POS performance summary", category: "visibility" },
      { key: "pos.view_customer_balance", label: "View Customer Balance", description: "See customer balance during checkout", category: "visibility" },
      { key: "pos.use_split_payment", label: "Use Split Payment", description: "Accept a sale using multiple payment methods", category: "action" },
      { key: "pos.use_quick_amounts", label: "Use Quick Amounts", description: "Use quick tender amount buttons", category: "action" },
      { key: "pos.discount_below_cost", label: "Sell Below Cost", description: "Override the product cost-price warning", category: "action" },
    ],
  },
  {
    key: "sales",
    label: "Sales & Invoices",
    items: [
      { key: "sales.access", label: "Access Sales", description: "Open sales and invoices", category: "access" },
      { key: "sales.view_details", label: "View Sale Details", description: "Open invoice details", category: "visibility" },
      { key: "sales.edit", label: "Edit Sales", description: "Edit eligible invoices", category: "action" },
      { key: "sales.void", label: "Void Sales", description: "Void completed sales", category: "action" },
      { key: "sales.print", label: "Print Receipts", description: "Print or reprint invoices", category: "action" },
      { key: "sales.export", label: "Export Sales", description: "Export sales records", category: "action" },
    ],
  },
  {
    key: "products",
    label: "Products",
    items: [
      { key: "products.access", label: "Access Products", description: "Open the product catalog", category: "access" },
      { key: "products.view_details", label: "View Product Details", description: "View product information and history", category: "visibility" },
      { key: "products.create", label: "Create Products", description: "Add products to the catalog", category: "create" },
      { key: "products.edit", label: "Edit Products", description: "Change product details and pricing", category: "action" },
      { key: "products.delete", label: "Delete Products", description: "Remove products from the catalog", category: "action" },
      { key: "products.import", label: "Import Products", description: "Import a product list", category: "action" },
      { key: "products.export", label: "Export Products", description: "Download the product catalog", category: "action" },
    ],
  },
  {
    key: "stock",
    label: "Stock Movements",
    items: [
      { key: "stock.access", label: "Access Stock Movements", description: "View inventory movement history", category: "access" },
      { key: "stock.receive", label: "Receive Stock", description: "Record received inventory", category: "create" },
      { key: "stock.adjust", label: "Adjust Stock", description: "Record stock corrections", category: "action" },
      { key: "stock.view_details", label: "View Movement Details", description: "View movement records and notes", category: "visibility" },
      { key: "stock.export", label: "Export Movements", description: "Download stock movement records", category: "action" },
    ],
  },
  {
    key: "purchases",
    label: "Purchases & Suppliers",
    items: [
      { key: "purchases.access", label: "Access Purchases", description: "Open the purchasing workspace", category: "access" },
      { key: "purchases.create", label: "Create Purchases", description: "Record a new purchase", category: "create" },
      { key: "purchases.edit", label: "Edit Purchases", description: "Edit saved purchase records", category: "action" },
      { key: "purchases.delete", label: "Delete Purchases", description: "Delete purchase records", category: "action" },
      { key: "purchases.record_payment", label: "Record Purchase Payments", description: "Record supplier and material payments", category: "action" },
      { key: "purchases.manage_suppliers", label: "Manage Suppliers", description: "Create and edit suppliers", category: "action" },
      { key: "purchases.view_reports", label: "View Purchase Reports", description: "View purchase history and analysis", category: "visibility" },
      { key: "purchases.export", label: "Export Purchases", description: "Print or export purchase records", category: "action" },
    ],
  },
  {
    key: "customers",
    label: "Customers",
    items: [
      { key: "customers.access", label: "Access Customers", description: "Open the customer list", category: "access" },
      { key: "customers.view_details", label: "View Customer Details", description: "View customer profiles and history", category: "visibility" },
      { key: "customers.create", label: "Create Customers", description: "Add customers", category: "create" },
      { key: "customers.edit", label: "Edit Customers", description: "Change customer details and limits", category: "action" },
      { key: "customers.delete", label: "Delete Customers", description: "Remove customers", category: "action" },
      { key: "customers.view_balance", label: "View Customer Balances", description: "See outstanding and available credit", category: "visibility" },
    ],
  },
  {
    key: "customer_payments",
    label: "Customer Payments",
    items: [
      { key: "customer_payments.access", label: "Access Customer Payments", description: "Open payment collection and history", category: "access" },
      { key: "customer_payments.record", label: "Record Payments", description: "Record and print customer payments", category: "action" },
      { key: "customer_payments.view_history", label: "View Payment History", description: "Review recorded customer payments", category: "visibility" },
    ],
  },
  {
    key: "reports",
    label: "Reports",
    items: [
      { key: "reports.access", label: "Access Reports", description: "Open the reports page", category: "access" },
      { key: "reports.sales", label: "View Sales Reports", description: "View sales and cashier summaries", category: "visibility" },
      { key: "reports.inventory", label: "View Inventory Reports", description: "View stock and product reports", category: "visibility" },
      { key: "reports.credit", label: "View Credit Reports", description: "View credit sales and payments", category: "visibility" },
      { key: "reports.expenses", label: "Manage Expenses", description: "Record and edit store expenses", category: "action" },
      { key: "reports.export", label: "Export Reports", description: "Download or print reports", category: "action" },
    ],
  },
  {
    key: "users",
    label: "User Admin",
    notice: "User administration is reserved for Owner and Admin accounts.",
    items: [
      { key: "users.access", label: "Access User Admin", description: "Owner/Admin only", category: "access", locked: true },
      { key: "users.create", label: "Create Users", description: "Owner/Admin only", category: "create", locked: true },
      { key: "users.edit", label: "Edit User Access", description: "Owner/Admin only", category: "action", locked: true },
      { key: "users.delete", label: "Delete Users", description: "Owner/Admin only", category: "action", locked: true },
    ],
  },
  {
    key: "settings",
    label: "Settings",
    items: [
      { key: "settings.access", label: "Access Settings", description: "Open store settings", category: "access" },
      { key: "settings.store_profile", label: "Edit Store Profile", description: "Change store information and logo", category: "action" },
      { key: "settings.receipts", label: "Edit Receipt Settings", description: "Change receipt layout and options", category: "action" },
      { key: "settings.labels", label: "Edit Label Settings", description: "Change product label options", category: "action" },
      { key: "settings.appearance", label: "Change Appearance", description: "Change theme and dashboard colors", category: "action" },
      { key: "settings.backup", label: "Manage Backups", description: "Create or restore backups", category: "action" },
      { key: "settings.store_locations", label: "Manage Store Locations", description: "Owner/Admin only", category: "action", locked: true },
      { key: "settings.reset", label: "Reset Store Data", description: "Reset local store data", category: "action" },
    ],
  },
];

export const ALL_PERMISSION_KEYS = new Set(
  PERMISSION_GROUPS.flatMap((group) =>
    group.items.filter((item) => !item.locked).map((item) => item.key),
  ),
);

export const DEFAULT_STAFF_PERMISSIONS = [...ALL_PERMISSION_KEYS];

export const DEFAULT_CASHIER_PERMISSIONS = [
  "dashboard.access",
  "pos.access",
  "pos.create_sales",
];

export function normalizeCashierPermissions(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_CASHIER_PERMISSIONS];
  if (value.length === 1 && value[0] === "*") return [...ALL_PERMISSION_KEYS];
  return [...new Set(value.filter((key): key is string => typeof key === "string" && ALL_PERMISSION_KEYS.has(key)))];
}

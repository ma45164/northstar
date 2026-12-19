import Link from "next/link";
import { redirect } from "next/navigation";
import LogoutButton from "@/app/components/LogoutButton";
import ProfitLossReport from "@/app/components/ProfitLossReport";
import ReportDashboard from "@/app/components/ReportDashboard";
import { getAuthenticatedUser, hasCompanyWideReportAccess, hasPermission } from "@/lib/auth";
import { isMissingDatabaseSchema } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  if (!process.env.DATABASE_URL) {
    return (
      <main className="standalone-page">
        <div className="notice notice-error">
          Configure PostgreSQL in .env.local and run npm.cmd run db:setup before opening Reports.
        </div>
      </main>
    );
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    if (isMissingDatabaseSchema(error)) {
      return (
        <main className="standalone-page">
          <div className="notice notice-error">
            PostgreSQL tables are not initialized. Run npm.cmd run db:setup before opening Reports.
          </div>
        </main>
      );
    }
    throw error;
  }
  if (!user) redirect("/");
  if (!hasPermission(user, "reports.access")) redirect("/");

  return (
    <>
      <header className="workspace-bar">
        <a className="workspace-brand" href="/" aria-label="Northstar workspace">N</a>
        <span className="workspace-identity">
          <strong>{user.fullName}</strong>
          <span>{user.roleName}</span>
        </span>
        <nav className="workspace-links" aria-label="Workspace">
          <Link href="/">Point of sale</Link>
          <Link className="active" href="/reports">Reports</Link>
          {hasCompanyWideReportAccess(user.role) ? <Link href="/admin/users">User access</Link> : null}
        </nav>
        <LogoutButton />
      </header>
      <main className="content-stage">
        {hasCompanyWideReportAccess(user.role) ? <ProfitLossReport /> : null}
        <ReportDashboard
          canExport={hasPermission(user, "reports.export")}
          canViewCredit={hasPermission(user, "reports.credit")}
          canViewInventory={hasPermission(user, "reports.inventory")}
          canViewSales={hasPermission(user, "reports.sales")}
          companyWide={hasCompanyWideReportAccess(user.role)}
        />
      </main>
    </>
  );
}

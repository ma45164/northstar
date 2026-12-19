import Link from "next/link";
import { redirect } from "next/navigation";
import LogoutButton from "@/app/components/LogoutButton";
import UserAccessPanel from "@/app/components/UserAccessPanel";
import { getAuthenticatedUser, hasCompanyWideReportAccess } from "@/lib/auth";
import { isMissingDatabaseSchema } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function UserAccessPage() {
  if (!process.env.DATABASE_URL) {
    return (
      <main className="standalone-page">
        <div className="notice notice-error">
          Configure PostgreSQL in .env.local and run npm.cmd run db:setup before managing users.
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
            PostgreSQL tables are not initialized. Run npm.cmd run db:setup before managing users.
          </div>
        </main>
      );
    }
    throw error;
  }
  if (!user) redirect("/");
  if (!hasCompanyWideReportAccess(user.role)) redirect("/");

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
          <Link href="/reports">Reports</Link>
          <Link className="active" href="/admin/users">User access</Link>
        </nav>
        <LogoutButton />
      </header>
      <main className="content-stage">
        <UserAccessPanel canCreateAdmin={user.role === "owner"} currentUserId={user.id} />
      </main>
    </>
  );
}

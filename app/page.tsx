import ConnectedPosFrame from "@/app/components/ConnectedPosFrame";
import LoginForm from "@/app/components/LoginForm";
import OwnerSetupForm from "@/app/components/OwnerSetupForm";
import { getAuthenticatedUser } from "@/lib/auth";
import { isMissingDatabaseSchema } from "@/lib/db";
import { requiresFirstOwnerSetup } from "@/lib/owner-setup";

export default function HomePage() {
  if (!process.env.DATABASE_URL) {
    return <ConnectedPosFrame backendSyncEnabled={false} />;
  }

  return renderAuthenticatedPos();
}

async function renderAuthenticatedPos() {
  try {
    if (await requiresFirstOwnerSetup()) return <OwnerSetupForm />;
    const user = await getAuthenticatedUser();
    if (!user) return <LoginForm />;
    return <ConnectedPosFrame backendSyncEnabled />;
  } catch (error) {
    if (isMissingDatabaseSchema(error)) {
      return <LoginForm setupMessage="PostgreSQL tables are not initialized. Run npm.cmd run db:setup before signing in." />;
    }
    throw error;
  }
}

import type { ReactNode } from "react";
import { ModeBanner } from "../../components/mode-banner";
import { getSnapshot, requireOperator } from "../../lib/operations/server";
import { OperationsShell } from "./shell-client";

export const dynamic = "force-dynamic";

export default async function OperationsLayout({ children }: { children: ReactNode }) {
  // Admin gate. Each page also enforces it through getSnapshot(): a layout alone
  // is not a security boundary in the App Router.
  const operator = await requireOperator();
  const snapshot = await getSnapshot();
  return (
    <OperationsShell viewer={{ email: operator.email }}>
      <ModeBanner mode={snapshot.mode} generatedAt={snapshot.generatedAt} issueCount={snapshot.issues.length} />
      {children}
    </OperationsShell>
  );
}

import { redirect } from "next/navigation";
import AppShell from "../../components/AppShell";
import ExpensesClient from "../../components/expenses/ExpensesClient";
import { getDirectAccountGate } from "../../lib/products-auth";
import { featureGate } from "../../lib/feature-permissions-server";
import { verifySettlementApprovalAccess } from "../../lib/expense-settlement-approval-service";
import { expensesForAccount } from "../../lib/expenses-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function UnavailableState({ message, forbidden = false }) {
  return (
    <main className="standalone-state">
      <section className="state-card">
        <span className="status-dot warning" />
        <h1>{forbidden ? "Expenses is not available" : "The new Expenses page could not load"}</h1>
        <p>{message}</p>
        <div className="actions">
          {!forbidden ? <a className="primary-button" href="/next/expenses">Try again</a> : null}
          <a className={forbidden ? "primary-button" : "secondary-button"} href="/next/home">Return to Home</a>
        </div>
      </section>
    </main>
  );
}


export default async function ExpensesPage() {
  const gate = featureGate(await getDirectAccountGate(["Expenses"]), "expenses.view");

  if (gate.status === 401) redirect("/login?next=/next/expenses");
  if (gate.status === 403) {
    return <UnavailableState forbidden message="Your account does not have access to the Expenses module." />;
  }
  if (!gate.ok || !gate.account) {
    return <UnavailableState message={gate.error || "The current ERP authentication service is temporarily unavailable."} />;
  }

  let expensePayload;
  try {
    expensePayload = await expensesForAccount(gate.account);
  } catch (directError) {
    return <UnavailableState message={directError?.message || "Expense data is temporarily unavailable."} />;
  }

  // Modal-only support data (funds types, team members and approved orders)
  // is intentionally lazy-loaded by the client. Keeping it off the critical
  // render path makes the Expenses dashboard appear as soon as the user's own
  // transactions are ready.

  return (
    <AppShell
      account={gate.account}
      title="Expenses"
      eyebrow="Live cash-flow workspace"
      activePath="/next/expenses"
      bodyClass="expenses-page"
      pageStyles={["/next/css/expenses-redesign.css?v=nav-20261016", "/next/css/expenses-classic-inline.css?v=v447-all-expenses-gray-ticket"]}
    >
      <ExpensesClient
        account={gate.account}
        initialPayload={expensePayload || { success: true, items: [] }}
        settlementApprovalEnabled={await verifySettlementApprovalAccess(gate.account,"own")}
        bootstrapWarnings={[]}
      />
    </AppShell>
  );
}

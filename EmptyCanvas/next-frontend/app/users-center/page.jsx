import PageApprovalWorkflows from "../../components/users-center/PageApprovalWorkflows";
import { canManageSignatureSettings } from "../../lib/approval-settings-policy.mjs";
import { APPROVAL_SETTINGS_PAGE } from "../../lib/approval-page-access-policy.mjs";
import { verifyApprovalPageAccess } from "../../lib/approval-page-access-server";
import { redirect } from "next/navigation";
import AppShell from "../../components/AppShell";
import UsersCenterClient from "../../components/users-center/UsersCenterClient";
import UsersCenterStyleGate from "../../components/users-center/UsersCenterStyleGate";
import { getDirectAccountGate } from "../../lib/products-auth";
import { featureGate } from "../../lib/feature-permissions-server";
import { featureAllowed } from "../../lib/feature-permissions-registry";
import { usersCenterDirectory, usersCenterSignupRequests } from "../../lib/users-center-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const ACCESS_PAGES = ["Users Center", "User Access & Data", "User Access", "Team Members"];

const PAGE_STYLES = ["/next/css/user-access.css?v=page-preferences-v415", "/next/css/users-center-directory-v339.css?v=users-dock-v1-circles-centered-v2", "/next/css/events-add-dock-v1.css?v=3"];

async function canOpenWorkflowEditor(account) {
  return canManageSignatureSettings(account) && await verifyApprovalPageAccess(account, APPROVAL_SETTINGS_PAGE);
}

function WorkflowOnlyAccess({ account }) {
  return <AppShell account={account} title="Users Center" activePath="/next/users-center" bodyClass="user-access-page" pageStyles={PAGE_STYLES}>
    <UsersCenterStyleGate styles={PAGE_STYLES}><section className="ua-page-body ua-directory-v339"><PageApprovalWorkflows initiallyOpen/></section></UsersCenterStyleGate>
  </AppShell>;
}

function UnavailableState({ message, forbidden = false }) {
  return (
    <main className="standalone-state">
      <section className="state-card">
        <span className="status-dot warning" />
        <h1>{forbidden ? "Users Center is not available" : "The new Users Center could not load"}</h1>
        <p>{message}</p>
        <div className="actions">
          {!forbidden ? <a className="primary-button" href="/next/users-center">Try again</a> : null}
          <a className={forbidden ? "primary-button" : "secondary-button"} href="/next/home">Return to Home</a>
        </div>
      </section>
    </main>
  );
}


export default async function UsersCenterPage() {
  const gate = featureGate(await getDirectAccountGate(ACCESS_PAGES), "users.view");

  if (gate.status === 401) redirect("/login?next=/next/users-center");
  if (gate.status === 403) {
    // Existing approval managers retain that capability, not directory
    // access or member-editing rights, if they lack the Users Center grant.
    const session = await getDirectAccountGate([]);
    if (session.ok && await canOpenWorkflowEditor(session.account)) return <WorkflowOnlyAccess account={session.account}/>;
    return <UnavailableState forbidden message="Your account does not have access to team members, departments, and page permissions." />;
  }
  if (!gate.ok || !gate.account) {
    return <UnavailableState message={gate.error || "The current ERP authentication service is temporarily unavailable."} />;
  }

  const [directoryResult, signupResult, approvalResult] = await Promise.allSettled([
    usersCenterDirectory(),
    featureAllowed(gate.account, "users.signup_approve") || featureAllowed(gate.account, "users.signup_reject")
      ? usersCenterSignupRequests({ status: "pending" }) : Promise.resolve({ ok: true, requests: [] }),
    canOpenWorkflowEditor(gate.account),
  ]);

  const canManageApprovalWorkflows = approvalResult.status === "fulfilled" && approvalResult.value === true;
  if (directoryResult.status !== "fulfilled") {
    if (canManageApprovalWorkflows) return <WorkflowOnlyAccess account={gate.account}/>;
    return <UnavailableState message={directoryResult.reason?.message || "Users Center data is temporarily unavailable."} />;
  }

  const directory = directoryResult.value;
  const signup = signupResult.status === "fulfilled"
    ? signupResult.value
    : { ok: true, requests: [] };
  const warnings = signupResult.status === "rejected"
    ? ["Sign up requests could not be loaded. Refresh to retry."]
    : [];

  return (
    <AppShell
      account={gate.account}
      title="Users Center"
      eyebrow="Manage team access and member records"
      activePath="/next/users-center"
      bodyClass="user-access-page"
      pageStyles={PAGE_STYLES}
    >
      <UsersCenterStyleGate styles={PAGE_STYLES}>
      <UsersCenterClient
        account={gate.account}
        canManageApprovalWorkflows={canManageApprovalWorkflows}
        initialDirectory={directory}
        initialSignupRequests={signup}
        bootstrapWarnings={warnings}
      />
      </UsersCenterStyleGate>
    </AppShell>
  );
}

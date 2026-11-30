import { redirect } from "next/navigation";
import AppShell from "../../components/AppShell";
import ApprovalSettingsClient from "../../components/approvals/ApprovalSettingsClient";
import { getDirectAccountGate } from "../../lib/products-auth";
import { APPROVAL_SETTINGS_PAGE } from "../../lib/approval-page-access-policy.mjs";
import { verifyApprovalPageAccess } from "../../lib/approval-page-access-server";
import { canManageSignatureSettings } from "../../lib/approval-settings-policy.mjs";

export const dynamic="force-dynamic";
export default async function ApprovalSettingsPage() {
  const gate=await getDirectAccountGate([]);
  if (gate.status===401) redirect("/login?next=/next/approval-settings");
  if (!gate.ok || !canManageSignatureSettings(gate.account) || !await verifyApprovalPageAccess(gate.account,APPROVAL_SETTINGS_PAGE)) return <main className="standalone-state"><section className="state-card"><h1>Signature settings are restricted</h1><p>Ask your administrator to enable Signature &amp; Approval Settings in Page Access and Manage Signature Settings in Advanced Permissions.</p><a className="secondary-button" href="/next/account">Back to Profile</a></section></main>;
  return <AppShell account={gate.account} title="Approval Settings" activePath="/next/account" bodyClass="page-approval-settings" pageStyles={["/next/css/approval-workspace-v1.css?v=1"]}><ApprovalSettingsClient/></AppShell>;
}

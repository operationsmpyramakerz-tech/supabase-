import { redirect } from "next/navigation";
import AppShell from "../../components/AppShell";
import ApprovalCenterClient from "../../components/approvals/ApprovalCenterClient";
import { getDirectAccountGate } from "../../lib/products-auth";
import { featureAllowed } from "../../lib/feature-permissions-registry";
import { canManageSignatureSettings } from "../../lib/approval-settings-policy.mjs";
export const dynamic="force-dynamic";
export default async function ApprovalsPage() {
  const gate=await getDirectAccountGate([]);
  if(gate.status===401)redirect("/login?next=/next/approvals");
  if(!gate.ok||!gate.account||!featureAllowed(gate.account,"account.view"))return <main className="standalone-state"><section className="state-card"><h1>Approvals Center is unavailable</h1><p>Your account must have profile access.</p><a className="secondary-button" href="/next/home">Back to Home</a></section></main>;
  return <AppShell account={gate.account} title="Approvals Center" activePath="/next/account" bodyClass="page-approvals-center" pageStyles={["/next/css/approval-workspace-v1.css?v=1"]}><ApprovalCenterClient canManage={canManageSignatureSettings(gate.account)}/></AppShell>;
}

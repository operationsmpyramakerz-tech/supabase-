import { redirect } from "next/navigation";
import AppShell from "../../components/AppShell";
import ApprovalCenterClient from "../../components/approvals/ApprovalCenterClient";
import { getDirectAccountGate } from "../../lib/products-auth";
import { APPROVAL_CENTER_PAGE, canOpenApprovalsCenter } from "../../lib/approval-page-access-policy.mjs";
import { verifyApprovalPageAccess } from "../../lib/approval-page-access-server";
import { canManageSignatureSettings } from "../../lib/approval-settings-policy.mjs";
import { verifyApprovalNotificationAccess } from "../../lib/approval-notification-service";
export const dynamic="force-dynamic";
export default async function ApprovalsPage() {
  const gate=await getDirectAccountGate([]);
  if(gate.status===401)redirect("/login?next=/next/approvals");
  if(!gate.ok||!gate.account||!canOpenApprovalsCenter(gate.account)||!await verifyApprovalPageAccess(gate.account,APPROVAL_CENTER_PAGE))return <main className="standalone-state"><section className="state-card"><h1>Approvals Center is unavailable</h1><p>Ask your administrator to enable Approvals Center in Users Center → Page Access.</p><a className="secondary-button" href="/next/home">Back to Home</a></section></main>;
  return <AppShell account={gate.account} title="Approvals Center" activePath="/next/account" bodyClass="page-approvals-center" pageStyles={["/next/css/approval-workspace-v1.css?v=1"]}><ApprovalCenterClient canManage={canManageSignatureSettings(gate.account)} canOpenNotifications={await verifyApprovalNotificationAccess(gate.account)}/></AppShell>;
}

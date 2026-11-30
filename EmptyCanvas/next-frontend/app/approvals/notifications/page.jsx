import {redirect} from "next/navigation";
import AppShell from "../../../components/AppShell";
import ApprovalNotificationSettingsClient from "../../../components/approvals/ApprovalNotificationSettingsClient";
import {getDirectAccountGate} from "../../../lib/products-auth";
import {verifyApprovalNotificationAccess} from "../../../lib/approval-notification-service";
export const dynamic="force-dynamic";
export const revalidate=0;
export default async function ApprovalNotificationSettingsPage(){
 const gate=await getDirectAccountGate([]);
 if(gate.status===401)redirect("/login?next=/next/approvals/notifications");
 if(!gate.ok||!gate.account||!await verifyApprovalNotificationAccess(gate.account))return <main className="standalone-state"><section className="state-card"><h1>Approval Notifications unavailable</h1><p>Ask your administrator to enable the Approval Notifications page.</p><a className="secondary-button" href="/next/home">Back to Home</a></section></main>;
 return <AppShell account={gate.account} title="Approval Notifications" activePath="/next/account"><ApprovalNotificationSettingsClient/></AppShell>;
}

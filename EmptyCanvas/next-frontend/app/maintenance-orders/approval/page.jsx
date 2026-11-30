import {redirect} from "next/navigation";
import AppShell from "../../../components/AppShell";
import MaintenanceReportApprovalClient from "../../../components/approvals/MaintenanceReportApprovalClient";
import {getDirectAccountGate} from "../../../lib/products-auth";
import {validMaintenanceReportNumber,maintenanceReportApprovalAccess} from "../../../lib/maintenance-report-approval-policy.mjs";
import {verifyMaintenanceReportApprovalAccess} from "../../../lib/maintenance-report-approval-service";
export const dynamic="force-dynamic";
export default async function MaintenanceReportApprovalPage({searchParams}){
 const gate=await getDirectAccountGate(["Maintenance Orders"]);
 if(gate.status===401)redirect("/login?next=/next/maintenance-orders");
 if(!gate.ok||!gate.account||!maintenanceReportApprovalAccess(gate.account)||!await verifyMaintenanceReportApprovalAccess(gate.account)){
  return <main className="standalone-state"><section className="state-card"><h1>Access denied</h1><p>Maintenance Report Approvals is not enabled for your account.</p><a className="secondary-button" href="/next/maintenance-orders">Back to Maintenance Orders</a></section></main>;
 }
 const params=await searchParams;
 if(!validMaintenanceReportNumber(params?.number))return <main className="standalone-state"><section className="state-card"><h1>Choose a maintenance order</h1><a className="secondary-button" href="/next/maintenance-orders">Back to Maintenance Orders</a></section></main>;
 return <AppShell account={gate.account} title="Maintenance Report Approval" activePath="/next/maintenance-orders" bodyClass="page-maintenance-orders">
  <MaintenanceReportApprovalClient number={params.number}/>
 </AppShell>;
}

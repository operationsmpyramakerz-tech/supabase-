import {redirect} from "next/navigation";
import AppShell from "../../../../components/AppShell";
import PrApprovalClient from "../../../../components/approvals/PrApprovalClient";
import {getDirectAccountGate} from "../../../../lib/products-auth";
import {validPrNumber,prApprovalAccess} from "../../../../lib/pr-approval-policy.mjs";
import {verifyPrApprovalAccess} from "../../../../lib/pr-approval-service";
export const dynamic="force-dynamic";
export default async function PrApprovalPage({searchParams}){
 const gate=await getDirectAccountGate(["Requested Orders","Operations Orders"]);
 if(gate.status===401)redirect("/login?next=/next/operations-orders");
 if(!gate.ok||!gate.account||!prApprovalAccess(gate.account)||!await verifyPrApprovalAccess(gate.account)){
  return <main className="standalone-state"><section className="state-card"><h1>Access denied</h1><p>Purchase Requisition Approvals is not enabled for your account.</p><a className="secondary-button" href="/next/operations-orders">Back to Operations Orders</a></section></main>;
 }
 const params=await searchParams;
 if(!validPrNumber(params?.number))return <main className="standalone-state"><section className="state-card"><h1>Choose a requisition</h1><a className="secondary-button" href="/next/operations-orders">Back to Operations Orders</a></section></main>;
 return <AppShell account={gate.account} title="Purchase Requisition Approval" activePath="/next/operations-orders" bodyClass="operations-orders-page">
  <PrApprovalClient number={params.number}/>
 </AppShell>;
}

import {redirect} from "next/navigation";
import AppShell from "../../../components/AppShell";
import PreparingStageApprovalClient from "../../../components/approvals/PreparingStageApprovalClient";
import {getDirectAccountGate} from "../../../lib/products-auth";
import {validStageApprovalProject,validApprovalStage} from "../../../lib/preparing-stage-approval-policy.mjs";
import {verifyStageApprovalAccess} from "../../../lib/preparing-stage-approval-service";
export const dynamic="force-dynamic";
export default async function PreparingStageApprovalPage({searchParams}){
 const gate=await getDirectAccountGate(["Projects Preparing"]),params=await searchParams;
 if(gate.status===401)redirect("/login?next=/next/projects-preparing");
 if(!gate.ok||!gate.account||!validStageApprovalProject(params?.projectId)||!validApprovalStage(params?.stage)||!await verifyStageApprovalAccess(gate.account,params.stage)){
  return <main className="standalone-state"><section className="state-card"><h1>Stage approval unavailable</h1><p>Choose a closed stage that you are authorized to review.</p><a className="secondary-button" href="/next/projects-preparing">Back to Projects Preparing</a></section></main>;
 }
 return <AppShell account={gate.account} title="Project Stage Approval" activePath="/next/projects-preparing">
  <PreparingStageApprovalClient projectId={params.projectId} stageKey={params.stage}/>
 </AppShell>;
}

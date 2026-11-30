import "server-only";
import {eventApprovalSource} from "./event-confirmation-approval-policy.mjs";
import {settlementApprovalSource} from "./expense-settlement-approval-policy.mjs";
import {stageApprovalSource} from "./preparing-stage-approval-policy.mjs";
import {prApprovalSource} from "./pr-approval-policy.mjs";
import {maintenanceReportApprovalSource} from "./maintenance-report-approval-policy.mjs";
import {checkPrCenterSource} from "./pr-approval-service";
import { loadApprovalDetails, loadApprovalQueue } from "./approval-engine";
import { signatureMemberId } from "./signature-image-policy.mjs";
import { featureAllowed } from "./feature-permissions-registry";
import { getReviewerVisibility } from "./reviewer-visibility-service";
import { select } from "./supabase-rest";
import { authorizeOrderSource, centerError, orderSource, projectCenterDetail, projectCenterRow } from "./approval-center-policy.mjs";

function explicitView(account,key) {
  return featureAllowed(account,key,{legacyAllowed:false});
}
// Approval settings do not authorize business records. The assigned/owned
// engine queue is intersected with the current ERP source permissions.
// Orders Review, PR and maintenance reports have independent source adapters.
// Unknown modules remain invisible.
function createSourceChecker(account) {
  const actor=signatureMemberId(account);
  const canViewOwn=explicitView(account,"orders.my.view")&&explicitView(account,"orders.my.view_details");
  const canViewReview=explicitView(account,"orders.review.view")&&explicitView(account,"orders.review.view_details");
  let visibility;
  const cache=new Map();
  return async request=>{
    const pr=prApprovalSource(request);
    if(pr)return checkPrCenterSource(account,request,pr);
    const report=maintenanceReportApprovalSource(request);
    if(report)return (await import("./maintenance-report-approval-service")).checkMaintenanceReportCenterSource(account,request,report);
    const stage=stageApprovalSource(request);
    if(stage)return (await import("./preparing-stage-approval-service")).checkStageApprovalCenterSource(account,request,stage);
    const settlement=settlementApprovalSource(request);
    if(settlement)return (await import("./expense-settlement-approval-service")).checkSettlementApprovalCenterSource(account,request,settlement);
    const event=eventApprovalSource(request);
    if(event)return (await import("./event-confirmation-approval-service")).checkEventApprovalCenterSource(account,request,event);
    const source=orderSource(request);
    if(!source||(!canViewOwn&&!canViewReview))return null;
    if(actor!==request.ownerMemberId&&!canViewReview)return null;
    const key=source.number;
    if(!cache.has(key))cache.set(key,select(process.env.SUPABASE_ORDERS_TABLE||"orders",{
      select:"order_number,order_type,team_member_id,issue_description",order_number:`eq.${source.number}`,limit:"1000",
    },{profileName:"approvals.center.source"}));
    if(canViewReview&&!visibility)visibility=getReviewerVisibility(account,{fresh:true});
    const [rows,visible]=await Promise.all([cache.get(key),visibility||Promise.resolve({ids:[]})]);
    return authorizeOrderSource({request,actor,rows,canViewOwn,canViewReview,reviewerIds:visible?.ids});
  };
}

export async function getCenterQueue(account,filters) {
  const result=await loadApprovalQueue({account,...filters});
  if(result?.ok!==true||!Array.isArray(result.items))throw centerError("Approval queue is unavailable. Check the Approval Engine SQL installation.",503);
  const checkSource=createSourceChecker(account);
  // Limit concurrent order lookups; don't invent totals from a partial result.
  const items=[];
  for(let offset=0;offset<result.items.length;offset+=5) {
    const visible=await Promise.all(result.items.slice(offset,offset+5).map(async raw=>projectCenterRow(raw,await checkSource(raw))));
    items.push(...visible.filter(Boolean));
  }
  return {items,hasMore:result.hasMore===true&&typeof result.nextCursor==="string",nextCursor:result.hasMore===true?result.nextCursor:null};
}

export async function getCenterDetail(account,selector) {
  // Engine independently verifies the actor is the owner or an assignee.
  // Do not ask for document, signature bytes or current-approval verification.
  const result=await loadApprovalDetails({account,...selector,includeDocument:false,includeSignatures:false,checkCurrent:false});
  if(result?.ok!==true||!result.request)throw centerError("Approval request not found.",404);
  const detail=projectCenterDetail(result.request,await createSourceChecker(account)(result.request));
  if(!detail)throw centerError("Approval request not found.",404);
  return detail;
}

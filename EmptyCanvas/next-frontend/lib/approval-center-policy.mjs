import {eventApprovalSource} from "./event-confirmation-approval-policy.mjs";
import {settlementApprovalSource} from "./expense-settlement-approval-policy.mjs";
import {stageApprovalSource} from "./preparing-stage-approval-policy.mjs";
import {maintenanceReportApprovalSource} from "./maintenance-report-approval-policy.mjs";
import {prApprovalSource} from "./pr-approval-policy.mjs";
// Only trusted module adapters may make a workflow visible in the center.
// Unknown modules and ambiguous source IDs fail closed, even for an admin.
const ORDER_ACTIONS = Object.freeze({
  "orders.review.request_products": {type:"requestproducts", title:"Request Products", path:"request-products"},
  "orders.review.withdraw_products": {type:"withdrawproducts", title:"Withdraw Products", path:"withdraw-products"},
  "orders.review.request_maintenance": {type:"requestmaintenance", title:"Request Maintenance", path:"request-maintenance"},
});
export const CENTER_STATUSES = Object.freeze(["all","pending","approved","returned","rejected","superseded"]);
export const CENTER_SCOPES = Object.freeze(["all","assigned","owned"]);
const member = value => typeof value==="string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const requestIdOk = value => typeof value==="string" && /^[1-9]\d{0,18}$/.test(value) && BigInt(value)<=9223372036854775807n;
export const centerError = (message,status=400) => Object.assign(new Error(message),{centerPublicError:true,status});
export function parseCenterFilters(params) {
  if ([...params.keys()].some(key=>!["scope","status","before"].includes(key)) ||
    ["scope","status","before"].some(key=>params.getAll(key).length>1)) throw centerError("Invalid filters.");
  const scope=params.get("scope")??"all",status=params.get("status")??"all",beforeId=params.get("before");
  if(!CENTER_SCOPES.includes(scope)||!CENTER_STATUSES.includes(status)||(beforeId!==null&&!requestIdOk(beforeId)))throw centerError("Invalid filters.");
  return {scope,status,beforeId,limit:30};
}
export function parseCenterDetail(params) {
  if ([...params.keys()].some(key=>!["id","action","subject"].includes(key)) ||
    ["id","action","subject"].some(key=>params.getAll(key).length!==1))throw centerError("Invalid request.");
  const id=params.get("id"),actionKey=params.get("action"),subjectKey=params.get("subject");
  if(!requestIdOk(id)||!(orderSource({actionKey,subjectKey})||prApprovalSource({actionKey,subjectKey})||maintenanceReportApprovalSource({actionKey,subjectKey})||stageApprovalSource({actionKey,subjectKey})||settlementApprovalSource({actionKey,subjectKey})||eventApprovalSource({actionKey,subjectKey})))throw centerError("Approval request not found.",404);
  return {requestId:id,target:{actionKey,subjectKey}};
}
export function orderSource(row) {
  const action=Object.hasOwn(ORDER_ACTIONS,row?.actionKey)?ORDER_ACTIONS[row.actionKey]:null;
  // Pilot adapter contract: all components of one real order number and type.
  // Never resolve an arbitrary URL, table, or permission supplied by the client.
  const match=typeof row?.subjectKey==="string" && /^order:([1-9][0-9]{0,9})$/.exec(row.subjectKey);
  return action&&match?{...action,number:match[1]}:null;
}
const normalizeType = val => String(val??"").toLowerCase().replace(/[^a-z0-9]/g,"");
export function authorizeOrderSource({request,actor,rows,canViewOwn,canViewReview,reviewerIds}) {
  const source=orderSource(request);
  if(!source||!member(actor)||!member(request?.ownerMemberId)||!Array.isArray(rows)||!rows.length||rows.length>=1000)return null;
  const sameType=rows.filter(row=>normalizeType(row.order_type)===source.type);
  // Reject incomplete / cross-owner groups. Never infer identity from a name.
  if(!sameType.length||sameType.some(row=>String(row.order_number)!==source.number ||
    row.team_member_id!==request.ownerMemberId || /^created from proposal:/i.test(String(row.issue_description??"").trim())))return null;
  const own=actor===request.ownerMemberId && canViewOwn===true;
  const review=canViewReview===true && Array.isArray(reviewerIds)&&reviewerIds.includes(request.ownerMemberId);
  if(!own&&!review)return null;
  return {
    title:source.title,module:"Orders Review",recordLabel:"ORD-"+source.number,
    href:"/next/"+(own?"orders/":"orders-review/")+source.path+"?q=ORD-"+source.number,
  };
}
// Explicit projection: never serialize raw RPC objects, signature ink,
// digests, material/workflow snapshots, owner IDs, or event JSON.
export function projectCenterRow(row,source) {
  if(!source||!requestIdOk(row?.id)||!(orderSource(row)||prApprovalSource(row)||maintenanceReportApprovalSource(row)||stageApprovalSource(row)||settlementApprovalSource(row)||eventApprovalSource(row))||!CENTER_STATUSES.slice(1).includes(row.status))return null;
  if(!Number.isInteger(row.approvedCount)||!Number.isInteger(row.requiredCount)||row.approvedCount<0||row.requiredCount<1||row.requiredCount>30||row.approvedCount>row.requiredCount)return null;
  return {
    id:row.id,actionKey:row.actionKey,subjectKey:row.subjectKey,
    title:source.title,module:source.module,recordLabel:source.recordLabel,href:source.href,
    status:row.isCurrent===false?"superseded":(prApprovalSource(row)||maintenanceReportApprovalSource(row)||stageApprovalSource(row)||settlementApprovalSource(row)||eventApprovalSource(row))&&source.stale===true?"reapproval_required":row.status,
    cycle:row.cycle,mode:row.mode,createdAt:row.createdAt,closedAt:row.closedAt,
    approvedCount:row.approvedCount,requiredCount:row.requiredCount,
    awaitingMember:row.isCurrent!==false&&row.status==="pending"&&source.stale!==true&&source.actionable!==false&&row.awaitingMember===true,
  };
}
export function projectCenterDetail(raw,source) {
  const row=projectCenterRow(raw,source);
  if(!row)return null;
  return {...row,assignments:(Array.isArray(raw.assignments)?raw.assignments:[]).map(a=>({
    ordinal:a.ordinal,label:typeof a.label==="string"&&a.label.trim()?a.label:"Approver",stageStatus:a.stageStatus,
  })),decisions:(Array.isArray(raw.decisions)?raw.decisions:[]).map(d=>({
    id:d.id,actorName:d.actorName,decision:d.decision,reason:d.reason,decidedAt:d.decidedAt,
  }))};
}

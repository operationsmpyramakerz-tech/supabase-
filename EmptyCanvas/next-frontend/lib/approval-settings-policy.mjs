import { APPROVAL_SETTINGS_PAGE, hasExplicitApprovalPageAccess } from "./approval-page-access-policy.mjs";

// Shared permission check for the new page and API. Always fail closed.
// No implicit grant from a role, "admin", or a legacy account.
export const SIGNATURE_SETTINGS_PERMISSION = "account.signature_settings_manage";
export const APPROVAL_MODES = Object.freeze([
  { key:"single", label:"Single", description:"One of the eligible approvers must sign." },
  { key:"sequential", label:"Sequential", description:"Every approver signs in the order below." },
  { key:"parallel", label:"Parallel", description:"Every approver signs, in any order." },
]);
export function canManageSignatureSettings(account) {
  const state=account?.featureAccess;
  const grant=state?.grants?.[SIGNATURE_SETTINGS_PERMISSION];
  return hasExplicitApprovalPageAccess(account, APPROVAL_SETTINGS_PAGE) && state?.mode==="enforced" && grant?.allowed===true && grant.scope==="all" && state.grants?.["account.view"]?.allowed!==false;
}
const settingsError=(message,status=400)=>Object.assign(new Error(message),{status,publicApprovalSettingsError:true});
const validMemberId = id => typeof id==="string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
export function approvalSettingsDirectory(directory) {
  const members=new Map();
  for (const department of directory?.departments || []) for (const row of department.members || []) {
    if (!validMemberId(row.id) || row.isActive===false || !String(row.name || "").trim()) continue;
    const name=String(row.name).trim().slice(0,120), dept=String(row.department || department.name || "").trim().slice(0,120);
    members.set(row.id,{ id:row.id,name,department:dept });
  }
  return [...members.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
}
export function validateApprovalSettingsDraft(body, members) {
  if (!body || typeof body!=="object" || Array.isArray(body) || Object.keys(body).some(key=>!["actionKey","expectedRevision","requireSignature","mode","memberIds"].includes(key))) throw settingsError("Invalid approval settings.");
  if (typeof body.actionKey!=="string" || !/^[a-z][a-z0-9_.-]{2,95}$/.test(body.actionKey)) throw settingsError("Choose a valid action.");
  if (body.expectedRevision!==null && (typeof body.expectedRevision!=="string" || !/^[1-9]\d{0,18}$/.test(body.expectedRevision) || BigInt(body.expectedRevision)>9223372036854775807n)) throw settingsError("Reload the rule before saving.");
  if (typeof body.requireSignature!=="boolean" || !APPROVAL_MODES.some(mode=>mode.key===body.mode)) throw settingsError("Choose a valid workflow.");
  if (!Array.isArray(body.memberIds) || body.memberIds.length>30 || (body.requireSignature && !body.memberIds.length) ||
      body.memberIds.some(id=>!validMemberId(id)) || new Set(body.memberIds).size!==body.memberIds.length) throw settingsError("Select between 1 and 30 unique approvers for an enabled rule.");
  const directory=new Map(members.map(member=>[member.id,member]));
  const approvers=body.memberIds.map(id=>{
    const member=directory.get(id);
    if (!member) throw settingsError("An approver is no longer available. Refresh the list and try again.",409);
    return {memberId:id,label:member.name};
  });
  return { actionKey:body.actionKey, expectedRevision:body.expectedRevision, requireSignature:body.requireSignature, mode:body.mode, approvers };
}
export async function readApprovalSettingsRequest(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")||"")) throw settingsError("JSON request required.",415);
  const site=request.headers.get("sec-fetch-site");
  if (site && site!=="same-origin" && site!=="none") throw settingsError("Cross-origin request denied.",403);
  const origin=request.headers.get("origin");
  if (origin) {
    let url;
    try { url=new URL(origin); } catch { throw settingsError("Invalid origin.",403); }
    const hosts=[new URL(request.url).host,request.headers.get("host"),request.headers.get("x-forwarded-host")].filter(Boolean);
    if (!["http:","https:"].includes(url.protocol) || !hosts.includes(url.host)) throw settingsError("Cross-origin request denied.",403);
  }
  const max=16384;
  if (Number(request.headers.get("content-length"))>max || !request.body) throw settingsError("Invalid request size.",413);
  const reader=request.body.getReader(), chunks=[];
  let size=0;
  try {
    while (true) {
      const {value,done}=await reader.read(); if(done)break;
      size+=value.byteLength;
      if(size>max) { await reader.cancel().catch(()=>{}); throw settingsError("Request too large.",413); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw settingsError("Invalid JSON."); }
}

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SIGNATURE_SETTINGS_PERMISSION as key, canManageSignatureSettings, approvalSettingsDirectory, validateApprovalSettingsDraft, readApprovalSettingsRequest } from "../lib/approval-settings-policy.mjs";
import { FEATURE_DEFINITIONS, ACTIVE_PILOT_FEATURE_KEYS, LEGACY_DEFAULT_FEATURE_KEYS, OPTIONAL_FEATURE_FALLBACKS } from "../lib/feature-permissions-registry.js";
import { featureModuleForPage } from "../lib/users-center-page-feature-map.mjs";
import { legacyFeaturePreview } from "../lib/users-center-legacy-permission-preview.mjs";

const pageAccess={pages:[{pageId:"2",pageKey:"approval-settings",routePath:"/next/approval-settings",accessLevel:"edit",isEnabled:true}]};
const manager = {pageAccess,featureAccess:{mode:"enforced",grants:{[key]:{allowed:true,scope:"all"}}}};
const draft={actionKey:"orders.review.request_products",expectedRevision:null,requireSignature:true,mode:"sequential",memberIds:["first","second"]};
const members=[{id:"first",name:"First",department:"Operations"},{id:"second",name:"Second",department:"R&D"}];

test("manager privilege is explicit, all-scope and never inherited",()=>{
  assert.equal(canManageSignatureSettings({role:"admin"}),false);
  assert.equal(canManageSignatureSettings({pageAccess,featureAccess:{mode:"legacy",grants:manager.featureAccess.grants}}),false);
  assert.equal(canManageSignatureSettings({pageAccess,featureAccess:{mode:"enforced",grants:{}}}),false);
  assert.equal(canManageSignatureSettings({pageAccess,featureAccess:{mode:"enforced",grants:{[key]:{allowed:true,scope:"own"}}}}),false);
  assert.equal(canManageSignatureSettings({pageAccess,featureAccess:{mode:"enforced",grants:{...manager.featureAccess.grants,"account.view":{allowed:false}}}}),false);
  assert.equal(canManageSignatureSettings(manager),true);
  assert.equal(canManageSignatureSettings({...manager,pageAccess:undefined}),false);
  assert.equal(FEATURE_DEFINITIONS.find(entry=>entry.key===key).module,"account");
  assert.ok(ACTIVE_PILOT_FEATURE_KEYS.includes(key));
  assert.ok(!LEGACY_DEFAULT_FEATURE_KEYS.includes(key));
  assert.ok(!(key in OPTIONAL_FEATURE_FALLBACKS));
  assert.equal(featureModuleForPage({pageName:"User Profile"}),"account");
  assert.equal(legacyFeaturePreview({isEnabled:true,accessLevel:"admin"},key),false);
  assert.equal(legacyFeaturePreview({isEnabled:true,accessLevel:"edit"},key),false);
});
test("only minimal active directory fields leave the server",()=>{
  const actual=approvalSettingsDirectory({departments:[{name:"Operations",members:[
    {id:"first",name:" First ",isActive:true,phone:"private",email:"private"},
    {id:"archived",name:"Disabled",isActive:false},
    {id:"bad id",name:"Invalid"},
    {id:"second",name:"Second",department:"R&D"},
  ]}]});
  assert.deepEqual(actual,members);
});
test("workflow validation cannot accept client labels, impersonation, duplicates or stale reviewers",()=>{
  const result=validateApprovalSettingsDraft(draft,members);
  assert.deepEqual(result.approvers,[{memberId:"first",label:"First"},{memberId:"second",label:"Second"}]);
  assert.throws(()=>validateApprovalSettingsDraft({...draft,memberIds:["first","first"]},members));
  assert.throws(()=>validateApprovalSettingsDraft({...draft,memberIds:[]},members));
  assert.throws(()=>validateApprovalSettingsDraft({...draft,memberIds:["missing"]},members),err=>err.status===409);
  assert.throws(()=>validateApprovalSettingsDraft({...draft,actorMemberId:"manager"},members));
  assert.throws(()=>validateApprovalSettingsDraft({...draft,expectedRevision:1},members));
  assert.throws(()=>validateApprovalSettingsDraft({...draft,expectedRevision:"9223372036854775808"},members));
  assert.equal(validateApprovalSettingsDraft({...draft,requireSignature:false,memberIds:[]},members).requireSignature,false);
});
test("request body is limited and same origin",async()=>{
  const create=(body,headers={})=>new Request("https://erp.example/next/api/approval-settings",{method:"POST",body:JSON.stringify(body),headers:{"content-type":"application/json",origin:"https://erp.example","sec-fetch-site":"same-origin",...headers}});
  assert.deepEqual(await readApprovalSettingsRequest(create(draft)),draft);
  await assert.rejects(readApprovalSettingsRequest(create(draft,{"sec-fetch-site":"cross-site"})),err=>err.status===403);
  await assert.rejects(readApprovalSettingsRequest(create(draft,{origin:"https://hostile.example"})),err=>err.status===403);
  await assert.rejects(readApprovalSettingsRequest(create(draft,{"content-type":"text/plain"})),err=>err.status===415);
  await assert.rejects(readApprovalSettingsRequest(create({data:"x".repeat(17000)})),err=>err.status===413);
});
test("Users Center and both settings endpoints enforce manager authorization; no activation is wired",()=>{
  const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
  const route=read("../app/api/approval-settings/route.js");
  const page=read("../app/users-center/page.jsx");
  const server=read("../lib/approval-settings.js");
  assert.match(route,/getDirectAccountGate\(\[\]\)/);
  assert.match(route,/canManageSignatureSettings\(gate.account\)/);
  assert.match(page,/canManageSignatureSettings\(account\).*verifyApprovalPageAccess\(account, APPROVAL_SETTINGS_PAGE\)/);
  assert.doesNotMatch(read("../components/account/AccountClient.jsx"),/href="\/next\/approval-settings"/);
  assert.match(server,/p_actor_member_id:actor/);
  assert.doesNotMatch(server,/erp_approval_decide_v1|erp_approval_start_v1/);
});

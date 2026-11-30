import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stageApprovalAccess,stageApprovalError,STAGE_APPROVAL_ACTION,validStageApprovalProject,validApprovalStage,stageApprovalSource,stageApprovalDocument,parseStageApprovalRead,parseStageApprovalWrite,STAGE_LABELS} from "../lib/preparing-stage-approval-policy.mjs";
import {parseCenterDetail,projectCenterRow} from "../lib/approval-center-policy.mjs";
const projectId="11111111-1111-4111-8111-111111111111",stage="testing",revision="a".repeat(64);
const page=(pageKey,routePath,accessLevel="edit")=>({pageKey,routePath,pageId:"42",isEnabled:true,accessLevel});
const account=(keys,rows=[page("projects-preparing","/next/projects-preparing"),page("preparing-stage-approvals","/next/projects-preparing/approval")])=>({pageAccess:{pages:rows},featureAccess:{mode:"enforced",grants:Object.fromEntries(keys.map(key=>[key,{allowed:true,scope:"all"}]))}});
const keys=["preparing.view","preparing.stage_update","preparing.warehouse_receive"];
const href=new URLSearchParams({projectId,stage});
const record={reportKind:"saved-project-stage-closure-v1",projectId,projectName:"Sample project",stage,closedById:"abc",closedByName:"Sample user",closedAt:"2026-11-21T10:00Z",documents:[{path:projectId+"/testing/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.pdf",name:"Closure.pdf",mime:"application/pdf",size:2048}]};
test("pilot cannot widen either existing page or stage rights",()=>{
 assert.equal(stageApprovalAccess(account(keys),stage,true),true);
 assert.equal(stageApprovalAccess(account(keys,[]),stage),false);
 assert.equal(stageApprovalAccess(account(keys,[page("preparing-stage-approvals","/next/projects-preparing/approval")]),stage),false);
 assert.equal(stageApprovalAccess(account(keys,[page("projects-preparing","/next/projects-preparing"),page("preparing-stage-approvals","/next/projects-preparing/approval","view")]),stage,true),false);
 assert.equal(stageApprovalAccess(account(["preparing.view"]),stage),false);
 assert.equal(stageApprovalAccess(account([...keys,"preparing.stages.__granular","preparing.stage.warehouse"]),stage),false);
 assert.equal(stageApprovalAccess(account([...keys,"preparing.stages.__granular","preparing.stage.warehouse"]),"warehouse"),true);
 const own=account(keys);own.featureAccess.grants["preparing.stage_update"].scope="own";
 assert.equal(stageApprovalAccess(own,stage),false);
 assert.equal(stageApprovalAccess({...account(keys),featureAccess:{mode:"legacy"}},stage),false);
});
test("strict request parser and trusted-document projection",()=>{
 assert.equal(parseStageApprovalRead(href).projectId,projectId);
 const read=extra=>parseStageApprovalRead(new URLSearchParams({projectId,stage,...extra}));
 assert.equal(read({download:"evidence",revision,index:"0"}).index,0);
 for(const extra of [{download:"evidence",revision,index:"-1"},{download:"evidence",revision,index:"250"},{download:"evidence",revision,index:"1.0"},{download:"certificate",revision,index:"0"},{download:"preview"},{path:"private"},{stage:"__proto__"},{projectId:"../x"}])assert.throws(()=>read(extra));
 const write={projectId,stage,operation:"submit",id:null,revision,confirmed:true};
 assert.equal(parseStageApprovalWrite(write).operation,"submit");
 for(const bad of [{...write,confirmed:false},{...write,revision:"bad"},{...write,id:"0"},{...write,actor:"someone"},{...write,projectId:"bad"},{...write,operation:"decide",id:"1",decision:"approve"},{...write,operation:"decide",id:"1",decision:"return",reason:" "}])assert.throws(()=>parseStageApprovalWrite(bad));
 assert.equal(parseStageApprovalWrite({...write,operation:"decide",id:"1",decision:"approve",signature:"2"}).signature,"2");
 const projected=stageApprovalDocument(record,projectId,stage);
 assert.equal(projected.documents.length,1);assert.equal(projected.documents[0].path,undefined);assert.equal(projected.closedById,undefined);
 assert.equal(stageApprovalDocument({...record,documents:[{...record.documents[0],path:"x/secret.pdf"}]},projectId,stage),null);
 assert.equal(stageApprovalDocument({...record,documents:[{...record.documents[0],mime:"text/html"}]},projectId,stage),null);
 assert.equal(stageApprovalDocument({...record,documents:[record.documents[0],record.documents[0]]},projectId,stage),null);
});
test("Center supports exactly the six stage sources without exposing snapshots or widening access",()=>{
 for(const key of Object.keys(STAGE_LABELS)){
  const row={id:"42",actionKey:"preparing.stage_close",subjectKey:"stage-closure:"+projectId+":"+key,status:"pending",approvedCount:0,requiredCount:1,awaitingMember:true};
  const source=stageApprovalSource(row);assert.ok(source);assert.equal(source.stage,key);assert.match(source.href,/projects-preparing\/approval/);
  assert.equal(parseCenterDetail(new URLSearchParams({id:row.id,action:row.actionKey,subject:row.subjectKey})).target.subjectKey,row.subjectKey);
  assert.equal(projectCenterRow(row,{...source,stale:true}).status,"reapproval_required");
  assert.equal(projectCenterRow(row,null),null);
 }
 assert.equal(stageApprovalSource({actionKey:"preparing.stage_close",subjectKey:"maintenance-report:1"}),null);
 assert.equal(stageApprovalSource({actionKey:"orders.maintenance.close",subjectKey:"stage-closure:"+projectId+":"+stage}),null);
});
test("only the existing closed panel gets a pilot link, old route not changed",()=>{
 const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
 assert.match(read("components/preparing/ProjectStageClosure.jsx"),/record && approvalEnabled/);
 const client=read("components/preparing/PreparingClient.jsx");
 for(const key of Object.keys(STAGE_LABELS))assert.ok(client.includes("approvalEnabled={approvalStages."+key+"===true}"));
 assert.match(read("lib/preparing-stage-approval-service.js"),/assertPrivateStorageBucket\("preparing-stage-documents"\)/);
 assert.match(read("lib/preparing-stage-approval-service.js"),/count!==file.size/);
 assert.match(read("components/approvals/PreparingStageApprovalClient.jsx"),/allReviewed=reviewed&&data\?\.document.documents.every/);
});

test("service uses authenticated identity and reviewed revision; never accepts user-supplied paths or ink",async()=>{
 const calls=[],urls=[],buf=Buffer.alloc(record.documents[0].size,3);
 let data={ok:true,document:record,currentRevision:revision,canSubmit:true,canAct:false,ruleEnabled:true,request:null};
 let bytes=buf;
 const deps={stageApprovalAccess,stageApprovalError,STAGE_LABELS,STAGE_APPROVAL_ACTION,stageApprovalDocument,validStageApprovalProject,validApprovalStage,
  REVIEW_SIGN_ERRORS:{},signatureMemberId:a=>a.id,
  rpc:async(name,params)=>{calls.push({name,params});return name.endsWith("_access_v1")?true:data;},
  assertPrivateStorageBucket:async bucket=>assert.equal(bucket,"preparing-stage-documents"),
  createSignedDownloadUrl:async(path,opts)=>{assert.equal(path,record.documents[0].path);assert.equal(opts.bucketName,"preparing-stage-documents");urls.push(path);return {signedUrl:"https://example.invalid/private"};},
  fetch:async(url,opts)=>{assert.equal(url,"https://example.invalid/private");assert.equal(opts.redirect,"error");assert.equal(opts.cache,"no-store");return new Response(bytes);},
  validateOrderApprovalPdfCertificate:()=>null,directPageAccessLevel:()=> "edit"};
 const src=readFileSync(new URL("../lib/preparing-stage-approval-service.js",import.meta.url),"utf8").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
 const service=new Function(...Object.keys(deps),src+";return {getStageApproval,changeStageApproval,stageApprovalDownload,verifyStageApprovalAccess,stageApprovalStages};")(...Object.values(deps));
 const active={...account(keys),id:"owner",name:"Sample user"},legacy={...active,featureAccess:{mode:"legacy"}};
 assert.ok(Object.values(await service.stageApprovalStages(legacy)).every(v=>v===false));assert.equal(calls.length,0);
 const visible=await service.getStageApproval(active,projectId,stage);
 assert.equal(visible.document.documents[0].path,undefined);assert.equal(visible.canSubmit,true);
 const input={projectId,stage,revision,operation:"submit",id:null,confirmed:true};
 await service.changeStageApproval(active,input);
 const last=calls.at(-1).params;assert.equal(last.p_actor,"owner");assert.equal(last.p_revision,revision);assert.equal(last.p_stage,stage);assert.equal(Object.hasOwn(last,"p_document"),false);
 const q={projectId,stage,download:"evidence",revision,index:0};
 const result=await service.stageApprovalDownload(active,q);assert.equal(result.bytes.length,buf.length);assert.equal(result.filename,"Stage-Evidence-1.pdf");
 const n=urls.length;await assert.rejects(service.stageApprovalDownload(active,{...q,revision:"b".repeat(64)}),{status:409});assert.equal(urls.length,n);
 await assert.rejects(service.stageApprovalDownload(legacy,q),{status:403});
 await assert.rejects(service.stageApprovalDownload(active,{...q,index:1}),{status:404});
 bytes=Buffer.alloc(buf.length+1);await assert.rejects(service.stageApprovalDownload(active,q),{status:409});
 bytes=Buffer.alloc(buf.length-1);await assert.rejects(service.stageApprovalDownload(active,q),{status:409});
});

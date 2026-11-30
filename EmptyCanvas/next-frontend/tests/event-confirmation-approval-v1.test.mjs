import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as policy from "../lib/event-confirmation-approval-policy.mjs";
import {parseCenterDetail,projectCenterRow} from "../lib/approval-center-policy.mjs";
const {eventApprovalAccess,eventApprovalDocument,eventApprovalSource,parseEventApprovalRead,parseEventApprovalWrite,EVENT_APPROVAL_FIELDS}=policy;
const eventId="11111111-1111-4111-8111-111111111111",revision="a".repeat(64);
const fields={...Object.fromEntries(EVENT_APPROVAL_FIELDS.map(([k])=>[k,null])),event_code:"EVT-1",event_name:"Robotics",event_type:"tech_day",event_start_date:"2026-12-15T09:00Z",created_at:"2026-11-22T10:00Z",event_end_date:"2026-12-15T12:00Z",contact_email:"private@example.test",working_cost:"120.123456",transport_cost:"50.25",total_cost:"170.373456",operations_notes:"Power 80%",location_url:"https://example.test/reference"};
const row={name:"Laser",quantity:"2",operatingCost:"1.5",rentalCost:"0",unitCost:"1.5",totalCost:"3",linkUrl:"https://example.test/catalog",photoUrl:"https://example.test/photo.png"};
const raw={reportKind:"saved-event-plan-v1",eventId,sourceOwner:"owner",fields,projects:[{title:"Robot",quantity:"1",workingCost:"120.123456",notes:"الطاقة 80%"}],marketingMaterials:[row],venueRequirements:[]};
const page=(pageKey,routePath,accessLevel="edit")=>({pageKey,routePath,pageId:"42",isEnabled:true,accessLevel});
const pilot=page("event-confirmation-approvals","/next/events-calendar/approval"),base=["events.requests.view","events.requests.pdf"],owner=[...base,"events.requests.edit"],review=[...base,"events.requests.workflow"];
const account=(keys,rows=[page("event-requests","/next/events-requests"),pilot])=>({id:"owner",name:"Sample",pageAccess:{pages:rows},featureAccess:{mode:"enforced",grants:Object.fromEntries(keys.map(k=>[k,{allowed:true,scope:"all"}]))}});
test("event pilot requires explicit source and pilot access, not broad or scoped features",()=>{
 assert.equal(eventApprovalAccess(account(owner),"submit"),true);
 assert.equal(eventApprovalAccess(account(review),"decide"),true);
 assert.equal(eventApprovalAccess(account(owner),"decide"),false);
 assert.equal(eventApprovalAccess(account(review),"submit"),false);
 for(const rows of [[],[pilot],[page("events","/next/events"),pilot],[page("events-calendar","/next/events-calendar"),pilot],[page("event-requests","/next/events-requests"),{...pilot,isEnabled:false}]])assert.equal(eventApprovalAccess(account(owner,rows)),false);
 for(const scope of ["own","team"]){const a=account(owner);a.featureAccess.grants[base[0]].scope=scope;assert.equal(eventApprovalAccess(a),false);}
 assert.equal(eventApprovalAccess(account(owner,[page("event-requests","/next/events-requests","view"),pilot]),"submit"),false);
 assert.equal(eventApprovalAccess(account(base,[page("event-requests","/next/events-requests","view"),{...pilot,accessLevel:"view"}]),"read"),true);
});
test("strict parser and exact stored plan; malformed or unknown material rejected",()=>{
 const read=extra=>parseEventApprovalRead(new URLSearchParams({eventId,...extra}));
 assert.equal(read({download:"preview",revision}).eventId,eventId);
 for(const bad of [{download:"preview"},{download:"certificate",revision:"wrong"},{revision},{url:"https://example.test"},{eventId:"../other"}])assert.throws(()=>read(bad));
 assert.throws(()=>parseEventApprovalRead(new URLSearchParams("eventId="+eventId+"&eventId="+eventId)));
 const input={eventId,operation:"submit",id:null,revision,confirmed:true};
 assert.equal(parseEventApprovalWrite(input).operation,"submit");
 for(const bad of [{...input,actor:"other"},{...input,status:"confirmed"},{...input,document:raw},{...input,confirmed:false},{...input,operation:"decide",id:"1",decision:"approve"},{...input,operation:"decide",id:"1",decision:"return",reason:" "}])assert.throws(()=>parseEventApprovalWrite(bad));
 const doc=eventApprovalDocument(raw,eventId);assert.equal(doc.fields.total_cost,"170.373456");assert.equal(doc.marketingMaterials[0].linkUrl,row.linkUrl);assert.equal(doc.sourceOwner,undefined);
 for(const bad of [{...raw,fields:{...fields,unknown:"data"}},{...raw,fields:{...fields,total_cost:1}},{...raw,fields:{...fields,event_end_date:"2026-12-14"}},{...raw,projects:[{...raw.projects[0],something:"hidden"}]},{...raw,marketingMaterials:[{...row,totalCost:3}]},{...raw,marketingMaterials:[{...row,notes:{nested:true}}]},{...raw,fields:{...fields,operations_notes:"X".repeat(3001)}}])assert.equal(eventApprovalDocument(bad,eventId),null);
});
test("center only exposes exact source and does not present stale or read-only approval as actionable",()=>{
 const item={id:"42",actionKey:"events.confirmation",subjectKey:"event-confirmation:"+eventId,status:"pending",approvedCount:0,requiredCount:1,awaitingMember:true};
 const source=eventApprovalSource(item);assert.equal(source.eventId,eventId);
 assert.equal(parseCenterDetail(new URLSearchParams({id:item.id,action:item.actionKey,subject:item.subjectKey})).target.subjectKey,item.subjectKey);
 assert.equal(projectCenterRow(item,null),null);
 assert.equal(projectCenterRow(item,{...source,stale:true}).status,"reapproval_required");
 assert.equal(projectCenterRow(item,{...source,actionable:false}).awaitingMember,false);
 assert.equal(eventApprovalSource({...item,subjectKey:"event-confirmation:../x"}),null);
});
test("server sends only canonical saved-plan commands and no unauthorized source access",async()=>{
 let state={ok:true,currentRevision:revision,document:raw,request:null,canSubmit:true},calls=[];
 const deps={...policy,REVIEW_SIGN_ERRORS:{},signatureMemberId:a=>a.id,rpc:async(name,params)=>{calls.push({name,params});return name.endsWith("_access_v1")?true:state;},validateOrderApprovalPdfCertificate:()=>null};
 const src=readFileSync(new URL("../lib/event-confirmation-approval-service.js",import.meta.url),"utf8").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
 const service=new Function(...Object.keys(deps),src+";return {getEventApproval,changeEventApproval,eventApprovalDownload,verifyEventApprovalAccess};")(...Object.values(deps));
 const active=account(owner),legacy={...active,featureAccess:{mode:"legacy"}};
 assert.equal(await service.verifyEventApprovalAccess(legacy),false);assert.equal(calls.length,0);
 await assert.rejects(service.getEventApproval(legacy,eventId),{status:403});assert.equal(calls.length,0);
 const response=await service.getEventApproval(active,eventId);assert.equal(response.document.total,"170.373456");assert.equal(response.document.contact_email,undefined);
 await service.changeEventApproval(active,{eventId,operation:"submit",id:null,revision,confirmed:true});
 const last=calls.at(-1).params;assert.equal(last.p_actor,"owner");assert.equal(last.p_event,eventId);assert.equal(last.p_revision,revision);assert.equal(Object.hasOwn(last,"p_document"),false);
 await assert.rejects(service.changeEventApproval(active,{eventId,operation:"submit",id:null,revision:"b".repeat(64),confirmed:true}),{status:409});
 await assert.rejects(service.eventApprovalDownload(active,{eventId,download:"preview",revision:"b".repeat(64)}),{status:409});
 state={...state,document:{...raw,fields:{...fields,total_cost:5}}};await assert.rejects(service.getEventApproval(active,eventId),{status:409});
});

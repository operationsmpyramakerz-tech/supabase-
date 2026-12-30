import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {validInviteId} from "../lib/event-staffing-invite.mjs";
import {validStaffingDay} from "../lib/event-staffing.mjs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("station members API requires scoped staffing/manage and event request edit access, no cross-site mutation",async()=>{
 const code=read("app/api/events/[id]/staffing/route.js").replace(/^import .*;\n/gm,"").replace(/^export /gm,"");
 const calls=[],denied=new Set();let status="submitted",inScope=true,edit=true;
 const {GET,POST}=vm.runInNewContext(code+"\n({GET,POST})",{
   NextResponse:{json:(payload,{status})=>({payload,status})},getDirectAccountGate:async([page])=>({ok:true,account:{page,id:"tester"}}),
   featureGate:(_,key)=>({ok:!denied.has(key),status:403}), directPageMutationAccess:a=>a.page!=="Event Requests"||edit,
   assertEventRequestScope:async()=>{if(!inScope) throw Object.assign(new Error("out of scope"),{status:403});},
   getEvent:async id=>({id,status,eventStartDate:"2027-01-20",eventEndDate:"2027-01-20"}),
   rpc:async(name,args)=>{calls.push({name,args});return {candidates:[],assignments:[]};},validStaffingDay,validInviteId,URL
 });
 const id=randomUUID(),componentId=randomUUID(),person=randomUUID(),day="2027-01-20",params={id};
 const get=()=>GET(new Request("https://example.test/api?stationMembers=1&day="+day),{params});
 const post=(payload={componentId,memberIds:[person],expectedMemberIds:[]},site="same-origin")=>POST(new Request("https://example.test/api",{method:"POST",headers:{"Content-Type":"application/json","Sec-Fetch-Site":site},body:JSON.stringify({day,action:"station-members-save",payload})}),{params});
 denied.add("events.team.view");assert.equal((await get()).status,403);denied.clear();
 inScope=false;assert.equal((await get()).status,403);inScope=true;
 edit=false;assert.equal((await get()).payload.editable,false);assert.equal((await post()).status,403);edit=true;
 denied.add("events.team.attendance_manage");assert.equal((await post()).status,403);denied.clear();
 denied.add("events.requests.edit");assert.equal((await post()).status,403);denied.clear();
 status="cancelled";assert.equal((await post()).status,409);status="submitted";
 assert.equal((await post(undefined,"cross-site")).status,400);
 assert.equal((await post({componentId,memberIds:[person,person],expectedMemberIds:[]})).status,400);
 assert.equal((await post()).status,200);
 assert.equal(calls.length,2);
 assert.equal(calls[1].name,"erp_event_station_members_write_v1");
 assert.equal(calls[1].args.p_component,componentId);
 assert.equal(calls[1].args.p_members[0],person);
});
test("Agenda does not expose station selection or count fields, Station details expose named team picker",()=>{
 const agenda=read("components/events/EventAgenda.jsx"),members=read("components/events/EventStationMembers.jsx");
 assert.doesNotMatch(agenda,/Place a station|STAFFING_ROLES|entry.stations|slot.stations/);
 assert.match(members,/station-members-save/);assert.match(members,/expectedMemberIds/);assert.match(members,/Search accepted team members/);
 assert.match(members,/assignedTo.get\(row.memberId\)!==componentId/);
 assert.match(read("components/events/EventsDialogs.jsx"),/<EventStationMembers/);
});

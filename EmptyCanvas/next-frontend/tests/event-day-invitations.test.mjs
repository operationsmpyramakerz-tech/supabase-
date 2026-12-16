import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {dayInviteDetails,dayInviteEmail,dayInviteUrl,eligibleDayInviteRecipients} from "../lib/event-day-invitation.mjs";

const team=[
  {id:"8b7f0f11-c1e5-42a7-8d21-4e12b5922d3f",name:"First",email:" First@Example.test "},
  {id:"3ef0281c-1506-4c56-b8c0-f3a190ad8206",name:"Duplicate",email:"first@example.test"},
  {id:"fa72ec5f-8db4-46af-a201-6497d8c65a34",name:"No email",email:""},
  {id:"8f2bdf8a-5aec-4cff-8216-07c0f108d857",name:"Second",email:"second@example.test"},
];
test("bulk audience is unique by email and excludes sent or uncertain invites",()=>{
  assert.deepEqual(eligibleDayInviteRecipients(team,[]).map(r=>r.email),["first@example.test","second@example.test"]);
  assert.deepEqual(eligibleDayInviteRecipients(team,[{member_id:team[0].id,email:"first@example.test",delivery:"unconfirmed",reply:"pending"}]).map(r=>r.email),["second@example.test"]);
});
test("public info allows only event facts, station names and the day's agenda",()=>{
  const details=dayInviteDetails({eventName:"<Demo>",eventCode:"T1",organizationName:"School",contactEmail:"private@example.test",workingCost:12500,locationUrl:"javascript:alert(1)",projects:[{title:"Robotics",workingCost:5,notes:"private"}]},
    "2030-06-01",{slots:[{id:"hidden",label:"Morning",start:"09:00",end:"10:00",stations:[{title:"Robotics",counts:{instructor:4}}]}]});
  assert.deepEqual(details.stations,["Robotics"]);
  assert.deepEqual(details.slots,[{label:"Morning",start:"09:00",end:"10:00",stations:["Robotics"]}]);
  assert.equal(details.mapUrl,"");
  assert.doesNotMatch(JSON.stringify(details),/private|workingCost|instructor|hidden/);
  const invite=dayInviteUrl("https://erp.example.test","a".repeat(43));
  assert.equal(new URL(invite).search,"");
  assert.match(invite,/\/event-day-invitation#[A-Za-z0-9_-]{43}$/);
  assert.throws(()=>dayInviteUrl("http://erp.example.test","a".repeat(43)));
  const mail=dayInviteEmail(details,{name:"Test",email:"test@example.test"},invite);
  assert.equal(mail.to,"test@example.test");
  assert.match(mail.html,/&lt;Demo&gt;/);
  assert.doesNotMatch(mail.html,/<Demo>/);
});
test("current staffing exposes requirements and invite responses, not shifts",()=>{
  const source=readFileSync(new URL("../components/events/EventStaffingPanel.jsx",import.meta.url),"utf8");
  assert.match(source,/EventStaffingDailyPlan/);
  assert.match(source,/EventDayInvitations/);
  assert.doesNotMatch(source,/Shift staffing|Assign member|shift-target|EventTeamPublishReview|portal-publish/);
});

test("day invite route requires an explicit, current review and sends to only the selected verified address",async()=>{
  const pure=await import("../lib/event-day-invitation.mjs");
  const gate={ok:true,account:{id:"tester"}};
  const day="2099-04-03";
  const eventId="1099eeab-cc42-49ce-9fe9-81f413b9fef6";
  const event={id:eventId,eventName:"Synthetic event",eventStartDate:day,eventEndDate:day,status:"submitted"};
  const details=dayInviteDetails(event,day,{slots:[]});
  const sent=[],marks=[],issued=[];
  let writable=true,verifyScope=true,mailConfigured=true;
  const {randomBytes,createHash}=await import("node:crypto");
  const hash=value=>createHash("sha256").update(value).digest("hex");
  globalThis.__dayInviteTest={
    ...pure,randomBytes,
    getDirectAccountGate:async()=>gate,
    directPageMutationAccess:()=>writable,
    featureGate:g=>g,
    getEvent:async()=>event,
    assertEventRequestScope:async()=>{if(!verifyScope) throw Object.assign(new Error(),{status:403});},
    validStaffingDay:value=>value===day,
    validInviteId:value=>/^[0-9a-f-]{36}$/.test(value),
    select:async(table,query)=>{
      if(table==="erp_event_day_invites") {
        assert.equal(query.event_id,`eq.${eventId}`);
        assert.equal(query.duty_date,`eq.${day}`);
        return [];
      }
      assert.equal(query.is_active,"eq.true");
      return team;
    },
    rpc:async(name,args)=>{
      if(name.endsWith("issue_v1")) {
        if(args.p_email!=="first@example.test") throw Object.assign(new Error(),{code:"23514"});
        if(issued.some(row=>row.p_member===args.p_member) && marks.at(-1)!=="not_sent") return false;
        issued.push(args);
        return true;
      }
      assert.ok(name.endsWith("mark_v1"));
      marks.push(args.p_status);return true;
    },
    hashDayInvitation:hash,dayInvitationDetailsRevision:d=>hash(JSON.stringify(d)),
    readDayInvitationDetails:async()=>details,
    sendStaffingInviteMessage:async mail=>{
      if(!mailConfigured) throw Object.assign(new Error(),{code:"ERP_MAIL_NOT_CONFIGURED"});
      sent.push(mail);
    },
  };
  try {
    const routeSource=readFileSync(new URL("../app/api/events/[id]/day-invitations/route.js",import.meta.url),"utf8")
      .replace(/^import \{([^\n]+)\} from "[^"]+";$/gm,"const {$1} = globalThis.__dayInviteTest;");
    const handler=await import("data:text/javascript;base64,"+Buffer.from(routeSource).toString("base64"));
    const base="https://example.test";
    const context={params:{id:eventId}};
    const preview=await (await handler.GET(new Request(`${base}?day=${day}&directory=1`),context)).json();
    assert.equal(preview.recipients.length,2);
    assert.deepEqual(sent,[]);
    function send(fields={},origin="same-origin") {
      return handler.POST(new Request(base,{method:"POST",headers:{"Content-Type":"application/json","Sec-Fetch-Site":origin},
        body:JSON.stringify({day,memberId:team[0].id,email:"first@example.test",revision:preview.revision,...fields})}),context);
    }
    assert.equal((await send({},"cross-site")).status,400);
    assert.equal((await send({revision:"1".repeat(64)})).status,409);
    assert.equal((await send({email:"wrong@example.test"})).status,409);
    writable=false;
    assert.equal((await send()).status,403);
    writable=true;verifyScope=false;
    assert.equal((await send()).status,403);
    verifyScope=true;
    assert.deepEqual(sent,[]);
    mailConfigured=false;
    assert.equal((await send()).status,503);
    assert.equal(marks[0],"not_sent");
    mailConfigured=true;
    assert.equal((await (await send()).json()).delivery,"sent");
    assert.equal(sent[0].to,"first@example.test");
    const token=sent[0].text.match(/\/event-day-invitation#([A-Za-z0-9_-]{43})/)[1];
    assert.equal(issued.at(-1).p_hash,hash(token));
    assert.equal((await (await send()).json()).delivery,"skipped");
    assert.equal(sent.length,1);
  } finally { delete globalThis.__dayInviteTest; }
});

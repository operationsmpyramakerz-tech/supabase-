import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ORDER_HISTORY_ACTIONS, validHistoryNumber, successfulHistoryAction, historyEvents } from "../lib/order-history-policy.mjs";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("only real and known actions are displayed from oldest to newest", () => {
  const events = historyEvents({events:[
    {id:"handoff-2",action:"warehouse_ready",at:"2026-12-02T12:00:00Z"},
    {id:"review-1",action:"signed",at:"2026-12-01T10:00:00Z"},
    {id:"review-2",action:"approved",at:"2026-12-01T10:00:00Z"},
    {id:"bad",action:"delivered",at:"2026-12-01T10:00:00Z"},
    {id:"bad2",action:"created",at:null},
  ]});
  assert.deepEqual(events.map(e=>e.id),["review-1","review-2","handoff-2"]);
  assert.equal(ORDER_HISTORY_ACTIONS.warehouse_ready[0],"Ready for pickup");
  assert.deepEqual(historyEvents({}),[]);
});
test("history validates order number and records only successful known mutations",()=>{
  for(const n of ["0","-1","1,2","ORD-185","12345678901","1.or.2"]) assert.equal(validHistoryNumber(n),false);
  assert.equal(validHistoryNumber("185"),true);
  assert.equal(successfulHistoryAction("mark-shipped",{ok:true}),"received");
  assert.equal(successfulHistoryAction("mark-arrived",{success:true}),"delivery_recorded");
  assert.equal(successfulHistoryAction("approval",{ok:true,decision:"Approved"}),"operations_approved");
  assert.equal(successfulHistoryAction("approval",{ok:true,decision:"Rejected"}),"operations_rejected");
  assert.equal(successfulHistoryAction("edit-save",{ok:true,failed:[{}]}),null);
  assert.equal(successfulHistoryAction("mark-arrived",{ok:false}),null);
  assert.equal(successfulHistoryAction("edit-init",{success:true}),null);
  assert.equal(successfulHistoryAction("mark-shipped",{}),null);
});
test("request has page, view and detail authorization before history read",()=>{
  const route=read("../app/api/orders/operations/history/route.js");
  assert.match(route,/getLegacyAccountGate\(\["Requested Orders", "Operations Orders"\]\)/);
  assert.match(route,/orders\.operations\.view/);
  assert.match(route,/orders\.operations\.details/);
  assert.ok(route.indexOf("if (!gate.ok)") < route.indexOf("await loadOrderHistory("));
  assert.match(route,/private, no-store/);
  const server=read("../lib/order-history-server.js");
  assert.match(server,/rows\.some\(row => !visibleOrderRow\(row, viewScope\) \|\| !visibleOrderRow\(row, detailScope\)\s*\|\| !visibleOrderRow\(row, historyScope\)\)/);
  assert.ok(server.indexOf("rows.some(")<server.indexOf('rpc("erp_order_history_read_v1"'));
  assert.match(server,/rows\.length > 500/);
  assert.match(server,/p_identity: identity/);
  const sql = read("../sql/2026-12-02-order-history-timeline-v1.sql");
  assert.match(sql,/identity @> p_identity AND p_identity @> identity/);
  assert.match(sql,/GRANT EXECUTE ON FUNCTION public\.erp_order_history_read_v1[\s\S]*TO service_role/);
});
test("icon-only history beside Download and audit after successful mutation",()=>{
  const ui=read("../components/orders/OperationsOrdersHeavyModals.jsx");
  const index=ui.indexOf('aria-label="Order history"');
  assert.ok(index>ui.indexOf('aria-label="Download"'));
  assert.ok(index<ui.indexOf("<OrderSortButton",index));
  assert.match(ui,/if \(historyOpen && canHistory\) \{ setHistoryOpen\(false\); return; \}/);
  assert.match(ui,/OrderHistoryTimeline key=\{historyNumber\}/);
  const timeline=read("../components/orders/OrderHistoryTimeline.jsx");
  assert.match(timeline,/data-side=\{i % 2 \? "bottom" : "top"\}/);
  assert.match(timeline,/AbortController/);
  assert.match(timeline,/Africa\/Cairo/);
  const mutation=read("../app/api/orders/operations/mutations-direct/route.js");
  assert.ok(mutation.indexOf("await assertOrderIdsInScope") < mutation.indexOf("await captureOperationsHistoryTargets"));
  assert.ok(mutation.indexOf("if (result)") < mutation.indexOf("await recordOperationsHistory"));
});

test("history sheet displays action/actor/date/time and floats its centered icon without clipping",()=>{
  const ui=read("../components/orders/OrderHistoryTimeline.jsx");
  assert.match(ui,/event\.actor/);
  assert.match(ui,/styles\.actor/);
  assert.doesNotMatch(ui,/recorded \{events\.length|Earlier actions without saved records/);
  assert.match(ui,/dateFormat\.format\(at\)/);
  assert.match(ui,/timeFormat\.format\(at\)/);
  assert.match(ui,/className=\{styles\.headerIcon\}[\s\S]*?className=\{styles\.body\}[\s\S]*?className=\{styles\.header\}/);
  assert.match(ui,/aria-label="Close history"/);
  assert.doesNotMatch(ui,/aria-label="(?:Earlier|Later) actions"|styles\.footer|styles\.nav|scroll\.current\?\.scrollBy/);
  assert.match(ui,/className=\{styles\.scroll\} tabIndex=\{0\} aria-label="Timeline from oldest to newest"/);
  const css=read("../components/orders/OrderHistoryTimeline.module.css");
  assert.match(css,/\.dialog\s*\{[^}]*position:\s*relative;[^}]*overflow:\s*visible;/);
  assert.match(css,/\.body\s*\{[^}]*overflow-y:\s*auto;/);
  assert.match(css,/\.headerIcon\s*\{[^}]*position:\s*absolute;[^}]*top:\s*0;[^}]*left:\s*50%;[^}]*transform:\s*translate\(-50%, -50%\)/);
  assert.match(css,/\.header\s*\{[^}]*text-align:\s*center;/);
  assert.match(css,/\.scroll\s*\{[^}]*overflow-x:\s*auto;/);
  assert.doesNotMatch(css,/\.footer\s*\{|\.nav\b/);
});

test("modern timeline keeps every action, marks only the newest, and uses responsive swipe cards",()=>{
  const ui=read("../components/orders/OrderHistoryTimeline.jsx");
  const css=read("../components/orders/OrderHistoryTimeline.module.css");
  assert.match(ui,/events\.map\(\(event, i\)/);
  assert.match(ui,/data-latest=\{i === events\.length - 1\}/);
  assert.match(ui,/className=\{styles\.actor\}[\s\S]*?<ClassicOrderIcon name="user"\/>[\s\S]*?event\.actor/);
  assert.match(css,/\.event\[data-latest="true"\] \.node\s*\{[^}]*background:\s*#e86213/);
  assert.match(css,/\.node\s*\{[^}]*background:\s*#141619; color:\s*#fff/);
  assert.match(css,/\.track::before\s*\{[^}]*height:\s*4px;[^}]*linear-gradient/);
  assert.match(css,/\.eventCard time strong\s*\{[^}]*color:\s*#c84e08/);
  assert.match(css,/\.scroll\s*\{[^}]*overflow-x:\s*auto;[^}]*scrollbar-width:\s*none/);
  assert.match(css,/100cqi - var\(--event-gap\)/);
});

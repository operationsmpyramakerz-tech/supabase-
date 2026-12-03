import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { loadInitialReviewPageForTab } from "../lib/review-order-pages.mjs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const filterSource = read("lib/orders-review-returned-filter.js");
const serverSource = read("lib/orders-review-data.js");
const clientSource = read("components/orders/OrdersReviewClient.jsx");
const sql = read("sql/2026-12-03-order-review-revision-edit-v1.sql");
const strip = source => source.replace(/^import .*;\s*$/gm, "").replace(/^export /gm, "");
const account = { teamMemberId: "55" };
const type = "Request Products";
const items = number => [{ id: String(number * 10), orderIdNumber: number, orderType: type, reason: "Lab",
  _summaryCard: true, orderIds: [String(number * 10), String(number * 10 + 1)] }];

function filterHarness(active = new Set(), responseError = null) {
  const calls = [];
  let simultaneous = 0, maxParallel = 0;
  const ctx = { rpc: async (name, args, options) => {
    calls.push({name, args, options});
    simultaneous++;
    maxParallel = Math.max(maxParallel, simultaneous);
    await Promise.resolve();
    simultaneous--;
    if (responseError) throw responseError;
    // This is precisely the existing RPC's first returned-status check:
    // any supplied component from a current returned order => returned:true.
    return { returned: args.p_ids.some(id => active.has(Math.floor(Number(id) / 10))), canEdit:false };
  } };
  vm.runInNewContext(strip(filterSource), ctx);
  return {
    calls, maxParallel: () => maxParallel,
    find: groups => ctx.returnedReviewOrderNumbers({account, groups, signal: null}),
    filter: ctx.returnedReviewOrderNumbers,
  };
}

test("existing server RPC reports returned regardless of whether the reviewer is the order owner", () => {
  assert.match(sql, /SELECT min\(o\.order_number::text\) INTO n[\s\S]*?\.status='returned'/);
  assert.match(sql, /IF n IS NULL THEN RETURN jsonb_build_object\('returned',false,'canEdit',false\)/);
  assert.match(sql, /r\.owner_member_id IS DISTINCT FROM p_actor[\s\S]*?RETURN jsonb_build_object\('returned',true,'canEdit',false\)/);
  assert.match(sql, /erp_approval_start_v1\(r\.action_key,r\.subject_key,r\.owner_member_id/);
});
test("ordinary lists use one batched read, not one request per order", async () => {
  const h = filterHarness();
  const groups = new Map(Array.from({length:36},(_,i)=>[200-i,items(200-i)]));
  assert.equal((await h.find(groups)).size,0);
  assert.equal(h.calls.length,1);
  assert.equal(h.calls[0].name,"erp_order_revision_access_v1");
  assert.equal(h.calls[0].args.p_actor,"55");
  assert.equal(h.calls[0].args.p_ids.length,36);
  assert.equal(new Set(h.calls[0].args.p_ids).size,36);
});
test("returned orders are isolated, including compact cards, archived components and raw rows", async () => {
  const active = new Set([194,185,180]);
  const h = filterHarness(active);
  const groups = new Map(Array.from({length:36},(_,i)=>[200-i,items(200-i)]));
  groups.set(185,[{id:"1851",orderIdNumber:185,status:"Archive"},{id:"1850",orderIdNumber:185}]);
  groups.set(180,[{id:"summary-180",orderIds:["1800","1801"]}]);
  assert.deepEqual([...await h.find(groups)].sort(),[180,185,194]);
  assert.ok(h.calls.length<36);
  assert.ok(h.maxParallel()<=4);
  // After Submit, the old cycle is superseded. No stale hide flag is cached.
  active.delete(194);
  assert.deepEqual([...await h.find(groups)].sort(),[180,185]);
});
test("filter keeps valid legacy rows when no approval has been returned and handles empty input", async () => {
  const h = filterHarness();
  assert.equal((await h.find(new Map())).size,0);
  assert.equal(h.calls.length,0);
  assert.equal((await h.find(new Map([[4,[{id:"legacy-item"}]],[5,items(5)]]))).size,0);
  assert.equal(h.calls.length,1);
  assert.deepEqual(Array.from(h.calls[0].args.p_ids),["50"]);
});
test("a database error is propagated rather than redisplaying an unverified returned order", async () => {
  const h = filterHarness(new Set(),new Error("database unavailable"));
  await assert.rejects(h.find(new Map([[194,items(194)]])), /database unavailable/);
});

function pageHarness(active, { total = 36, pageSize = 10, exact = null } = {}) {
  const h = filterHarness(active);
  const all = Array.from({length:total},(_,i)=>200-i);
  const start = serverSource.indexOf("export async function loadOrdersReviewPage(");
  const end = serverSource.indexOf("export async function loadOrdersReviewInitialPage(", start);
  const ctx = {
    PAGE_LIMIT:36, isSupabaseConfigured:()=>true, pageLimit:()=>pageSize, reviewerVisibility:async()=>({ids:["55"],names:[]}),
    pageCursor:value=>value==null?null:Number(value), searchLogic:query=>query?{clean:query,orderNumber:exact}:null,
    canUseOrderSearchText:()=>true, logicalParams:()=>({}), orderTypeLabel:()=>type,
    candidateNumbers:async({cursor})=>({numbers:all.filter(n=>(exact==null||n===exact)&&(cursor==null||n<cursor)),hasMore:false}),
    orderTypeKey:v=>String(v||"").toLowerCase().replace(/\W/g,""), norm:v=>String(v||"").toLowerCase(), text:v=>String(v??""),
    rowsByNumbers:async numbers=>numbers.flatMap(items),
    groupRows:rows=>new Map(rows.map(row=>[row.orderIdNumber,[row]])),
    groupSearchText:()=>"", returnedReviewOrderNumbers:h.filter,
    consumeOrderSummaryWindows:async ({numbers,loadRows,consumeRows})=>consumeRows({numbers,rows:await loadRows(numbers)}),
    visibleToReviewer:()=>true,
  };
  vm.runInNewContext(strip(serverSource.slice(start,end)),ctx);
  return { page:(opts={})=>ctx.loadOrdersReviewPage({account, type, ...opts}), calls:h.calls };
}
test("every hidden group is skipped before the page limit without skipping the following orders", async () => {
  const active = new Set([200,199,194,190,185]);
  const h = pageHarness(active);
  const first = await h.page({tab:"not-started"});
  assert.equal(first.pageInfo.groupCount,10);
  assert.equal(first.pageInfo.hasMore,true);
  assert.deepEqual(Array.from(first.items,row=>row.orderIdNumber),[198,197,196,195,193,192,191,189,188,187]);
  assert.equal(first.pageInfo.nextCursor,187);
  const next = await h.page({tab:"not-started",cursor:first.pageInfo.nextCursor});
  assert.ok(next.items.every(row=>row.orderIdNumber<187&&!active.has(row.orderIdNumber)));
  assert.equal(next.pageInfo.groupCount,10);
});
test("an exact returned-order search is empty in every tab, then shows the order after resubmission", async () => {
  const active = new Set([194]);
  const h = pageHarness(active,{exact:194});
  for (const tab of ["not-started","approved","rejected","archive","all"]) {
    const result=await h.page({tab,query:"ORD-194"});
    assert.equal(result.items.length,0);
    assert.equal(result.pageInfo.hasMore,false);
  }
  const initial=await loadInitialReviewPageForTab(tab=>h.page({tab,query:"ORD-194"}),{query:"ORD-194"});
  assert.equal(initial.items.length,0);
  active.delete(194);
  const resubmitted=await h.page({tab:"not-started",query:"ORD-194"});
  assert.equal(resubmitted.items[0].orderIdNumber,194);
});
test("successful Return removes the entire visible order before refresh, even if refresh fails", async () => {
  const rows=[{orderIdNumber:194,id:"1940"},{orderIdNumber:194,id:"1941"},{orderIdNumber:193,id:"1930"}];
  let orders=rows, detailGroups=new Map([["order:194",{}],["order:193",{}]]);
  let cleared=0, closed=0, refreshes=0;
  const notices=[];
  const ctx={selectedKey:"order:194",groupKey:item=>"order:"+item.orderIdNumber,
    setOrders:fn=>orders=fn(orders),setDetailGroups:fn=>detailGroups=fn(detailGroups),
    detailsLoaderRef:{current:{clear:()=>cleared++}},closeReviewDetails:()=>closed++,
    showNotice:message=>notices.push(message), refreshOrders:()=>{refreshes++;return Promise.reject(new Error("Refresh failed"));}};
  const start=clientSource.indexOf("onSignedChange={(status) => {");
  const end=clientSource.indexOf("\n        onPasswordAction=",start);
  const callback=clientSource.slice(start,end).trim().slice("onSignedChange={".length,-1);
  vm.runInNewContext("this.callback="+callback,ctx);
  ctx.callback("returned");
  await Promise.resolve();
  assert.deepEqual(orders,[rows[2]]);
  assert.equal(detailGroups.has("order:194"),false);
  assert.equal(detailGroups.has("order:193"),true);
  assert.equal(cleared,1);assert.equal(closed,1);assert.equal(refreshes,1);
  assert.equal(notices[0],"Order returned for revision.");
  assert.equal(notices[1],"Refresh failed");
});

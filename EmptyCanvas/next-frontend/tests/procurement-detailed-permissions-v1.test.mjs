import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { procurementPermissions, PROCUREMENT_ACTIONS, procurementOrderForViewer } from "../lib/procurement-permissions.mjs";
import { featureModuleForPage } from "../lib/users-center-page-feature-map.mjs";
import { legacyModulePreview } from "../lib/users-center-legacy-permission-preview.mjs";
const read = path => readFileSync(new URL("../"+path,import.meta.url),"utf8");
const {featureAllowed, FEATURE_DEFINITIONS, ACTIVE_PILOT_FEATURE_KEYS} =
  await import("data:text/javascript;base64,"+Buffer.from(read("lib/feature-permissions-registry.js")).toString("base64"));
const page = {pageKey:"procurement-orders",pageName:"Procurement Orders",routePath:"/next/procurement-orders",accessLevel:"edit",isEnabled:true};
const actionKey = action => "orders.procurement."+action;
const profile = grants => ({mode:"enforced",grants:Object.fromEntries(Object.entries(grants).map(([key,allowed])=>[actionKey(key),{allowed,scope:"all"}]))});
const get = (featureAccess, rows=[page]) => procurementPermissions({featureAccess,pageAccess:{pages:rows}},featureAllowed);
test("Users Center recognizes Procurement under every existing Page Access identifier and all nine keys are editable",()=>{
  for(const key of ["pageKey","pageName","routePath"]) assert.equal(featureModuleForPage({[key]:page[key]}),"orders.procurement");
  const defs=FEATURE_DEFINITIONS.filter(f=>f.module==="orders.procurement");
  assert.deepEqual(defs.map(f=>f.key),PROCUREMENT_ACTIONS.map(actionKey));
  assert.ok(defs.every(f=>ACTIVE_PILOT_FEATURE_KEYS.includes(f.key)));
  const dialog=read("components/users-center/UsersCenterDialogs.jsx");
  assert.match(dialog, /"orders.procurement", label: "Procurement Orders", optIn: true/);
  assert.match(dialog, /stored.some\(item => item.key === "orders.procurement.view"\)/);
  assert.equal(legacyModulePreview({...page,accessLevel:"view"},defs,"orders.procurement")[actionKey("mark_purchased")],false);
  assert.deepEqual(Object.values(legacyModulePreview(page,defs,"orders.procurement")),[true,true,true,true,true,true,false,false,false]);
});
test("legacy members retain read/edit separation even on profiles already advanced for other pages",()=>{
  assert.deepEqual(Object.values(get({mode:"legacy"})),[true,true,true,true,true,true,false,false,false]);
  const legacy = get(profile({}),[{...page,accessLevel:"view"}]);
  assert.equal(legacy.mark_purchased,false);
  assert.equal(legacy.history,true);
  assert.equal(legacy.view_creator,true);
  for(const invalid of [[],[{...page,isEnabled:false}],[{...page,routePath:"/next/warehouse-orders"}]])
    assert.deepEqual(Object.values(get(profile({view:true,view_details:true,mark_purchased:true}),invalid)),Array(9).fill(false));
});
test("every subordinate switch requires View and details; View alone discloses no order detail",()=>{
  for(const access of [get(profile({view:false,view_details:true,history:true,export:true,mark_purchased:true,view_creator:true})),
    get(profile({view:true,view_details:false,history:true,export:true,mark_purchased:true,view_creator:true}))]) {
    assert.ok(PROCUREMENT_ACTIONS.slice(1).every(action=>!access[action]));
  }
  const access=get(profile({view:true,view_details:true,export:true,view_creator:true}));
  assert.deepEqual(access,{view:true,view_details:true,mark_purchased:false,export:true,history:false,view_creator:true,edit:false,delete:false,archive:false});
  const order={referralId:"1",orderNumber:"190",state:"not_started",requesterName:"Fixture",revision:"secret-revision",items:[{id:"1",name:"Secret",code:"SKU",qty:2,url:"https://example.org"}],priority:"high"};
  const safe = url=>url;
  assert.deepEqual(Object.keys(procurementOrderForViewer(order,{view:true},safe)).sort(),["archived","orderNumber","purchasedAt","referralId","requesterName","state"]);
  assert.equal(procurementOrderForViewer(order,access,safe).items[0].name,"Secret");
  const scoped=profile({view:true,view_details:true,history:true});
  scoped.grants[actionKey("history")].scope="own";
  assert.equal(get(scoped).history,false);
});
test("server gates purchase, downloads, history, prices and Creator separately",()=>{
  assert.match(read("app/api/orders/procurement/route.js"), /await procurementGate\("mark_purchased"\)/);
  assert.match(read("app/api/orders/procurement/export/route.js"), /await procurementGate\("export"\)/);
  assert.match(read("app/api/orders/procurement/detail/route.js"), /await procurementGate\(view === "history" \? "history" : "view_details"\)/);
  assert.match(read("app/api/orders/handoff/creator/route.js"), /await procurementGate\("view_creator"\)/);
  assert.match(read("lib/direct-session-account.js"), /aliases.includes\("procurementorders"\)[\s\S]*?featureAllowed\(\{ featureAccess \}, "orders.procurement.view"\)/);
});

test("management permissions are independent and require the base edit level plus detail access",()=>{
  const specs = {view:true,view_details:true,mark_purchased:false,edit:true,delete:false,archive:true};
  assert.equal(get(profile(specs)).edit,true);
  assert.equal(get(profile(specs)).delete,false);
  assert.equal(get(profile(specs)).archive,true);
  assert.equal(get(profile(specs),[{...page,accessLevel:"view"}]).edit,false);
  assert.equal(get(profile({...specs,view_details:false})).archive,false);
});

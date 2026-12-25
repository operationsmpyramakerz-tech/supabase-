import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const {featureAllowed,FEATURE_DEFINITIONS,ACTIVE_PILOT_FEATURE_KEYS}=await import("data:text/javascript;base64,"+Buffer.from(read("lib/feature-permissions-registry.js")).toString("base64"));
const keys=["create_type","edit_type","delete_type"].map(k=>"events.requests."+k);
const allowed=(scope="all")=>({allowed:true,scope});
const account=(...grants)=>({featureAccess:{mode:"enforced",grants:Object.fromEntries(grants.map(k=>[k,allowed()]))}});
test("catalog permissions are visible, explicit, independent and globally scoped",()=>{
 for(const key of keys){
   assert(FEATURE_DEFINITIONS.some(f=>f.module==="events.requests"&&f.key===key));
   assert(ACTIVE_PILOT_FEATURE_KEYS.includes(key));
   assert(!featureAllowed({},key));
   assert(!featureAllowed(account("events.requests.view",...keys.filter(k=>k!==key)),key));
   assert(!featureAllowed(account(key),key));
   assert(featureAllowed(account("events.requests.view",key),key));
   const scoped=account("events.requests.view",key);scoped.featureAccess.grants[key]=allowed("own");
   assert(!featureAllowed(scoped,key));
   assert(read("lib/users-center-legacy-permission-preview.mjs").includes("'"+key+"'"));
 }
});
test("type operations use distinct server guards, and event creation cannot create a type",()=>{
 const route=read("app/api/events/mutations-direct/route.js");
 for(const [action,key] of [["create-type",keys[0]],["edit-type",keys[1]],["delete-type",keys[2]]])assert(route.includes('"'+action+'": "'+key+'"'));
 const data=read("lib/events-data.js");
 const resolver=data.slice(data.indexOf("async function resolveEventType("),data.indexOf("export async function createEventComponentCategoryOption("));
 assert(!resolver.includes("createEventTypeOption"));
 assert.match(resolver,/existing && requested === normalizeType\(existing.event_type\)/);
 assert.match(resolver,/options\.find\(item => item.code === requested\)/);
});
test("built-in override and inactive tombstone survive reload; custom code not reused",()=>{
 const data=read("lib/events-data.js");
 const defs=data.slice(data.indexOf("const STANDARD_TYPES ="),data.indexOf("const STANDARD_COMPONENT_CATEGORIES"));
 const catalogue=data.slice(data.indexOf("function availableEventTypes"),data.indexOf("export async function listEventTypes"));
 const merge=new Function(defs+catalogue+";return availableEventTypes;")();
 assert.equal(merge([]).length,5);
 const rows=[{code:"tech_day",label:"New Name",isActive:true},{code:"seminar",label:"Seminar",isActive:false},{code:"custom_workshop",label:"Workshop",isActive:true}];
 const merged=merge(rows);
 assert.equal(merged[0].label,"New Name");
 assert(!merged.some(x=>x.code==="seminar"));
 assert(merged.some(x=>x.code==="custom_workshop"));
 assert.match(data,/const used = new Set\(\[\.\.\.rows, \.\.\.STANDARD_TYPES\]/);
 const form=read("components/events/EventRequestFormClient.jsx");
 assert(!form.includes("const merged = [...STANDARD_EVENT_TYPES]"));
 assert.match(form,/applyTypeList\(result\?\.types/);
});

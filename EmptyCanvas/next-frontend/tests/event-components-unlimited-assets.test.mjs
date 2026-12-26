import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL(path,import.meta.url),"utf8");
const source = read("../lib/events-data.js");
const client = read("../components/events/EventComponentsClient.jsx");
const form = read("../components/events/EventComponentsDialogs.jsx");
// Run the actual catalog normalization and mutations with only the database
// boundary replaced by an in-memory record. This tests both write and read paths.
const section = (begin,end) => {
  const start=source.indexOf(begin), stop=source.indexOf(end,start);
  assert(start>=0 && stop>start);
  return source.slice(start,stop).replaceAll("export async function","async function");
};
function fixture() {
  const id="a2345678-1234-4234-8234-123456789012";
  let row, lastPatch;
  const api = new Function("COMPONENT_CATEGORIES","OWNERSHIP_TYPES","componentsTable","resolveComponentCategory","insert","selectById","updateById","clearEventsCache",`
    ${section("function text(value","function typeCode(")}
    ${section("function normalizeCategory(","function normalizeProjects(")}
    ${section("function serializeComponent(","function serializeType(")}
    ${section("function photoUrlList(","export async function deleteEventComponent(")}
    return { createEventComponent, updateEventComponent, setEventComponentStatus, serializeComponent };
  `)(new Set(["project"]),new Set(["company_owned","external_rental"]),
    ()=>"event_components",async()=>({code:"project"}),
    async(table,payload)=>(row={...payload,id}),
    async()=>row,
    async(table,id,patch)=>{lastPatch=patch;return row={...row,...patch}},
    ()=>{});
  return {...api,id,getRow:()=>row,getLastPatch:()=>lastPatch};
}
const photos=Array.from({length:20},(_,i)=>`https://example.test/photo-${i}.jpg`);
const files=Array.from({length:20},(_,i)=>({url:`https://example.test/guide-${i}.pdf`,name:`Guide ${i}.pdf`,size:1024,mime:"application/pdf"}));
test("create and serialize all assets beyond 8, with a stable primary image",async()=>{
  const f=fixture();
  const created=await f.createEventComponent({name:"Station",category:"project",existingPhotoUrls:[...photos,photos[1],"javascript:alert(1)"],existingAttachments:[...files,files[1]],isActive:false});
  assert.equal(created.isActive,true);
  assert.deepEqual(created.photoUrls,photos);
  assert.deepEqual(created.attachments,files);
  assert.equal(created.photoUrl,photos[0]);
  assert.equal(f.getRow().photo_urls.length,20);
  assert.equal(f.getRow().attachment_files.length,20);
  assert.deepEqual(f.serializeComponent(f.getRow()).attachments,files);
});
test("edit/remove assets without truncating or changing an inactive item",async()=>{
  const f=fixture();
  await f.createEventComponent({name:"Station",existingPhotoUrls:photos,existingAttachments:files});
  await f.setEventComponentStatus(f.id,false);
  const updated=await f.updateEventComponent(f.id,{name:"Edited station",existingPhotoUrls:photos.slice(1),existingAttachments:files.slice(1),isActive:true});
  assert.equal(updated.isActive,false);
  assert(!Object.hasOwn(f.getLastPatch(),"is_active"));
  assert.deepEqual(updated.photoUrls,photos.slice(1));
  assert.deepEqual(updated.attachments,files.slice(1));
  assert.equal(updated.photoUrl,photos[1]);
  const preserved=await f.updateEventComponent(f.id,{name:"Name change"});
  assert.deepEqual(preserved.attachments,files.slice(1));
  assert.deepEqual(preserved.photoUrls,photos.slice(1));
  const cleared=await f.updateEventComponent(f.id,{name:"Clear assets",existingPhotoUrls:[],existingAttachments:[]});
  assert.deepEqual(cleared.photoUrls,[]);
  assert.deepEqual(cleared.attachments,[]);
  assert.equal(cleared.isActive,false);
});
test("consistent uploader, no count limit, no old availability or empty text",()=>{
  assert.match(form,/ComponentFormSection title="Photos" icon="image" count=\{photos.length\}/);
  assert.match(form,/<ComponentAssetUploader photo/);
  assert.match(form,/<ComponentAssetUploader busy=/);
  assert.doesNotMatch(form,/Photos & availability|Available for new event requests|No attachments|\/8|attachments\.length >= 8/);
  assert.doesNotMatch(client,/up to 8 (?:photos|files)|No attachments|isActive: !!form.isActive/);
  assert.match(client,/set-component-status/);
});

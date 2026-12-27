import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {EVENT_COMPONENT_STYLES,eventComponentStylesReady} from "../lib/event-components-style-ready.mjs";
const read = path => readFileSync(new URL(path,import.meta.url),"utf8");
const baseURI="https://erp.example/next/event-components";
function doc(styles=EVENT_COMPONENT_STYLES, classes=["events-page","events-components-page"]) {
  return { baseURI, body:{classList:{contains:c=>classes.includes(c)}},styleSheets:styles.map(s=>({href:new URL(s,baseURI).href,cssRules:[{}]})) };
}
test("style gate refuses old or incomplete route styles",()=>{
  assert.equal(eventComponentStylesReady(doc()),true);
  assert.equal(eventComponentStylesReady(doc(EVENT_COMPONENT_STYLES.slice(0,2))),false);
  assert.equal(eventComponentStylesReady(doc([...EVENT_COMPONENT_STYLES.slice(0,2),"/next/css/event-components-compact-v1.css?v=6"])),false);
  assert.equal(eventComponentStylesReady(doc(EVENT_COMPONENT_STYLES,["events-page"])),false);
  const incomplete=doc();incomplete.styleSheets[2].cssRules=[];
  assert.equal(eventComponentStylesReady(incomplete),false);
  const disabled=doc();disabled.styleSheets[2].disabled=true;
  assert.equal(eventComponentStylesReady(disabled),false);
});
test("route fallback and final component agree on styles and simple loader",()=>{
  const loading=read("../app/event-components/loading.jsx"),page=read("../app/event-components/page.jsx");
  assert.match(loading,/EventComponentsLoadingIndicator/);
  assert.doesNotMatch(loading,/ClassicEventsLoading|classic-events-loading__component/);
  assert.match(page,/pageStyles=\{EVENT_COMPONENT_STYLES\}/);
  assert.match(page,/<EventComponentsStyleGate>\s*<EventComponentsClient/);
});
test("attachment action follows existing edit and upload permission flow",()=>{
  const client=read("../components/events/EventComponentsClient.jsx");
  const form=read("../components/events/EventComponentsDialogs.jsx");
  assert.match(client,/canUpload=\{canUpload\}/);
  assert.doesNotMatch(client,/onAddFiles|>Add files</);
  assert.match(client,/onEdit=\{\(\) => requestForm\("edit", detail\)\}/);
  assert.match(client,/existingAttachments:.*form\.existingAttachments/);
  assert.match(client,/uploadEventComponentDocument\(file/);
  assert.match(read("../components/events/EventComponentDocumentUpload.mjs"),/action:"upload-file"/);
  assert.match(form,/accept="\.pdf,/);
  assert.match(form,/aria-label="Choose attachment files"/);
});

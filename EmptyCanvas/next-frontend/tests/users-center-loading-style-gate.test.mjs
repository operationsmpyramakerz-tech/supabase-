import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {usersCenterStylesReady} from "../lib/users-center-style-ready.mjs";
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const page = read("app/users-center/page.jsx");
const styles = [...page.match(/const PAGE_STYLES = \[(.*?)\]/)[1].matchAll(/"([^"]+)"/g)].map(m=>m[1]);
const sheet = href => ({href:new URL(href,"https://test.invalid/next/users-center").href,disabled:false,cssRules:[{}]});
const doc = (sheets,bodyReady=true) => ({baseURI:"https://test.invalid/next/users-center",body:{classList:{contains:key=>bodyReady&&key==="user-access-page"}},styleSheets:sheets});
test("ready waits for all exact versioned styles and route body class",()=>{
  assert.equal(styles.length,3);
  assert.equal(usersCenterStylesReady(doc([]),styles),false);
  assert.equal(usersCenterStylesReady(doc(styles.slice(0,2).map(sheet)),styles),false);
  assert.equal(usersCenterStylesReady(doc(styles.map(sheet),false),styles),false);
  assert.equal(usersCenterStylesReady(doc(styles.map(sheet)),styles),true);
});
test("stale versions, disabled, empty and unreadable styles cannot release the gate",()=>{
  const [a,b,c]=styles.map(sheet);
  for(const invalid of [{...c,href:c.href.split("?")[0]+"?v=old"},{...c,disabled:true},{...c,cssRules:[]},{...c,get cssRules(){throw Error("pending")}}]){
    assert.equal(usersCenterStylesReady(doc([a,b,invalid]),styles),false);
  }
  assert.equal(usersCenterStylesReady(doc([a,b,c,sheet("/extra.css")]),styles),true);
});
test("both users page paths and streamed loading use the guarded compact indicator",()=>{
  assert.equal((page.match(/<UsersCenterStyleGate styles=\{PAGE_STYLES\}>/g)||[]).length,2);
  const loading=read("components/ClassicUsersCenterLoading.jsx");
  assert.match(loading,/<UsersCenterLoadingIndicator \/>/);
  assert.doesNotMatch(loading,/ua-folders-panel|next-ua-loading-folders/);
  const gate=read("components/users-center/UsersCenterStyleGate.jsx");
  assert.match(gate,/useState\(false\)/);
  assert.match(gate,/if \(!ready\) return <UsersCenterLoadingIndicator/);
  assert.match(gate,/width: 30, height: 30/);
  assert.match(gate,/return children/);
  assert.match(gate,/window.clearInterval\(poll\)/);
  assert.match(gate,/window.clearTimeout\(timeout\)/);
  assert.match(gate,/window.location.reload\(\)/);
});
test("only the circle variant suppresses the fleeting inline Add before the sidebar mounts",()=>{
  const dock=read("components/events/EventsAddDock.jsx");
  assert.match(dock,/if \(!host && isCircularAction && !showCircularFallback\) return null/);
  assert.match(dock,/if \(!host\) return \(/);
  assert.match(dock,/window.setTimeout\(\(\) => setShowCircularFallback\(true\), 800\)/);
  assert.match(dock,/window.clearTimeout\(timer\)/);
});

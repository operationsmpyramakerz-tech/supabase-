import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { enrichHandoffOrderItems, safeHandoffComponentUrl } from "../lib/handoff-order-component-metadata.mjs";
const read = name => readFileSync(new URL("../"+name, import.meta.url), "utf8");

test("verified order rows receive the Operations catalog fallback, in original order, without importing financial metadata", async () => {
  const components = [
    { id:"1", name:"Servo Screw", productName:"Servo Screw", productId:"", qty:48, url:"", productTag:"Tools" },
    { id:"2", name:"Servo Cap", productName:"Servo Cap", productId:"12", qty:48, url:"https://example.test/saved", productTag:"" },
    { id:"3", name:"Unknown", productName:"Unknown", productId:"13", qty:1, url:"" },
  ];
  const enriched = await enrichHandoffOrderItems(components, async input => {
    assert.deepEqual(input.map(x=>[x.id,x.productName,x.quantity]), [["1","Servo Screw",48],["2","Servo Cap",48],["3","Unknown",1]]);
    return [
      { id:"3", productUrl:"javascript:alert(1)" },
      { id:"2", productUrl:"https://example.test/new", productTag:"Parts", unitPrice:99, price:99, total:1234, sourceBreakdown:[{price:12}] },
      { id:"1", productUrl:"https://example.test/catalog/screw", productId:"11", kitTag:"Robotics", kitFolderName:"Labs", unitPrice:88 },
      { id:"unrelated", productUrl:"https://example.test/other" },
    ];
  });
  assert.deepEqual(enriched.map(x=>x.id), ["1","2","3"]);
  assert.equal(enriched[0].url,"https://example.test/catalog/screw");
  assert.equal(enriched[0].productId,"11");
  assert.equal(enriched[0].kitTag,"Robotics");
  assert.equal(enriched[0].kitFolderName,"Labs");
  assert.equal(enriched[1].url,"https://example.test/saved");
  assert.equal(enriched[1].productTag,"Parts");
  assert.equal(enriched[2].url,"");
  assert.doesNotMatch(JSON.stringify(enriched),/unitPrice|price|total|sourceBreakdown/);
  assert.equal(components[0].url,"");
});

test("unavailable catalog retains saved links, rejects unsafe URLs and never fabricates absent links", async () => {
  const items = [{ id:"1", productName:"A", url:"https://example.test/a" }, { id:"2", productName:"B", url:"" }];
  assert.deepEqual(await enrichHandoffOrderItems(items, async ()=>{throw new Error("no catalog");}),items);
  for (const bad of [null, "", "/internal", "//site.test/x", "javascript:alert(1)", "data:text/html,hi"]) assert.equal(safeHandoffComponentUrl(bad),"");
  assert.equal(safeHandoffComponentUrl(" http://example.test/a "),"http://example.test/a");
});

test("both handoff sheets reuse the real Operations modal and component classes instead of handoff-specific approximations", () => {
  const ops=read("components/orders/OperationsOrdersHeavyModals.jsx");
  const shared=read("components/orders/HandoffOrderDetail.jsx");
  for (const token of ["layout.operationsOverlay","layout.redesign","layout.operationsClose","layout.toolbar","next-operations-order-modal-summary","co-track-pill","layout.reason","layout.componentsFrame","co-item next-operations-order-item","co-item-title","co-item-name","co-item-link","layout.quantity","layout.grandTotal","co-modal-scroll-region"]) {
    assert.ok(ops.includes(token),token+" in Operations");
    assert.ok(shared.includes(token),token+" in Handoff");
  }
  assert.match(shared,/href=\{url\} target="_blank" rel="noopener noreferrer"/);
  assert.match(shared,/\{accounts \? <div className="co-item-sub">/);
  assert.match(shared,/\{accounts \? <div className=\{layout.grandTotal\}/);
  assert.match(shared,/columnOptions=\{accounts \? undefined : WAREHOUSE_EXPORT_COLUMN_OPTIONS\}/);
  assert.doesNotMatch(shared,/co-modal-more|onAction\("delete"|onAction\("edit"|onAction\("archive"/);
  for(const mode of ["accounts","warehouse"]) {
    const src=read(`lib/${mode}-order-details-server.js`);
    assert.match(src,/enrichHandoffOrderItems\(items, enrichOrderDetailGrouping\)/);
    assert.match(src,/safeHandoffComponentUrl\(row.product_url\)/);
    assert.match(src,/await assert(?:Accounts|Warehouse)OrderFresh\(actor, snapshot\)/);
    assert.match(src,/includeCatalogDetails: false/);
  }
});

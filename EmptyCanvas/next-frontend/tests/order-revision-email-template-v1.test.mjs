import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { renderOrderRevisionEmail } from "../lib/order-revision-email-template.js";
import { orderRevisionEmailAsset, orderRevisionEmailAssetNames } from "../lib/order-revision-email-assets.js";
import { GET as getIcon, generateStaticParams } from "../app/email-assets/order-revision/v1/[asset]/route.js";
import { createHash } from "node:crypto";

const template = readFileSync(new URL("../lib/order-revision-email-template.js", import.meta.url), "utf8");
const sender = readFileSync(new URL("../lib/notification-email.js", import.meta.url), "utf8");
const strip = source => source.replace(/^import .*;\s*$/gm, "").replace(/^export /gm, "");
const body = reason => `Your order was returned for revision. Reason: ${reason}. Open My Orders, edit this order, and submit it again for approval.`;
const example = (overrides = {}) => ({
  name: "Abdullah", title: "ORD-194 returned for revision", body: body("test reason for revision"),
  url: "/next/orders/request-products?tab=under-supervision&q=ORD-194",
  orderRevision: { orderNumber: "194", revisionRequestId: "12" }, category: "Orders", ...overrides,
});
function harness(env = {}) {
  const sent = [];
  const context = { URL, process: { env }, console, smtpConfigured: () => true,
    sendNotificationViaSmtp: async message => { sent.push(message); return { ok: true, provider: "smtp" }; },
    smtpFailureReason: () => "unavailable" };
  vm.runInNewContext(strip(template), context);
  vm.runInNewContext(strip(sender), context);
  return { context, sent };
}
test("approved revision design has the exact order header, reason, green action and no duplicated summary", () => {
  const { context } = harness({ ERP_PUBLIC_URL: "https://erp.example.test" });
  const email = context.renderOrderRevisionEmail(example());
  assert.equal(email.subject, "ORD-194 returned for revision");
  const h = email.html;
  assert.match(h, /Logo%20horizontal\.png/);
  assert.match(h, /erp-revision-cart-top\.png/);
  assert.match(h, /erp-revision-cart-bottom\.png/);
  assert.match(h, /erp-revision-lock\.png/);
  assert.match(h, /ORD-194/);
  assert.doesNotMatch(h, /Request Products/);
  assert.match(h, /width="50%" valign="middle"[\s\S]*?font-weight:800[\s\S]*?<strong>OPERATIONS ERP<\/strong>[\s\S]*?width="50%" valign="middle"/);
  assert.match(h, /Returned for revision/);
  assert.match(h, /Hello Abdullah,/);
  assert.match(h, /REASON FOR REVISION/);
  assert.match(h, /test reason for revision/);
  assert.match(h, /background:#07843e/);
  assert.match(h, /Revise Order/);
  assert.match(h, /https:\/\/erp\.example\.test\/next\/orders\/revise\?order=ORD-194&amp;type=request-products&amp;revision=12/);
  assert.match(h, /Edit access is enabled for this order only\. After submitting, it returns to Under Supervision\./);
  assert.doesNotMatch(h, />ORDER TYPE<|>STATUS<|Revision required|Open in Pyramakerz ERP|erp-invite/);
  assert.equal((h.match(/Request Products/g) || []).length, 0);
  assert.doesNotMatch(h, /<svg|<script|position:absolute/);
  assert.match(email.text, /Revise Order: https:\/\/erp\.example\.test\/next\/orders\/revise\?order=ORD-194&type=request-products&revision=12/);
  for (const img of orderRevisionEmailAssetNames) {
    assert.ok(h.includes(`https://erp.example.test/next/email-assets/order-revision/v1/${img}`));
  }
});
test("all three types link to the corresponding revision edit entry without a visible type subtitle", () => {
  const { context } = harness({ ERP_PUBLIC_APP_URL: "https://staging.example.test/next/login" });
  for (const [slug, label] of [["request-products","Request Products"],["withdraw-products","Withdraw Products"],["request-maintenance","Request Maintenance"]]) {
    const email = context.renderOrderRevisionEmail(example({ orderRevision:{orderNumber:305,revisionRequestId:"19"},url:`/next/orders/${slug}?tab=under-supervision&q=ORD-305` }));
    assert.doesNotMatch(email.html, new RegExp(label));
    assert.equal(email.subject, "ORD-305 returned for revision");
    assert.ok(email.text.includes(`https://staging.example.test/next/orders/revise?order=ORD-305&type=${slug}&revision=19`));
  }
});
test("the established invitation-domain fallback keeps the CTA and images present even without ERP_PUBLIC_URL", () => {
  const { context } = harness({ ERP_PUBLIC_URL:"http://invalid.example", ERP_PUBLIC_APP_URL:"https://name:secret@invalid.example" });
  const email = context.renderOrderRevisionEmail(example());
  assert.match(email.html, /https:\/\/operation\.propyramakerz\.com\/next\/images/);
  assert.match(email.text, /https:\/\/operation\.propyramakerz\.com\/next\/orders\/revise\?order=ORD-194&type=request-products&revision=12/);
  assert.doesNotMatch(email.html, /invalid\.example|name:secret/);
});
test("user strings are escaped, multiline and punctuation are preserved, and untrusted links cannot become a revision CTA", () => {
  const { context } = harness();
  const reason = 'Please <img src=x onerror=alert(1)> & revise.\nSecond line.';
  const email = context.renderOrderRevisionEmail(example({ name: '<script>bad</script>', body:body(reason) }));
  assert.match(email.html, /Hello &lt;script&gt;bad&lt;\/script&gt;,/);
  assert.match(email.html, /Please &lt;img src=x onerror=alert\(1\)&gt; &amp; revise\.<br>Second line\./);
  assert.doesNotMatch(email.html, /<script>|<img src=x/);
  assert.ok(email.text.includes(reason));
  for (const url of ["https://evil.example/next/orders/request-products?tab=under-supervision&q=ORD-194", "//evil.example/next/orders/request-products?tab=under-supervision&q=ORD-194", "/next/orders/request-products?tab=under-supervision&q=ORD-999", "/next/orders/request-products?tab=approved&q=ORD-194", "/next/orders-review?q=ORD-194"]) {
    assert.equal(context.renderOrderRevisionEmail(example({url})), null);
  }
  assert.equal(context.renderOrderRevisionEmail(example({orderRevision:{orderNumber:"<bad>",revisionRequestId:"12"}})), null);
  assert.equal(context.renderOrderRevisionEmail(example({orderRevision:{orderNumber:"194"}})), null);
  assert.equal(context.renderOrderRevisionEmail(example({orderRevision:{orderNumber:"194",revisionRequestId:"12&x=bad"}})), null);
});
test("shared sender delivers revision email only for explicit event metadata; ordinary and malformed events retain generic template", async () => {
  const { context, sent } = harness();
  await context.sendNotificationEmail({to:"member@example.test",id:"rev",...example()});
  assert.match(sent[0].html,/REASON FOR REVISION/);
  const regular = example({orderRevision:undefined,title:"ORD-194 returned for revision"});
  await context.sendNotificationEmail({to:"member@example.test",id:"normal",...regular});
  assert.equal(sent[1].html,context.renderNotificationEmail(regular).html);
  await context.sendNotificationEmail({to:"member@example.test",id:"bad",...example({url:"/next/orders/request-products?tab=under-supervision&q=ORD-999"})});
  assert.doesNotMatch(sent[2].html,/REASON FOR REVISION/);
  assert.equal(sent.length,3);
});
test("direct template export remains usable independently of SMTP", () => {
  assert.equal(renderOrderRevisionEmail(example()).subject,"ORD-194 returned for revision");
});

test("versioned public image endpoint returns only exact approved PNG bytes, without auth or database access", async () => {
  const expected = {
    "erp-revision-cart-top.png": "87e96e980b3215abfeb55657db7b49ac067b80759f34458bef78db4e92a74156",
    "erp-revision-cart-bottom.png": "491108f3fa368803a11c83d5a3af78a2ba632d8829109708034760cb513b8656",
    "erp-revision-lock.png": "67963d674cc432978c40244ae5f794929370491a76e0250a34ad0209f21e0d53",
  };
  assert.deepEqual(generateStaticParams(), Object.keys(expected).map(asset => ({ asset })));
  for (const [asset, hash] of Object.entries(expected)) {
    const png = orderRevisionEmailAsset(asset);
    assert.equal(png.subarray(0,8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(createHash("sha256").update(png).digest("hex"),hash);
    const response = await getIcon(null,{params:Promise.resolve({asset})});
    assert.equal(response.status,200);
    assert.equal(response.headers.get("content-type"),"image/png");
    assert.equal(response.headers.get("x-content-type-options"),"nosniff");
    assert.equal(createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex"),hash);
  }
  for (const asset of ["Logo horizontal.png","../secret","constructor","__proto__","unknown.png",""]) {
    assert.equal(orderRevisionEmailAsset(asset),null);
    assert.equal((await getIcon(null,{params:Promise.resolve({asset})})).status,404);
  }
});

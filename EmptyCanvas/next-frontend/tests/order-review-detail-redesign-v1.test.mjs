import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const modal = source("components/orders/OrdersReviewHeavyModals.jsx");
const panel = source("components/approvals/OrderSignPanel.jsx");
const css = source("components/orders/ReviewOrderLayout.module.css");

test("all Review order types share the redesigned header and compact sign footer; Approvals Center is unchanged", () => {
  assert.match(modal, /className=\{`co-modal-dialog next-review-order-modal \$\{layout.redesign\}/);
  assert.match(modal, /<OrderSignPanel[^\n]+ compactFooter /);
  assert.match(modal, /<OrderApprovalSignatureCards[\s\S]*<\/div>\s*<\/div>\s*\{approvalPanel\}/);
  assert.doesNotMatch(modal, /const redesigned = !maintenance/);
  assert.match(panel, /if\(compactFooter&&surface==="review"\)/);
  assert.doesNotMatch(source("components/approvals/ApprovalCenterClient.jsx"), /compactFooter=/);
});

test("order ID and toolbar precede summary; frame is separate from all-order total", () => {
  assert.match(modal, /const headerTitle = group.orderIdLabel/);
  const body = modal.slice(modal.indexOf("const toolbar ="));
  assert.ok(body.indexOf("{toolbar}") < body.indexOf("next-review-order-modal-summary"));
  assert.match(body, /aria-label="Download"/);
  assert.match(body, /collapseOnToggle/);
  assert.match(body, /layout.componentsFrame/);
  assert.ok(body.indexOf("layout.componentsFrame") < body.indexOf("layout.grandTotal"));
  assert.match(body, /formatMoney\(grandTotal\)/);
  assert.match(modal, /grandTotal = group.items.reduce\(\(sum, item\) => sum \+ itemTotal\(item\), 0\)/);
  assert.match(css, /componentsFrame:not\(\.filtered\)[\s\S]*?display: none !important/);
  assert.match(css, /\.grandTotal\s*\{[^}]*background: #131416/);
  assert.match(css, /\.quantity\s*\{[^}]*border-left:/);
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\) minmax\(52px, auto\) !important/);
});

test("compact actions preserve canonical review, decision checks and legacy permissions", () => {
  const compact = panel.slice(panel.indexOf('if(compactFooter&&surface==="review")'),panel.indexOf('return <section className={styles.root}'));
  assert.match(compact, /data.canAct&&!choice/);
  assert.match(compact, /disabled=\{!data.signatureVersion\}/);
  assert.match(compact, /choice&&<div className=\{styles.compactConfirm\}>\{confirmation\}/);
  assert.match(compact, /data.canResubmit&&!choice/);
  assert.match(panel, /if\(busy\|\|clickedConfirm!==true\|\|\(!directConfirm&&!confirmed\)\|\|!data\?\.request\|\|!choice\)return/);
  assert.match(panel, /signature.version!==data.signatureVersion/);
  assert.match(panel, /revision:operation==="resubmit"\?data.currentRevision:data.request.documentRevision/);
  assert.match(panel, /\["return","reject"\]\.includes\(choice\)&&!reason.trim\(\)/);
  assert.match(modal, /legacy && permissions.approve/);
  assert.match(modal, /permissions.bulk_approve && legacy/);
  assert.match(modal, /permissions.quantity \|\| \(legacy && permissions.approve\)/);
});

test("approved footer is displayed only for a server-verified current approval and actual signers", () => {
  assert.match(panel, /status==="approved"&&r\?\.verifiedCurrentApproval===true/);
  assert.match(panel, /r.decisions.filter\(d=>d.decision==="approve"\).map\(d=>d.actorName\)/);
  assert.match(panel, /status==="approved"\?"Re-approval required"/);
});

test("compact confirmation omits the duplicate review and checkbox, keeping the signature preview and black Confirm", () => {
  const compact = panel.slice(panel.indexOf('if(compactFooter&&surface==="review")'),panel.indexOf('return <section className={styles.root}'));
  assert.match(panel,/const directConfirm=compactFooter&&surface==="review";/);
  assert.match(panel,/const documentDetails=!directConfirm&&r&&/);
  assert.doesNotMatch(compact,/\{documentDetails\}/);
  assert.match(panel,/\{!directConfirm&&<label className=\{styles.checkbox\}>/);
  assert.match(panel,/Your saved signature/);
  assert.match(panel,/className=\{directConfirm\?styles.confirmButton:choice==="reject"\?styles.danger:styles.primary\}/);
  assert.match(panel,/onClick=\{\(\)=>submit\(true\)\}/);
  assert.match(panel,/disabled=\{busy\|\|\(!directConfirm&&!confirmed\)\|\|\(choice==="approve"&&\(!signature\|\|signature.version!==data\?\.signatureVersion\)\)/);
  assert.match(source("components/approvals/OrderSignPanel.module.css"),/\.root\.compactFooter \.confirm \.actions \.confirmButton\{background:#131416;border-color:#131416;color:#fff\}/);
  // The full Approvals Center presentation still renders the
  // canonical details and require the original checkbox.
  const full=panel.slice(panel.indexOf('return <section className={styles.root}'));
  assert.match(full,/\{documentDetails\}/);
  assert.match(full,/\{confirmation\}/);
});

const submitSource=panel.slice(panel.indexOf(" async function submit("),panel.indexOf(" const r=data?.request;"));
function mockSubmit(overrides={}){
  const calls=[];
  const data={request:{id:"42",documentRevision:"a".repeat(64)},currentRevision:"b".repeat(64),signatureVersion:"3"};
  const state={busy:false,directConfirm:true,confirmed:false,data,choice:"approve",signature:{version:"3",image:"preview"},reason:"",
    action:"orders.review.request_products",number:"187",surface:"review",
    setBusy:()=>{},setActionError:()=>{},setChoice:()=>{},setConfirmed:()=>{},setReload:()=>{},onChange:()=>{},
    json:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return {status:"approved"};},
    ...overrides};
  const submit=new Function(...Object.keys(state),submitSource+"\nreturn submit;")(...Object.values(state));
  return {submit,calls};
}
test("compact approval only posts after explicit Confirm and carries the canonical revision and saved signature", async () => {
  const {parseReviewSignInput}=await import("../lib/orders-review-sign-policy.mjs");
  const {submit,calls}=mockSubmit();
  await submit();
  await submit(false);
  assert.equal(calls.length,0);
  await submit(true);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,"/next/api/approvals/orders-review");
  assert.equal(calls[0].body.confirmed,true);
  const parsed=parseReviewSignInput(calls[0].body,"decide");
  assert.equal(parsed.p_revision,"a".repeat(64));
  assert.equal(parsed.p_signature,"3");
  for(const state of [{signature:null},{signature:{version:"4"}},{busy:true},{data:null},{choice:""}]){
    const blocked=mockSubmit(state);
    await blocked.submit(true);
    assert.equal(blocked.calls.length,0);
  }
});
test("noncompact approval still needs its checkbox; return, reject and resubmit retain validation", async () => {
  const {parseReviewSignInput}=await import("../lib/orders-review-sign-policy.mjs");
  const blocked=mockSubmit({directConfirm:false,confirmed:false,surface:"center"});
  await blocked.submit(true);
  assert.equal(blocked.calls.length,0);
  const full=mockSubmit({directConfirm:false,confirmed:true,surface:"center"});
  await full.submit(true);
  assert.equal(full.calls.length,1);
  for(const choice of ["return","reject"]){
    const noReason=mockSubmit({choice,reason:"  ",signature:null});
    await noReason.submit(true);
    assert.equal(noReason.calls.length,0);
    const valid=mockSubmit({choice,reason:" Explain the change ",signature:null});
    await valid.submit(true);
    const parsed=parseReviewSignInput(valid.calls[0].body,"decide");
    assert.equal(parsed.p_decision,choice);
    assert.equal(parsed.p_reason,"Explain the change");
  }
  const resubmit=mockSubmit({choice:"resubmit",signature:null});
  await resubmit.submit(true);
  const parsed=parseReviewSignInput(resubmit.calls[0].body,"resubmit");
  assert.equal(parsed.p_revision,"b".repeat(64));
});

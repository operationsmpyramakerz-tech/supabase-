import test from "node:test";
import assert from "node:assert/strict";
import {parseReviewSignInput,reviewSignTarget} from "../lib/orders-review-sign-policy.mjs";
test("all three order types map to the fixed subject and action",()=>{
 assert.deepEqual(reviewSignTarget("Request Products","ORD-158"),{action:"orders.review.request_products",number:"158"});
 assert.equal(reviewSignTarget("Withdraw Products","ORD-4").action,"orders.review.withdraw_products");
 assert.equal(reviewSignTarget("Request Maintenance","ORD-4").action,"orders.review.request_maintenance");
 for(const label of ["ORD-0","ORD-9 : ORD-10","ORD-12345678901","ORD-8?x=1"])assert.equal(reviewSignTarget("Request Products",label),null);
});
test("decision confirmation is revision- and signature-version-bound; no browser supplied identity or snapshot",()=>{
 const base={action:"orders.review.request_products",number:"158",surface:"review",id:"42",operation:"decide",revision:"a".repeat(64),signature:"3",decision:"approve",confirmed:true};
 assert.equal(parseReviewSignInput(base,"decide").p_signature,"3");
 for(const invalid of [{...base,confirmed:false},{...base,revision:"oops"},{...base,signature:null},{...base,id:"9223372036854775808"},{...base,actor:"admin"},{...base,document:{}},{...base,owner:"owner"},{...base,action:"other.module"},{...base,number:"-1"}])assert.throws(()=>parseReviewSignInput(invalid,"decide"));
 const returned={...base,decision:"return",signature:null,reason:" Change quantity "};
 assert.equal(parseReviewSignInput(returned,"decide").p_reason,"Change quantity");
 assert.throws(()=>parseReviewSignInput({...returned,reason:"    "},"decide"));
 assert.throws(()=>parseReviewSignInput({...returned,reason:"x".repeat(2001)},"decide"));
 const resubmit={action:base.action,number:"158",surface:"center",id:"42",operation:"resubmit",revision:base.revision,confirmed:true};
 assert.equal(parseReviewSignInput(resubmit,"resubmit").p_operation,"resubmit");
 assert.throws(()=>parseReviewSignInput({...resubmit,signature:"3"},"resubmit"));
});
test("decision request rejects cross-origin and oversized data",async()=>{
 const {readReviewSignRequest}=await import("../lib/orders-review-sign-policy.mjs");
 const request=(body,headers={})=>new Request("https://erp.test/next/api/approvals/orders-review",{method:"POST",headers:{"Content-Type":"application/json",...headers},body});
 assert.deepEqual(await readReviewSignRequest(request('{"operation":"decide"}',{origin:"https://erp.test"})),{operation:"decide"});
 await assert.rejects(readReviewSignRequest(request("{}",{origin:"https://attacker.test"})),/Cross-origin/);
 await assert.rejects(readReviewSignRequest(request("{}",{"sec-fetch-site":"cross-site"})),/Cross-origin/);
 await assert.rejects(readReviewSignRequest(request(JSON.stringify({reason:"x".repeat(17000)}))),/too large/);
});

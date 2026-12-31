import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parseReviewSignInput,reviewSignError,REVIEW_SIGN_ERRORS,REVIEW_SIGN_ACTIONS} from "../lib/orders-review-sign-policy.mjs";
const source=readFileSync(new URL("../lib/orders-review-sign.js",import.meta.url),"utf8").replace(/^import .*;$/gm,"").replace("export async function","async function");
const input={surface:"review",number:"221",action:REVIEW_SIGN_ACTIONS.requestproducts};
const confirm={...input,operation:"decide",id:null,revision:"a".repeat(64),decision:"approve",signature:"1",confirmed:true};
function adapter(){
 const calls=[];
 const fn=new Function("rpc","signatureMemberId","APPROVAL_CENTER_PAGE","canOpenApprovalsCenter","verifyApprovalPageAccess","featureAllowed","directPageAccessLevel","directPageMutationAccess","invalidateLegacyReviewCaches","parseReviewSignInput","reviewSignError","REVIEW_SIGN_ERRORS",source+";return reviewSignAction")(
  async(name,args)=>{calls.push({name,args});return {ok:true,canAct:true,canResubmit:true,status:"approved"};},
  a=>a.id,"center",()=>false,async()=>false,(a,key)=>a.grants.includes(key),a=>a.page?"view":null,()=>false,async()=>{},parseReviewSignInput,reviewSignError,REVIEW_SIGN_ERRORS);
 return {fn,calls};
}
const grants=["orders.review.view","orders.review.view_details","orders.review.approve"];
test("explicit approval is enough, without bulk or general edit",async()=>{
 const {fn,calls}=adapter(),actor={id:"member",name:"Reviewer",page:true,grants};
 assert.equal((await fn(actor,input,"read")).canAct,true);
 assert.equal((await fn(actor,confirm,"decide")).status,"approved");
 assert.equal(calls.at(-1).name,"erp_orders_review_direct_sign_v1");
 assert.equal(calls.at(-1).args.p_actor,"member");
});
test("view only without approve never sees an actionable signature or posts decisions",async()=>{
 const {fn,calls}=adapter(),actor={id:"member",name:"Reviewer",page:true,grants:["orders.review.view","orders.review.view_details","orders.review.bulk_approve"]};
 assert.equal((await fn(actor,input,"read")).canAct,false);
 await assert.rejects(fn(actor,confirm,"decide"),{status:403});assert.equal(calls.length,1);
});
test("page access and detail grants remain required",async()=>{
 const {fn,calls}=adapter();for(const actor of [{id:"member",name:"Reviewer",page:false,grants},{id:"member",name:"Reviewer",page:true,grants:["orders.review.view","orders.review.approve"]}]){
 await assert.rejects(fn(actor,input,"read"),{status:403});await assert.rejects(fn(actor,confirm,"decide"),{status:403});}
 assert.equal(calls.length,0);
});
test("center page permissions are not bypassed",async()=>{
 const {fn,calls}=adapter();await assert.rejects(fn({id:"member",name:"Reviewer",page:true,grants},{...input,surface:"center"},"read"),{status:403});assert.equal(calls.length,0);
});

import "server-only";
import {rpc} from "./supabase-rest";
import {signatureMemberId} from "./signature-image-policy.mjs";
import {APPROVAL_CENTER_PAGE,canOpenApprovalsCenter} from "./approval-page-access-policy.mjs";
import {verifyApprovalPageAccess} from "./approval-page-access-server";
import {featureAllowed} from "./feature-permissions-registry";
import {directPageAccessLevel,directPageMutationAccess} from "./order-action-auth";
import {invalidateLegacyReviewCaches} from "./orders-review-data";
import {parseReviewSignInput,requiresSignedOrderReview,reviewSignError,REVIEW_SIGN_ERRORS} from "./orders-review-sign-policy.mjs";

export async function reviewSignAction(account,raw,operation){
  const args=parseReviewSignInput(raw,operation);
  const reviewAccess=Boolean(directPageAccessLevel(account,["Orders Review"]))&&
    featureAllowed(account,"orders.review.view")&&featureAllowed(account,"orders.review.view_details");
  const ownAccess=Boolean(directPageAccessLevel(account,["Current Orders"]))&&
    featureAllowed(account,"orders.my.view",{legacyAllowed:false})&&featureAllowed(account,"orders.my.view_details",{legacyAllowed:false});
  const canDecide=reviewAccess&&directPageMutationAccess(account,["Orders Review"])===true&&
    featureAllowed(account,"orders.review.approve",{legacyAllowed:false})&&featureAllowed(account,"orders.review.bulk_approve",{legacyAllowed:false});
  const canResubmit=ownAccess&&directPageMutationAccess(account,["Current Orders"])===true&&featureAllowed(account,"orders.my.edit",{legacyAllowed:false});
  if(raw.surface==="center"&&(!canOpenApprovalsCenter(account)||!await verifyApprovalPageAccess(account,APPROVAL_CENTER_PAGE)))throw reviewSignError("Approvals Center access denied.",403);
  if(raw.surface==="review"?!reviewAccess:!reviewAccess&&!ownAccess)throw reviewSignError("Order details access denied.",403);
  if(operation==="decide"&&!canDecide||operation==="resubmit"&&!canResubmit)throw reviewSignError("Edit access is required for this action.",403);
  const actor=signatureMemberId(account), name=String(account.name||account.username||"").trim().slice(0,160);
  if(!name)throw reviewSignError("Account name is unavailable.",403);
  const rpcName=requiresSignedOrderReview(args.p_action) ? "erp_orders_review_required_sign_v1" : "erp_orders_review_sign_v1";
  const result=await rpc(rpcName,{...args,p_actor:actor,p_actor_name:name,p_allow_review:reviewAccess,p_allow_own:ownAccess});
  if(result?.ok!==true){
    const [status,message]=REVIEW_SIGN_ERRORS[result?.code]||[503,"Order approval is unavailable. Check the Phase 5 SQL installation."];
    throw reviewSignError(message,status);
  }
  if(operation==="read"){
    // DB separately verifies exact owner/supervisor membership and grants.
    return {...result,canAct:result.canAct===true&&canDecide,canResubmit:result.canResubmit===true&&canResubmit};
  }
  await invalidateLegacyReviewCaches(account).catch(()=>{});
  return result;
}

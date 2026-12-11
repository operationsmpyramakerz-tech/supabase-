import "server-only";
import { rpc, select } from "./supabase-rest";
import { MEMBER_SCOPED_ORDER_PAGES } from "./order-page-member-policy.mjs";

const clean = value=>String(value??"").trim();
const idPattern=/^[A-Za-z0-9_-]{1,128}$/;
export const orderScopeMemberId = account=>clean(account?.teamMemberId || account?.userSupabaseId);
function fail(message,status){throw Object.assign(new Error(message),{status});}
export async function readOrderPageMembers(member, page) {
  if(!idPattern.test(member) || !Object.hasOwn(MEMBER_SCOPED_ORDER_PAGES,page)) fail("Invalid order visibility account.",400);
  const rows=await select("erp_order_page_member_visibility",{
    select:"enabled,owner_ids,revision",member_id:`eq.${member}`,page_key:`eq.${page}`,limit:"1",
  },{profileName:"orders.page-member-policy"});
  if(!Array.isArray(rows)) fail("Order visibility could not be verified.",503);
  if(!rows.length)return null;
  const [row]=rows;
  if(typeof row.enabled!=="boolean"||!Array.isArray(row.owner_ids)||row.owner_ids.some(id=>!idPattern.test(id))) fail("Invalid order visibility settings.",503);
  return {enabled:row.enabled,memberIds:row.owner_ids,revision:clean(row.revision)};
}
export async function visibleOrderRecords(actor, page, numbers = [], referrals = []) {
  if(!idPattern.test(actor)) fail("Order visibility identity could not be verified.",503);
  const result=await rpc("erp_order_page_visible_records_v1",{
    p_member:actor,p_page:page,p_numbers:numbers.map(clean),p_referrals:referrals.map(clean),
  },{profileName:"orders.page-member-records"});
  if(result?.restricted===false)return null;
  if(result?.restricted!==true||!Array.isArray(result.numbers)||!Array.isArray(result.referrals))
    fail("Order visibility could not be verified.",503);
  return {numbers:new Set(result.numbers.map(clean)),referrals:new Set(result.referrals.map(clean))};
}
export async function assertOrderRecordVisible(actor,page,{number,referral}={}) {
  const val=clean(number??referral);
  if(!(referral!==undefined?/^[1-9]\d{0,17}$/ : /^[1-9]\d{0,9}$/).test(val)) fail("Invalid order reference.",400);
  const result=await visibleOrderRecords(actor,page,number===undefined?[]:[val],referral===undefined?[]:[val]);
  if(result&&!(number===undefined?result.referrals:result.numbers).has(val))fail("Order is outside your permitted user selection.",403);
}

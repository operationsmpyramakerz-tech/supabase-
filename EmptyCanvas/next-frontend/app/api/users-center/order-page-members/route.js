import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../lib/products-auth";
import { featureGate } from "../../../../lib/feature-permissions-server";
import { selectById } from "../../../../lib/supabase-rest";
import { listTeamMembersLite } from "../../../../lib/team-members-service";
import { safeMemberId } from "../../../../lib/team-scope-management.mjs";
import { MEMBER_SCOPED_ORDER_PAGES } from "../../../../lib/order-page-member-policy.mjs";
import { readOrderPageMembers } from "../../../../lib/order-page-member-server";
import { usersCenterSvAccess } from "../../../../lib/users-center-data";

export const dynamic="force-dynamic";
const pages=["Users Center","User Access & Data","User Access","Team Members"];
const respond=(body,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export async function GET(request) {
  const params=new URL(request.url).searchParams, page=params.get("page"), member=safeMemberId(params.get("id"));
  if (!member||!Object.hasOwn(MEMBER_SCOPED_ORDER_PAGES,page)) return respond({error:"Invalid order page or user."},400);
  const key=page==="orders.review" ? "users.sv_access_manage" : "users.feature_access_manage";
  const gate=featureGate(featureGate(await getDirectAccountGate(pages),"users.view"),key);
  if(!gate.ok) return respond({error:gate.error||"Access denied."},gate.status||403);
  try {
    if(!await selectById(process.env.SUPABASE_TEAM_MEMBERS_TABLE||"team_members",member,{select:"id"}))
      return respond({error:"Team member not found."},404);
    const [settings,directory]=await Promise.all([readOrderPageMembers(member,page),listTeamMembersLite({fresh:true})]);
    if(!Array.isArray(directory)||directory.length>=5000) return respond({error:"Unable to verify the complete directory."},503);
    let inherited=[];
    if(!settings&&page==="orders.review"){
      const snapshot=await usersCenterSvAccess(member);
      inherited=(snapshot.members||[]).filter(row=>row.isEnabled).map(row=>String(row.memberId));
    }
    return respond({ok:true,settings:settings||{enabled:inherited.length>0,memberIds:inherited,revision:null},
      members:directory.filter(row=>safeMemberId(row.id)).map(({id,name,department})=>({id,name,department}))});
  }catch{
    return respond({error:"Order visibility settings are unavailable."},503);
  }
}

import { randomBytes } from "node:crypto";
import { getDirectAccountGate } from "../../../../../lib/products-auth";
import { directPageMutationAccess } from "../../../../../lib/order-action-auth";
import { featureGate } from "../../../../../lib/feature-permissions-server";
import { getEvent } from "../../../../../lib/events-data";
import { assertEventRequestScope } from "../../../../../lib/event-request-scope";
import { rpc, select } from "../../../../../lib/supabase-rest";
import { STAFFING_ROLES, validStaffingDay } from "../../../../../lib/event-staffing.mjs";
import { validInviteId } from "../../../../../lib/event-staffing-invite.mjs";
import { dayInviteEmail, dayInviteUrl, eligibleDayInviteRecipients, isDayInviteBody, validDayInviteEmail } from "../../../../../lib/event-day-invitation.mjs";
import { hashDayInvitation, dayInvitationDetailsRevision, readDayInvitationDetails } from "../../../../../lib/event-day-invitation-server";
import { sendStaffingInviteMessage } from "../../../../../lib/users-center-email";

export const dynamic="force-dynamic";
export const runtime="nodejs";
export const maxDuration=45;
const pages=["Event Calendar"];
const requests=["Event Requests"];
const json=(body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const fail=(error,status)=>json({ok:false,error},status);
const cairoToday=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const readFields="member_id,recipient_name,email,delivery,reply,issued_at,replied_at,role_key,role_label";

async function readPages(table,query) {
  const limit=500;
  const rows=[];
  for(let offset=0;;offset+=limit) {
    const page=await select(table,{...query,limit,offset});
    rows.push(...page);
    if(page.length<limit) return rows;
  }
}
async function handle(request, context, writing) {
  try {
    const gate=await getDirectAccountGate(pages);
    for(const permission of ["events.calendar.view","events.team.view"]) {
      const access=featureGate(gate,permission);
      if(!access.ok) return fail("Event Staffing access is required.",access.status || 403);
    }
    const scoped=featureGate(await getDirectAccountGate(requests),"events.requests.view");
    if(!scoped.ok) return fail("Event Requests view access is required for invitation details.",scoped.status || 403);
    const params=new URL(request.url).searchParams;
    const id=(await context.params)?.id;
    if(!validInviteId(id)) return fail("Event not found.",404);
    if(writing && !isDayInviteBody(request)) return fail("Invalid invitation request.",400);
    const body=writing ? await request.json().catch(()=>null) : null;
    const day=writing ? body?.day : params.get("day");
    const role=writing ? body?.role ?? null : params.get("role");
    if(role!==null && !(typeof role==="string" && (/^(instructor|usher|organizer)$/.test(role) || /^daily:[0-9a-f-]{36}$/.test(role)))) return fail("Choose a valid role.",400);
    if(!validStaffingDay(day)) return fail("Choose an event day.",400);
    const event=await getEvent(id);
    if(!event) return fail("Event not found.",404);
    await assertEventRequestScope(scoped.account,"events.requests.view",event);
    const from=String(event.eventStartDate || "").slice(0,10);
    const to=String(event.eventEndDate || event.eventStartDate || "").slice(0,10);
    if(!from || day<from || day>to) return fail("Pick a date within the event.",400);
    const canManage=directPageMutationAccess(gate.account,pages)===true && featureGate(gate,"events.team.attendance_manage").ok;
    const canSend=canManage && !event.isArchived && event.status!=="cancelled" && day>=cairoToday();

    // Resolve the role from the event/day requirement, not from a client label.
    let roleLabel=null;
    if(role!==null) {
      const need=await select("erp_event_staffing_needs",{event_id:`eq.${event.id}`,duty_date:`eq.${day}`,role:`eq.${role}`,needed:"gt.0",select:"role",limit:1});
      if(!need.length) return fail("This role is no longer required for this day.",409);
      roleLabel=STAFFING_ROLES.find(r=>r.id===role)?.label || null;
      if(!roleLabel) {
        const custom=await select("erp_event_staffing_daily_roles",{event_id:`eq.${event.id}`,id:`eq.${role.slice(6)}`,select:"label",limit:1});
        roleLabel=custom[0]?.label || null;
      }
      if(!roleLabel) return fail("This role is no longer available.",409);
    }
    if(!writing) {
      const openDirectory=params.get("directory")==="1" && canSend;
      const scope={event_id:`eq.${event.id}`,duty_date:`eq.${day}`};
      const [history,directory,details]=await Promise.all([
        readPages("erp_event_day_invites",{...scope,select:canManage ? readFields : readFields.replace(",email",""),order:"issued_at.desc,member_id.asc"}).catch(async err=>{
          if(role!==null || openDirectory || !["42703","PGRST204"].includes(err?.details?.code || err?.code)) throw err;
          const fields=readFields.replace(",role_key,role_label","");
          return readPages("erp_event_day_invites",{...scope,select:canManage?fields:fields.replace(",email",""),order:"issued_at.desc,member_id.asc"});
        }),
        openDirectory ? readPages(String(process.env.SUPABASE_EVENT_TEAM_TABLE || "event_team_members").trim(),
          {select:"id,name,email",is_active:"eq.true",order:"name.asc,id.asc"}) : [],
        openDirectory ? readDayInvitationDetails(event,day) : null,
      ]);
      const scopedDetails=details && roleLabel ? {...details,roleLabel} : details;
      return json({ok:true,canSend,history:history.filter(row=>role===null ? !row.role_key : row.role_key===role),
        ...(scopedDetails ? {recipients:eligibleDayInviteRecipients(directory,history),details:scopedDetails,revision:dayInvitationDetailsRevision(scopedDetails)} : {}),
      });
    }

    if(!canSend) return fail("Invitations cannot be sent for this event day or account.",403);
    const actor=String(gate.memberId || gate.account.teamMemberId || gate.account.userSupabaseId || gate.account.id || "").slice(0,120);
    if(!actor) return fail("A verified member identity is required.",403);
    const {memberId,email,revision}=body || {};
    if(!validInviteId(memberId) || !validDayInviteEmail(email) ||
       typeof revision!=="string" || !/^[0-9a-f]{64}$/.test(revision)) return fail("Review the email and recipients before sending.",400);

    const eventDetails=await readDayInvitationDetails(event,day);
    const details=roleLabel ? {...eventDetails,roleLabel} : eventDetails;
    if(dayInvitationDetailsRevision(details)!==revision) return fail("Event details changed. Review before sending the remaining invitations.",409);
    const token=randomBytes(32).toString("base64url");
    const hash=hashDayInvitation(token);
    const origin=process.env.ERP_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || "https://operation.propyramakerz.com";
    let url;
    try { url=dayInviteUrl(origin.trim(),token); } catch { return fail("The public ERP address must use HTTPS.",503); }
    const issued=await rpc("erp_event_day_invite_issue_v2",
      {p_event:event.id,p_day:day,p_member:memberId,p_email:email,p_hash:hash,p_actor:actor,p_role:role,p_role_label:roleLabel},{attempts:1});
    if(!issued) return json({ok:true,delivery:"skipped"});
    const mark=async status => rpc("erp_event_day_invite_mark_v1",{p_hash:hash,p_status:status},{attempts:1}).catch(()=>false);
    try {
      await sendStaffingInviteMessage(dayInviteEmail(details,{email,name:"Event Team member"},url));
    } catch(err) {
      const missing=err?.code==="ERP_MAIL_NOT_CONFIGURED";
      await mark(missing ? "not_sent" : "unconfirmed");
      return missing ? fail("Email is not configured. Check the Users Center mail service.",503)
        : fail("Email delivery was not confirmed. Check Responses before trying again.",502);
    }
    return json({ok:true,delivery:await mark("sent") ? "sent" : "unconfirmed"});
  } catch(err) {
    const code=err?.details?.code || err?.code;
    if(["42P01","42703","42883","PGRST202","PGRST204","PGRST205"].includes(code)) return fail("Apply the Staffing Role Costs SQL update first.",503);
    if(code==="23514") return fail("The event day or recipient changed. Refresh and review before sending.",409);
    if([403,404,503].includes(err?.status)) return fail("Could not verify invitation access.",err.status);
    return fail(writing ? "Could not confirm the send. Check Responses before retrying." : "Could not load event invitations.",502);
  }
}
export function GET(request,context) { return handle(request,context,false); }
export function POST(request,context) { return handle(request,context,true); }

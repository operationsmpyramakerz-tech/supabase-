import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../../lib/products-auth";
import { featureAllowed } from "../../../../../lib/feature-permissions-registry";
import { getEvent } from "../../../../../lib/events-data";
import { select, supabaseRequest } from "../../../../../lib/supabase-rest";
import { validReminderInput } from "../../../../../lib/event-reminder-utils.mjs";
export const dynamic = "force-dynamic";
const json = (body,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
async function handle(request, {params}, method) {
  try {
    const gate = await getDirectAccountGate(["Event Calendar"]);
    if (!gate.ok) return json({ok:false,error:gate.error},gate.status||503);
    if (!featureAllowed(gate.account,"events.calendar.view")) return json({ok:false,error:"Event Calendar access required."},403);
    const owner = String(gate.memberId || gate.account?.teamMemberId || gate.account?.userSupabaseId || "").trim();
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(owner)) return json({ok:false,error:"Verified member identity required."},403);
    const event = await getEvent((await params).id);
    if (!event) return json({ok:false,error:"Event not found."},404);
    const member = (await select(process.env.SUPABASE_TEAM_MEMBERS_TABLE || "team_members",{select:"id,email,is_active",id:`eq.${owner}`,limit:"1"}))?.[0];
    if (!member || String(member.id) !== owner || member.is_active === false) return json({ok:false,error:"Active member required."},403);
    const email = String(member.email||"").trim();
    if (method === "GET") {
      const rows = await select("erp_personal_event_reminders",{select:"local_at,repeat_kind,next_at,state,last_sent_at",event_id:`eq.${event.id}`,owner_id:`eq.${owner}`,limit:"1"});
      return json({ok:true,reminder:rows?.[0]||null,hasEmail:/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)});
    }
    if (method === "DELETE") {
      await supabaseRequest("/rpc/erp_event_reminder_cancel",{method:"POST",body:{p_event:event.id,p_owner:owner}});
      return json({ok:true});
    }
    if (event.isArchived) return json({ok:false,error:"Archived events cannot be scheduled."},409);
    if (process.env.ERP_EVENT_REMINDER_EXTERNAL_SCHEDULER !== "true" && await supabaseRequest("/rpc/erp_event_reminder_scheduler_status",{method:"POST",body:{}})!==true)
      return json({ok:false,error:"Reminder delivery scheduler is not configured yet. Contact your administrator."},503);
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return json({ok:false,error:"Add your email in Profile Settings first."},422);
    const data = validReminderInput(await request.json().catch(()=>null));
    if (!data) return json({ok:false,error:"Choose a valid date, time and repeat option."},422);
    const reminder = await supabaseRequest("/rpc/erp_event_reminder_save",{method:"POST",body:{p_event:event.id,p_owner:owner,p_local:data.localDateTime,p_repeat:data.repeat}});
    if (!reminder) return json({ok:false,error:"Choose a future date and time (Cairo time)."},422);
    return json({ok:true,reminder});
  } catch (error) {
    console.error("[event-reminder]",error?.status||500);
    return json({ok:false,error:"Reminder service unavailable. Please try again."},503);
  }
}
export const GET=(r,c)=>handle(r,c,"GET");
export const POST=(r,c)=>handle(r,c,"POST");
export const DELETE=(r,c)=>handle(r,c,"DELETE");

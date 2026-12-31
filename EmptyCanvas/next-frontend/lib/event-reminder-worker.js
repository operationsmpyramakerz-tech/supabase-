import "server-only";
import { getDirectAccountGateFromSessionContext } from "./direct-session-account";
import { featureAllowed } from "./feature-permissions-registry";
import { getEvent } from "./events-data";
import { select, supabaseRequest } from "./supabase-rest";
import { sendNotificationEmail } from "./notification-email";
import { cairoLabel } from "./event-reminder-utils.mjs";
const rpc=(name,body)=>supabaseRequest("/rpc/"+name,{method:"POST",body});
export async function runEventReminders() {
  const claims = await rpc("erp_event_reminder_claim",{p_limit:8});
  let sent=0, skipped=0, deferred=0;
  for (const row of claims || []) {
    const key={p_event:row.event_id,p_owner:row.owner_id,p_lease:row.lease_token};
    let outcome="retry";
    try {
      const gate=await getDirectAccountGateFromSessionContext({memberId:row.owner_id,account:{id:row.owner_id}},["Event Calendar"]);
      if (!gate?.ok && gate?.status!==403) throw new Error("Account verification unavailable");
      const event=await getEvent(row.event_id);
      if (!gate?.ok || !featureAllowed(gate.account,"events.calendar.view") || !event || event.isArchived) outcome="cancel";
      else {
        const member=(await select(process.env.SUPABASE_TEAM_MEMBERS_TABLE || "team_members",{select:"id,name,email,is_active",id:`eq.${row.owner_id}`,limit:"1"}))?.[0];
        if (!member || String(member.id)!==String(row.owner_id) || member.is_active===false || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(member.email||"").trim())) outcome="cancel";
        else if (await rpc("erp_event_reminder_current",key)===true) {
          const result=await sendNotificationEmail({to:member.email,name:member.name,
            id:`event-reminder-${row.event_id}-${row.owner_id}-${row.next_at}`,
            category:"Events",title:`Event reminder · ${event.eventCode || ""}`,
            body:`${event.eventName || "Event"}\n${event.eventStartDate && Number.isFinite(Date.parse(event.eventStartDate)) ? "Event: "+cairoLabel(event.eventStartDate) : ""}\nYour personal reminder.`,
            url:`/next/events-calendar?event=${encodeURIComponent(row.event_id)}`});
          if (result?.ok) outcome="sent";
        } else { skipped++; continue; }
      }
    } catch { /* Retry without exposing personal reminder contents. */ }
    try {
      const finished=await rpc("erp_event_reminder_finish",{...key,p_outcome:outcome});
      if (!finished) deferred++;
      else if(outcome==="sent") sent++;
      else if(outcome==="cancel") skipped++;
      else deferred++;
    } catch { deferred++; }
  }
  return {ok:true,sent,skipped,deferred};
}

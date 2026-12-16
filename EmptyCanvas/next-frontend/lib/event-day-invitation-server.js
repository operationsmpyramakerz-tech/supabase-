import "server-only";
import { createHash } from "node:crypto";
import { rpc } from "./supabase-rest";
import { dayInviteDetails } from "./event-day-invitation.mjs";

export const hashDayInvitation = value => createHash("sha256").update(value).digest("hex");
export const dayInvitationDetailsRevision = details => hashDayInvitation(JSON.stringify(details));
export async function readDayInvitationDetails(event,day) {
  const agenda = await rpc("erp_event_agenda_read_v1",{p_event:event.id,p_day:day},{attempts:1});
  return dayInviteDetails(event,day,agenda);
}

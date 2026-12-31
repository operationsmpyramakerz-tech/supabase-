import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { supabaseRequest } from "../../../../lib/supabase-rest";
import { runEventReminders } from "../../../../lib/event-reminder-worker";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export const maxDuration=60;
const json=(body,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
function same(a,b) {const x=Buffer.from(a||""),y=Buffer.from(b||"");return x.length>0&&x.length===y.length&&timingSafeEqual(x,y);}
async function handle(request){
  const supplied=request.headers.get("authorization")||"";
  try {
    const secret=String(process.env.CRON_SECRET||"").trim();
    let allowed=Boolean(secret)&&same(supplied,"Bearer "+secret);
    if(!allowed && /^Bearer [0-9a-f-]{72}$/i.test(supplied)) allowed=await supabaseRequest("/rpc/erp_event_reminder_check_scheduler",{method:"POST",body:{p_token:supplied.slice(7)}})===true;
    if(!allowed)return json({ok:false,error:"Unauthorized"},401);
    return json(await runEventReminders());
  } catch {return json({ok:false,error:"Reminder worker temporarily unavailable"},503);}
}
export const POST=handle;
export const GET=handle;

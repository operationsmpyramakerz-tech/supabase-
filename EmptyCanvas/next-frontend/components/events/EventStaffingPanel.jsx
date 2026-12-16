"use client";

import { useEffect,useState } from "react";
import EventStaffingDailyPlan from "./EventStaffingDailyPlan";
import EventDayInvitations from "./EventDayInvitations";

const today=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());

export default function EventStaffingPanel({event,initialDay="",onSaved}) {
  const from=String(event.eventStartDate || "").slice(0,10);
  const to=String(event.eventEndDate || event.eventStartDate || "").slice(0,10);
  const [day,setDay]=useState(()=>initialDay>=from && initialDay<=to && initialDay ? initialDay : today()>=from && today()<=to ? today() : from);
  const [plan,setPlan]=useState(null);
  const [busy,setBusy]=useState(false);
  const [sending,setSending]=useState(false);
  const [error,setError]=useState("");
  const [version,refresh]=useState(0);
  const route=`/next/api/events/${encodeURIComponent(event.id)}`;
  const endpoint=`${route}/staffing`;
  const data=plan?.day===day ? plan.data : null;
  useEffect(()=>{
    if(!day || day<from || day>to) return;
    const ctl=new AbortController();
    fetch(`${endpoint}?day=${encodeURIComponent(day)}&daily=1`,{cache:"no-store",signal:ctl.signal}).then(async res=>{
      const body=await res.json();
      if(!res.ok || !body.ok) throw new Error(body.error || "Could not load daily requirements.");
      if(!ctl.signal.aborted) setPlan({day,data:body});
    }).catch(err=>{ if(!ctl.signal.aborted) setError(err.message || "Could not load daily requirements."); });
    return ()=>ctl.abort();
  },[endpoint,day,from,to,version]);

  async function save(action,payload) {
    if(!data?.editable || busy) return false;
    setBusy(true); setError("");
    try {
      const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,day,payload})});
      const body=await res.json();
      if(!res.ok || !body.ok) throw new Error(body.error || "Could not save the requirement.");
      setPlan(prev=>prev?.day===day ? {...prev,data:{...prev.data,...body}} : prev);
      onSaved?.();
      return true;
    } catch(err) { setError(err.message || "Could not save the requirement."); return false; }
    finally { setBusy(false); }
  }
  if(!from) return <p className="event-staffing-empty">Set the event dates before planning staffing.</p>;
  return <section className="event-staffing" aria-label="Event staffing">
    <div className="event-staffing-top"><div><h3>Daily staffing</h3><p>Plan headcount and ask the team who is available.</p></div>
      <label>Event day<input type="date" min={from} max={to} value={day} disabled={busy || sending}
        onChange={e=>{const next=e.target.value;if(next && next>=from && next<=to){setError("");setDay(next);}}}/></label></div>
    {error && <div className="event-staffing-error" role="alert">{error} <button type="button" onClick={()=>{setError("");refresh(n=>n+1);}}>Refresh</button></div>}
    {data ? <EventStaffingDailyPlan key={"plan:"+day} data={data} busy={busy || sending} save={save} /> : !error && <p role="status">Loading daily requirements…</p>}
    <EventDayInvitations key={"invites:"+day} endpoint={`${route}/day-invitations`} day={day} onSending={setSending}/>
  </section>;
}

"use client";

import { useEffect,useState } from "react";
import EventStaffingDailyPlan from "./EventStaffingDailyPlan";
import EventDayInvitations from "./EventDayInvitations";
import { STAFFING_ROLES } from "../../lib/event-staffing.mjs";
import { dayGeneralTeamCoverage } from "../../lib/event-staffing-shifts.mjs";
import { useStationCoverage } from "./EventStationCoverage";
import EventIcon from "./EventIcon";

const roleLabels = new Map(STAFFING_ROLES.map(role => [role.id, role.label]));

const today=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());

export default function EventStaffingPanel({event,initialDay="",showGeneralTeam=false,onSaved}) {
  const from=String(event.eventStartDate || "").slice(0,10);
  const to=String(event.eventEndDate || event.eventStartDate || "").slice(0,10);
  const [day,setDay]=useState(()=>initialDay>=from && initialDay<=to && initialDay ? initialDay : today()>=from && today()<=to ? today() : from);
  const [plan,setPlan]=useState(null);
  const [busy,setBusy]=useState(false);
  const [sending,setSending]=useState(false);
  const [selectedRole,setSelectedRole]=useState(null);
  const [error,setError]=useState("");
  const [version,refresh]=useState(0);
  const route=`/next/api/events/${encodeURIComponent(event.id)}`;
  const endpoint=`${route}/staffing`;
  const data=plan?.day===day ? plan.data : null;
  const generalCoverage = useStationCoverage({ enabled:showGeneralTeam && Boolean(from), eventId:event.id, day });
  const generalRoles = dayGeneralTeamCoverage(generalCoverage.data?.slots || []);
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
      refresh(n=>n+1);
      onSaved?.();
      return true;
    } catch(err) { setError(err.message || "Could not save the requirement."); return false; }
    finally { setBusy(false); }
  }
  if(!from) return <p className="event-staffing-empty">Set the event dates before planning staffing.</p>;
  return <section className="event-staffing event-staffing--daily" aria-label="Event staffing">
    {from !== to && <div className="event-staffing-top event-staffing-day-picker">
      <input type="date" aria-label="Event day" min={from} max={to} value={day} disabled={busy || sending}
        onChange={e=>{const next=e.target.value;if(next && next>=from && next<=to){setError("");setSelectedRole(null);setDay(next);}}}/></div>}
    {error && <div className="event-staffing-error" role="alert">{error} <button type="button" onClick={()=>{setError("");refresh(n=>n+1);}}>Refresh</button></div>}
    {data ? <div className="event-staffing-actions-card event-staffing-actions-card--list">
      <EventStaffingDailyPlan key={day} data={data} busy={busy || sending} save={save} selectedRole={selectedRole} onSelect={setSelectedRole}
        saveError={error} clearError={()=>setError("")}
        roleInvitations={data.costReady && selectedRole && data.needs.some(row=>row.role===selectedRole && row.needed>0) &&
          <EventDayInvitations key={day+":"+selectedRole+":"+version} endpoint={`${route}/day-invitations`} day={day} role={selectedRole} legacyOnly onSending={setSending}/>}/>
    </div> : !error && <p className="event-staffing-loading" role="status">Loading daily requirements…</p>}
    {data && !selectedRole &&
      <EventDayInvitations key={day+":all:"+version} endpoint={`${route}/day-invitations`} day={day} onSending={setSending}/>}
    {!selectedRole && generalCoverage.error && <div className="event-staffing-error" role="alert">Could not load General Team. <button type="button" onClick={generalCoverage.refresh}>Retry</button></div>}
    {!selectedRole && generalRoles.length > 0 && <section className="event-staffing-general" aria-label="General Team">
      <h4><EventIcon name="user" /> General Team</h4>
      <ul>{generalRoles.map(({role,confirmed,required}) => <li key={role}>
        <strong>{roleLabels.get(role) || role}</strong>
        <span>{confirmed} / {required} positions covered</span>
      </li>)}</ul>
    </section>}
  </section>;
}

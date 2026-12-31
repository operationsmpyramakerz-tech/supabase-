"use client";
import { useEffect, useRef, useState } from "react";
import EventIcon from "./EventIcon";
import { cairoDateTime, cairoLabel } from "../../lib/event-reminder-utils.mjs";

export default function EventReminderDialog({event,onClose}) {
  const dialog=useRef(null);
  const [date,setDate]=useState(()=>cairoDateTime(new Date(Date.now()+3600000)).slice(0,10));
  const [time,setTime]=useState(()=>cairoDateTime(new Date(Date.now()+3600000)).slice(11));
  const [repeat,setRepeat]=useState("once"),[saved,setSaved]=useState(null),[hasEmail,setHasEmail]=useState(false);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const endpoint=`/next/api/events/${encodeURIComponent(event.id)}/reminder`;
  useEffect(()=>{
    const previous=document.activeElement;
    dialog.current?.showModal();
    let alive=true;
    fetch(endpoint,{cache:"no-store"}).then(async r=>{const data=await r.json();if(!r.ok||!data.ok)throw new Error(data.error||"Could not load reminder.");return data;})
      .then(data=>{if(!alive)return;setHasEmail(data.hasEmail);setSaved(data.reminder);
        if(data.reminder?.state==="active"){const local=String(data.reminder.local_at).replace(" ","T");setDate(local.slice(0,10));setTime(local.slice(11,16));setRepeat(data.reminder.repeat_kind);}
      }).catch(e=>alive&&setError(e.message)).finally(()=>alive&&setLoading(false));
    return()=>{alive=false;previous?.focus?.({preventScroll:true});};
  },[endpoint]);
  async function change(method){
    setBusy(true);setError("");
    try{
      const response=await fetch(endpoint,{method,headers:{"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify({localDateTime:`${date}T${time}`,repeat})}:{})});
      const data=await response.json();if(!response.ok||!data.ok)throw new Error(data.error||"Could not save reminder.");
      onClose();
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  const active=saved?.state==="active";
  return <dialog ref={dialog} data-event-reminder-sheet className="event-reminder-dialog" aria-label="Personal reminder" onCancel={e=>{e.preventDefault();if(!busy)onClose();}} onClick={e=>{if(e.target===e.currentTarget&&!busy)onClose();}}>
    <div className="event-reminder-panel">
      <header><span className="event-reminder-icon"><EventIcon name="bell"/></span><div><h2>Reminder</h2><div>{event.eventCode} · {event.eventName}</div></div><button type="button" aria-label="Close reminder" disabled={busy} onClick={onClose}><EventIcon name="x"/></button></header>
      {loading?<p role="status">Loading…</p>:<form onSubmit={e=>{e.preventDefault();change("POST");}}>
        {active&&<div className="event-reminder-current"><EventIcon name="clock"/><div><strong>Next reminder</strong><span>{cairoLabel(saved.next_at)}</span></div></div>}
        <div className="event-reminder-datetime"><label>Date<input type="date" required min={cairoDateTime().slice(0,10)} value={date} onChange={e=>setDate(e.target.value)}/></label><label>Time<input type="time" required value={time} onChange={e=>setTime(e.target.value)}/></label></div>
        <fieldset><legend>Repeat</legend><div className="event-reminder-repeats">{[["once","Once"],["daily","Daily"],["weekly","Weekly"]].map(([value,label])=><button key={value} type="button" aria-pressed={repeat===value} onClick={()=>setRepeat(value)}>{label}</button>)}</div></fieldset>
        <div className="event-reminder-channel"><EventIcon name="mail"/><div><strong>Email</strong><span>Only me · Cairo time</span></div><EventIcon name="lock"/></div>
        {!hasEmail&&<p role="alert">Add an email in your Profile Settings.</p>}
        {error&&<p className="event-reminder-error" role="alert">{error}</p>}
        <div className="event-reminder-actions"><button type="button" disabled={busy} onClick={active?()=>change("DELETE"):onClose}>{active?"Remove":"Cancel"}</button><button type="submit" disabled={busy||!hasEmail}>{busy?"Saving…":active?"Save changes":"Set reminder"}</button></div>
      </form>}
    </div>
  </dialog>;
}

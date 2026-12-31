"use client";
import { useEffect, useRef, useState } from "react";
import EventIcon from "./EventIcon";
import { cairoDateTime } from "../../lib/event-reminder-utils.mjs";

const dayKey=d=>d.toISOString().slice(0,10);
const dateFormat=(key,opts)=>new Intl.DateTimeFormat("en-GB",{timeZone:"UTC",...opts}).format(new Date(key+"T12:00:00Z"));
const pad=n=>String(n).padStart(2,"0");
const timeLabel=t=>{const [h,m]=t.split(":").map(Number);return `${h%12||12}:${pad(m)} ${h>=12?"PM":"AM"}`;};
const repeats=[["once","Once"],["daily","Daily"],["weekly","Weekly"]];

function CalendarPicker({value,min,onChange,onBack}){
  const [month,setMonth]=useState(value.slice(0,7));
  const first=new Date(month+"-01T12:00:00Z");
  const start=(first.getUTCDay()+6)%7;
  const days=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  const move=offset=>{const d=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+offset,1));setMonth(dayKey(d).slice(0,7));};
  return <div className="reminder-v2-calendar">
    <div className="reminder-v2-picker-title"><button type="button" aria-label="Back to reminder" onClick={onBack}><EventIcon name="chevron-left"/></button><strong>Choose date</strong><button type="button" aria-label="Confirm date" disabled={value<min} onClick={onBack}><EventIcon name="check"/></button></div>
    <div className="reminder-v2-month"><button type="button" aria-label="Previous month" disabled={month<=min.slice(0,7)} onClick={()=>move(-1)}><EventIcon name="chevron-left"/></button><b>{dateFormat(month+"-01",{month:"long",year:"numeric"})}</b><button type="button" aria-label="Next month" onClick={()=>move(1)}><EventIcon name="chevron-right"/></button></div>
    <div className="reminder-v2-grid">{["M","T","W","T","F","S","S"].map((x,i)=><small key={"w"+i}>{x}</small>)}{Array.from({length:start},(_,i)=><span key={"empty"+i}/>)}{Array.from({length:days},(_,i)=>{const key=month+"-"+pad(i+1);return <button type="button" key={key} aria-label={dateFormat(key,{dateStyle:"full"})} aria-pressed={key===value} disabled={key<min} onClick={()=>{onChange(key);onBack();}}>{i+1}</button>;})}</div>
  </div>;
}

function TimePicker({value,onChange,onBack}){
 const [h,m]=value.split(":").map(Number);const hour=h%12||12;const pm=h>=12;
 const [part,setPart]=useState("hour");
 const pointer=useRef(null);
 const update=(val,minute,period)=>onChange(pad(val%12+(period?12:0))+":"+pad(minute));
 const isHour=part==="hour";
 const angle=isHour?hour*30:m*6;
 function choose(i){
   if(isHour){update(i||12,m,pm);setPart("minute");}
   else update(hour,i*5,pm);
 }
 function moveMinute(delta){update(hour,(m+delta+60)%60,pm);}
 function readDial(e){
   const rect=e.currentTarget.getBoundingClientRect();
   const x=e.clientX-(rect.left+rect.width/2),y=e.clientY-(rect.top+rect.height/2);
   if(Math.hypot(x,y)<rect.width*.15)return false;
   const rad=(Math.atan2(x,-y)+Math.PI*2)%(Math.PI*2);
   if(isHour)update(Math.round(rad/(Math.PI/6))%12||12,m,pm);
   else update(hour,Math.round(rad/(Math.PI/30))%60,pm);
   return true;
 }
 function startDial(e){
   if(e.target.closest("button")||!readDial(e))return;
   e.preventDefault();pointer.current=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);
 }
 function endDial(e){
   if(pointer.current!==e.pointerId)return;
   readDial(e);pointer.current=null;
   if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);
   if(isHour)setPart("minute");
 }
 return <div className="reminder-v2-clock reminder-analog-picker">
   <div className="reminder-v2-picker-title"><button type="button" aria-label="Back to reminder" onClick={onBack}><EventIcon name="chevron-left"/></button><strong>Choose time</strong><button type="button" aria-label="Confirm time" onClick={onBack}><EventIcon name="check"/></button></div>
   <div className="reminder-v2-clock-face reminder-clock-modern">
    <div className="reminder-clock-field"><span>Hour</span><button type="button" aria-label="Hour" aria-pressed={isHour} className="reminder-clock-trigger" onClick={()=>setPart("hour")}><strong>{pad(hour)}</strong></button></div>
    <b aria-hidden="true">:</b>
    <div className="reminder-clock-field"><span>Minute</span><button type="button" aria-label="Minute" aria-pressed={!isHour} className="reminder-clock-trigger" onClick={()=>setPart("minute")}><strong>{pad(m)}</strong></button></div>
    <div className="reminder-v2-period">{[false,true].map(p=><button type="button" key={String(p)} aria-pressed={p===pm} onClick={()=>update(hour,m,p)}>{p?"PM":"AM"}</button>)}</div>
   </div>
   <div className="reminder-analog-dial" role="group" aria-label={isHour?"Select hour":"Select minute"} onPointerDown={startDial} onPointerMove={e=>{if(pointer.current===e.pointerId)readDial(e);}} onPointerUp={endDial} onPointerCancel={()=>{pointer.current=null;}}>
    <span className="reminder-analog-hand" aria-hidden="true" style={{transform:`rotate(${angle}deg)`}}><i/></span>
    <span className="reminder-analog-hub" aria-hidden="true"/>
    {Array.from({length:12},(_,i)=>{
      const rad=i*Math.PI/6,number=isHour?(i||12):i*5,active=isHour?hour===number:m===number;
      return <button key={i} type="button" className="reminder-analog-mark" aria-label={`Select ${isHour?"hour":"minute"} ${pad(number)}`} aria-pressed={active}
        style={{left:`${50+38.5*Math.sin(rad)}%`,top:`${50-38.5*Math.cos(rad)}%`}} onClick={()=>choose(i)}>{isHour?number:pad(number)}</button>;
    })}
   </div>
   {!isHour&&<div className="reminder-analog-fine" role="group" aria-label="Adjust exact minute"><button type="button" aria-label="Subtract one minute" onClick={()=>moveMinute(-1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 12h12"/></svg></button><strong aria-live="polite">{pad(m)} min</strong><button type="button" aria-label="Add one minute" onClick={()=>moveMinute(1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 12h12M12 6v12"/></svg></button></div>}
 </div>;
}

const presets=[
 ["0","When event occurs",0],["5","5 minutes before",5],["15","15 minutes before",15],
 ["30","30 minutes before",30],["60","1 hour before",60],["120","2 hours before",120],
 ["1440","1 day before",1440],["2880","2 days before",2880],["10080","7 days before",10080]
];
function presetDate(start,minutes){
 const ms=Date.parse(start||"");if(!Number.isFinite(ms))return null;
 // For day offsets keep the event's Cairo wall-clock time, including DST changes.
 if(minutes>=1440){const local=cairoDateTime(new Date(ms));const d=new Date(local+":00Z");d.setUTCDate(d.getUTCDate()-minutes/1440);return d.toISOString().slice(0,16);}
 return cairoDateTime(new Date(ms-minutes*60000));
}

export default function EventReminderDialog({event,onClose}){
 const dialog=useRef(null);
 const initial=cairoDateTime(new Date(Date.now()+3600000));
 const today=cairoDateTime().slice(0,10);
 const options=presets.map(([id,label,minutes])=>({id,label,local:presetDate(event.eventStartDate,minutes)}));
 const [date,setDate]=useState(initial.slice(0,10)),[time,setTime]=useState(initial.slice(11)),[repeat,setRepeat]=useState("once");
 const [selected,setSelected]=useState(null),[customOpen,setCustomOpen]=useState(false);
 const interacted=useRef(false);
 const [saved,setSaved]=useState(null),[hasEmail,setHasEmail]=useState(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(""),[picker,setPicker]=useState(null);
 const endpoint=`/next/api/events/${encodeURIComponent(event.id)}/reminder`;
 useEffect(()=>{
  const previous=document.activeElement;dialog.current?.showModal();let alive=true;
  fetch(endpoint,{cache:"no-store"}).then(async r=>{const data=await r.json();if(!r.ok||!data.ok)throw new Error(data.error||"Could not load reminder.");return data;})
  .then(data=>{if(!alive)return;setHasEmail(data.hasEmail);setSaved(data.reminder);
    if(!interacted.current&&data.reminder?.state==="active"){
      const local=String(data.reminder.local_at).replace(" ","T").slice(0,16);
      setDate(local.slice(0,10));setTime(local.slice(11,16));setRepeat(data.reminder.repeat_kind);
      const matching=data.reminder.repeat_kind==="once"?options.find(o=>o.local===local):null;
      setSelected(matching?.id||"custom");
    }
  })
  .catch(e=>alive&&setError(e.message)).finally(()=>alive&&setLoading(false));
  return()=>{alive=false;previous?.focus?.({preventScroll:true});};
 },[endpoint,event.eventStartDate]);
 const active=saved?.state==="active";
 const customBefore=useRef(null);
 const showCustom=()=>{
   interacted.current=true;
   customBefore.current={date,time,repeat};
   const preset=options.find(o=>o.id===selected);
   if(preset?.local){setDate(preset.local.slice(0,10));setTime(preset.local.slice(11));setRepeat("once");}
   setCustomOpen(true);setError("");
 };
 const leaveCustom=()=>{if(customBefore.current){setDate(customBefore.current.date);setTime(customBefore.current.time);setRepeat(customBefore.current.repeat);}setPicker(null);setCustomOpen(false);setError("");};
 const chosen=options.find(o=>o.id===selected);
 const canSave=customOpen||selected==="custom"||Boolean(chosen?.local&&chosen.local>cairoDateTime());
 async function change(method){
  if(loading||busy)return;
  const custom=customOpen||selected==="custom";
  const local=custom?`${date}T${time}`:chosen?.local;
  if(method==="POST"&&(!local||local<=cairoDateTime())){setError("Choose a future date and time.");return;}
  setBusy(true);setError("");
  try{const response=await fetch(endpoint,{method,headers:{"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify({localDateTime:local,repeat:custom?repeat:"once"})}:{})});const result=await response.json();if(!response.ok||!result.ok)throw new Error(result.error||"Could not save reminder.");onClose();}
  catch(e){setError(e.message);}finally{setBusy(false);}
 }
 return <dialog ref={dialog} data-event-reminder-sheet className="event-reminder-dialog reminder-v2 reminder-presets" aria-label="Personal reminder" onCancel={e=>{e.preventDefault();if(!busy){if(picker)setPicker(null);else if(customOpen)leaveCustom();else onClose();}}} onClick={e=>{if(e.target===e.currentTarget&&!busy)onClose();}}>
  <div className="reminder-v2-panel">
   <header className="reminder-v2-header">
    <span className="reminder-v2-bell" aria-hidden="true"><EventIcon name="bell"/></span>
    <h2>{customOpen?"Custom reminder":"Reminder"}</h2>
    {customOpen&&<button type="button" className="reminder-presets-back" aria-label="Back to options" disabled={busy} onClick={leaveCustom}><EventIcon name="chevron-left"/></button>}
    <button type="button" aria-label="Close reminder" disabled={busy} onClick={onClose}><EventIcon name="x"/></button>
   </header>
   {<form onSubmit={e=>{e.preventDefault();change("POST");}}>
    {customOpen&&picker==="date"?<CalendarPicker value={date} min={today} onChange={setDate} onBack={()=>setPicker(null)}/>:customOpen&&picker==="time"?<TimePicker value={time} onChange={setTime} onBack={()=>setPicker(null)}/>:<>
     {customOpen?<>
      <div className="reminder-v2-fields">
       <button type="button" className="reminder-v2-field" aria-label="Choose date" disabled={busy} onClick={()=>setPicker("date")}>
        <span className="reminder-v2-setting-icon"><EventIcon name="calendar"/></span><span className="reminder-v2-field-label">Date</span><strong>{dateFormat(date,{day:"numeric",month:"short",year:"numeric"})}</strong><EventIcon name="chevron-right"/>
       </button>
       <button type="button" className="reminder-v2-field" aria-label="Choose time" disabled={busy} onClick={()=>setPicker("time")}>
        <span className="reminder-v2-setting-icon"><EventIcon name="clock"/></span><span className="reminder-v2-field-label">Time</span><strong>{timeLabel(time)}</strong><EventIcon name="chevron-right"/>
       </button>
      </div>
      <fieldset className="reminder-v2-settings"><legend>Repeat</legend><div className="reminder-v2-repeat">{repeats.map(([v,label])=><button key={v} type="button" disabled={busy} aria-pressed={repeat===v} onClick={()=>setRepeat(v)}>{label}</button>)}</div></fieldset>
     </>:<>
      <div className="reminder-presets-list" role="group" aria-label="Reminder times">{options.map(o=><button key={o.id} type="button" className="reminder-presets-row" aria-pressed={selected===o.id} disabled={busy||!o.local||o.local<=cairoDateTime()} onClick={()=>{interacted.current=true;setSelected(o.id);setError("");}}>
       <span>{o.label}</span><span className="reminder-presets-check" aria-hidden="true">{selected===o.id&&<EventIcon name="check"/>}</span>
      </button>)}</div>
      <button type="button" className="reminder-presets-custom" disabled={busy} onClick={showCustom}>
       <span>Custom{selected==="custom"&&<small>{dateFormat(date,{day:"numeric",month:"short"})} · {timeLabel(time)}</small>}</span><EventIcon name="chevron-right"/>
      </button>
     </>}
     {hasEmail===false&&<p className="reminder-v2-error" role="alert">Add your email in Profile Settings.</p>}
     {error&&<p className="reminder-v2-error" role="alert">{error}</p>}
     <div className="reminder-v2-actions"><button type="button" disabled={busy} onClick={customOpen?leaveCustom:active?()=>change("DELETE"):onClose}>{customOpen?"Back":active?"Remove":"Cancel"}</button><button type="submit" disabled={busy||loading||hasEmail!==true||!canSave}>{busy?"Saving…":active?"Save changes":"Set reminder"}</button></div>
    </>}
   </form>}
  </div>
 </dialog>;
}

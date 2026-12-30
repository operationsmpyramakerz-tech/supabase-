"use client";

import {useEffect,useState} from "react";
import EventIcon from "./EventIcon";
import EventStaffingSheet from "./EventStaffingSheet";

export function useStationMembers({enabled,eventId,day}) {
  const endpoint=`/next/api/events/${encodeURIComponent(eventId)}/staffing`;
  const key=eventId+":"+day;
  const [version,reload]=useState(0);
  const [view,setView]=useState(null);
  useEffect(()=>{
    if(!enabled || !day) return;
    const controller=new AbortController();
    fetch(`${endpoint}?day=${encodeURIComponent(day)}&stationMembers=1`,{cache:"no-store",signal:controller.signal})
      .then(async response=>{
        const result=await response.json();
        if(!response.ok || !result.ok) throw new Error(result.error || "Could not load station members.");
        if(!controller.signal.aborted) setView({key,data:result});
      })
      .catch(error=>{if(!controller.signal.aborted) setView({key,error:error.message || "Could not load station members."});});
    return ()=>controller.abort();
  },[enabled,key,endpoint,day,version]);
  return {...(view?.key===key ? view : {}),refresh:()=>reload(v=>v+1),
    async save(componentId,memberIds,expectedMemberIds){
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        day,action:"station-members-save",payload:{componentId,memberIds,expectedMemberIds},
      })});
      const result=await response.json();
      if(!response.ok || !result.ok) throw new Error(result.error || "Could not save station members.");
      setView({key,data:result});
      reload(v=>v+1);
    }};
}

const roleLabel=row=>row.roleLabel || "Event team";
export default function EventStationMembers({project,projects,plan,canEdit}) {
  const [editing,setEditing]=useState(false);
  const [expected,setExpected]=useState([]);
  const [selected,setSelected]=useState([]);
  const [query,setQuery]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const componentId=project.componentId;
  const data=plan.data;
  const all=data?.assignments || [];
  const assigned=all.filter(row=>row.componentId===componentId);
  const candidates=data?.candidates || [];
  const eligibleIds=new Set(candidates.map(row=>row.memberId));
  const available=[...candidates,...assigned.filter(row=>!eligibleIds.has(row.memberId))];
  const show=available.filter(row=>`${row.name} ${roleLabel(row)}`.toLowerCase().includes(query.trim().toLowerCase()));
  const assignedTo=new Map(all.map(row=>[row.memberId,row.componentId]));
  const titleOf=id=>projects.find(row=>row.componentId===id)?.title || "Another station";
  const editable=canEdit && data?.editable && Boolean(componentId);
  function open(){
    const ids=assigned.map(row=>row.memberId);
    setExpected(ids);setSelected(ids);setQuery("");setError("");setEditing(true);
  }
  function close(){if(!busy)setEditing(false);}
  async function save(){
    if(busy || !editable)return;
    setBusy(true);setError("");
    try{await plan.save(componentId,selected,expected);setEditing(false);}
    catch(err){setError(err.message);}
    finally{setBusy(false);}
  }
  return <section className="event-station-sheet-panel event-station-members">
    <header><h4><EventIcon name="user"/> Assigned team ({assigned.length})</h4>
      {editable && <button type="button" className="event-station-members-add" aria-haspopup="dialog" onClick={open}><EventIcon name={assigned.length?"edit-3":"user-plus"}/> {assigned.length?"Edit team":"Assign team"}</button>}
    </header>
    {plan.error ? <p role="alert">{plan.error} <button type="button" onClick={plan.refresh}>Retry</button></p>
      : !data ? <p role="status">Loading team…</p> : !componentId ? <p>Station has no resource ID.</p>
      : !assigned.length ? <p>No team assigned.</p>
      : <ul className="event-station-member-list">{assigned.map(row=><li key={row.memberId}>
        <span className="event-station-member-icon"><EventIcon name="user"/></span><span><strong>{row.name}</strong><small>{roleLabel(row)}{!eligibleIds.has(row.memberId) ? " · Unavailable" : ""}</small></span>
      </li>)}</ul>}
    {editing && <EventStaffingSheet title="Assign team" icon="user-plus" busy={busy} onClose={close} closeLabel="Close assign team"
      footer={<><button type="button" disabled={busy} onClick={close}>Cancel</button><button type="button" className="event-staffing-primary" disabled={busy || !editable} onClick={save}>{busy?"Saving…":`Save (${selected.length})`}</button></>}>
      <section className="event-station-sheet-panel event-station-member-picker">
        <div className="event-station-member-search"><EventIcon name="search"/><input aria-label="Search accepted team members" type="search" placeholder="Search names or roles" value={query} onChange={e=>setQuery(e.target.value)}/></div>
        {error && <p role="alert">{error} <button type="button" disabled={busy} onClick={()=>{setEditing(false);plan.refresh();}}>Reload</button></p>}
        {!show.length && <p>{available.length?"No matching members.":"No accepted team members for this day."}</p>}
        <div className="event-station-member-options">
          {show.map(row=>{
            const checked=selected.includes(row.memberId);
            const elsewhere=assignedTo.has(row.memberId)&&assignedTo.get(row.memberId)!==componentId;
            // Retaining/removing an existing inactive member is allowed, selecting them again is not.
            const disabled=busy || elsewhere || (!eligibleIds.has(row.memberId)&&!checked);
            return <label className="event-station-member-option" key={row.memberId} data-disabled={disabled}>
              <span className="event-station-member-icon"><EventIcon name="user"/></span>
              <span><strong>{row.name}</strong><small>{roleLabel(row)}{elsewhere ? " · "+titleOf(assignedTo.get(row.memberId)) : !eligibleIds.has(row.memberId) ? " · Unavailable" : ""}</small></span>
              <input type="checkbox" aria-label={row.name} checked={checked} disabled={disabled} onChange={()=>setSelected(prev=>checked?prev.filter(id=>id!==row.memberId):[...prev,row.memberId])}/>
            </label>;
          })}
        </div>
      </section>
    </EventStaffingSheet>}
  </section>;
}

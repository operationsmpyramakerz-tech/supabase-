"use client";

import { useCallback,useEffect,useRef,useState } from "react";
import { dayInviteEmail } from "../../lib/event-day-invitation.mjs";
import EventIcon from "./EventIcon";
import EventStaffingSheet from "./EventStaffingSheet";
import styles from "./EventDayInvitations.module.css";

const responseInitials = name => String(name || "").trim().split(/\s+/u).slice(0, 2)
  .map(part => Array.from(part)[0] || "").join("").toLocaleUpperCase();
const responseTone = status => status === "Available" ? "green" : status === "Not available" ? "red"
  : status === "Awaiting reply" ? "amber" : "neutral";
const statusOf=row=>row.reply==="accepted" ? "Available" : row.reply==="declined" ? "Not available" :
  row.delivery==="sent" ? "Awaiting reply" : row.delivery==="not_sent" ? "Not sent" : "Delivery unconfirmed";
async function request(url,options) {
  const res=await fetch(url,{cache:"no-store",...options});
  const body=await res.json();
  if(!res.ok || !body.ok) throw new Error(body.error || "Could not process event invitations.");
  return body;
}

export default function EventDayInvitations({endpoint,day,onSending,role=null,legacyOnly=false}) {
  const url=`${endpoint}?day=${encodeURIComponent(day)}${role ? "&role="+encodeURIComponent(role) : ""}`;
  const [data,setData]=useState(null);
  const [directory,setDirectory]=useState(null);
  const [selection,setSelection]=useState(new Set());
  const [search,setSearch]=useState("");
  const [review,setReview]=useState(null);
  const [filter,setFilter]=useState("All responses");
  const [busy,setBusy]=useState(false);
  const [sending,setSending]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const mounted=useRef(false);
  const refresh=useCallback(async signal=>{
    try {
      const result=await request(url,{signal});
      if(mounted.current && !signal?.aborted) setData(result);
    } catch(e) { if(mounted.current && !signal?.aborted) setError(e.message); }
  },[url]);

  useEffect(()=>{
    mounted.current=true;
    const ctl=new AbortController();
    refresh(ctl.signal);
    return ()=>{mounted.current=false;ctl.abort();};
  },[refresh]);

  const available=directory?.recipients || [];
  const matches=available.filter(row=>(row.name+" "+row.email).toLowerCase().includes(search.trim().toLowerCase()));
  const selected=available.filter(row=>selection.has(row.id));
  const history=data?.history || [];
  const counts=Object.fromEntries(["Available","Not available","Awaiting reply","Delivery unconfirmed","Not sent"].map(status=>[
    status,history.filter(row=>statusOf(row)===status).length,
  ]));
  async function publish() {
    if(busy || sending || !data?.publication?.ready || data.publication.current) return;
    setBusy(true);setError("");setNotice("");
    try {
      const result=await request(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action:"publish",day,revision:data.publication.revision})});
      setNotice("Roles published in the Event Team agenda.");await refresh();
    } catch(e){setError(e.message);} finally{setBusy(false);}
  }
  async function choose() {
    setBusy(true); setNotice(""); setError("");
    try { setDirectory(await request(url+"&directory=1")); setSelection(new Set()); setSearch(""); }
    catch(e) { setError(e.message); }
    finally { setBusy(false); }
  }
  function toggle(id,checked) {
    setSelection(prev=>{const copy=new Set(prev); if(checked) copy.add(id); else copy.delete(id); return copy;});
  }
  async function send() {
    if(!review || sending) return;
    setSending(true); onSending(true); setError("");
    let sent=0,skipped=0,checked=0;
    try {
      for(const row of review.recipients) {
        if(!mounted.current) return;
        if(checked) await new Promise(r=>setTimeout(r,600));
        if(!mounted.current) return;
        setNotice(`Sending… ${checked} of ${review.recipients.length} checked. Keep this page open.`);
        const result=await request(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({day,role,memberId:row.id,email:row.email,revision:review.revision})});
        checked++;
        if(result.delivery==="sent") sent++;
        else if(result.delivery==="skipped") skipped++;
        else throw new Error("The last send could not be recorded. Check Responses before trying again.");
      }
    } catch(e) { if(mounted.current) setError(e.message); }
    finally {
      if(mounted.current) {
        setNotice(`${sent} sent${skipped ? ` · ${skipped} already invited` : ""} · ${review.recipients.length - checked} not confirmed in this send.`);
        setReview(null); setDirectory(null); setSelection(new Set()); setSending(false); onSending(false);
        await refresh();
      }
    }
  }

  function closeRecipients() {
    if(sending) return;
    setReview(null);setDirectory(null);setSelection(new Set());setSearch("");setError("");
  }
  if(legacyOnly && (!data || !history.length)) return null;
  return <>
    {!legacyOnly && <div className={styles.inviteCard}>
      {data?.canPublish && <section className={styles.invites} aria-label="Publish roles" style={{marginBottom:12}}>
        <button className={styles.publishRoles} type="button" data-published={data.publication?.current===true} disabled={busy||sending||!data.publication?.ready||data.publication?.current} onClick={publish}>
          <EventIcon name={data.publication?.current?"check-circle":"share"}/><span>{data.publication?.current?"Published":data.publication?.published?"Publish changes":"Publish"}</span>
        </button>
      </section>}
      <section className={styles.invites} aria-label="Event invitations">
        <div className={styles.inviteHeading}>
          <span className={styles.inviteIcon}><EventIcon name="mail"/></span>
          <div><h4>Invitations</h4><small>{history.filter(row=>row.email_invitation).length} invited</small></div>
        </div>
        {data?.canSend && <button className={styles.chooseRecipients} type="button" aria-haspopup="dialog" disabled={busy || sending || Boolean(directory)} onClick={choose}>
          <EventIcon name="user-plus"/><span>{busy ? "Loading team…" : "Choose recipients"}</span><EventIcon name="chevron-right"/>
        </button>}
        {!directory && error && <p className="event-staffing-error" role="alert">{error}</p>}
        {!directory && notice && <p role="status">{notice}</p>}
      </section>
    </div>}
    {directory && !legacyOnly && <EventStaffingSheet
      title={review?"Review invitations":"Choose recipients"} icon={review?"mail":"user-plus"} busy={sending}
      closeLabel="Close recipients" onClose={closeRecipients} compact
      footer={review ? <>
        <button type="button" disabled={sending} onClick={()=>setReview(null)}>Back</button>
        <button type="button" disabled={sending} className="event-staffing-primary" onClick={send}>
          {sending ? "Sending…" : `Send ${review.recipients.length} email${review.recipients.length!==1 ? "s" : ""}`}
        </button>
      </> : <>
        <button type="button" onClick={closeRecipients}>Cancel</button>
        <button type="button" className="event-staffing-primary" disabled={!selected.length}
          onClick={()=>{setError("");setReview({recipients:selected,details:directory.details,revision:directory.revision});}}>Review{selected.length ? " ("+selected.length+")" : ""}</button>
      </>}>
      {!review ? <div className={styles.recipientContent}>
        <div className={styles.selectionSummary}>
          <span className={styles.selectionCount}><strong>{selected.length}</strong><small>Selected</small></span>
          <span className={styles.eligibleCount}><strong>{available.length}</strong><small>Eligible members</small></span>
        </div>
        <label className={styles.recipientSearch}><EventIcon name="search"/><input type="search" aria-label="Search eligible members" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search name or email"/></label>
        <div className={styles.selectActions}>
          <button type="button" disabled={!available.length || selected.length===available.length} onClick={()=>setSelection(new Set(available.map(x=>x.id)))}><EventIcon name="check-circle"/>Select all eligible ({available.length})</button>
          <button type="button" disabled={!selection.size} onClick={()=>setSelection(new Set())}>Clear selection</button>
        </div>
        <ul className={styles.recipientList} aria-label="Eligible recipients">
          {matches.map(row=><li key={row.id}><label className={styles.recipient} data-selected={selection.has(row.id)}>
            <span className={styles.recipientAvatar} aria-hidden="true">{responseInitials(row.name) || "?"}</span>
            <span className={styles.recipientIdentity}><strong>{row.name}</strong><small>{row.email}</small></span>
            <input type="checkbox" checked={selection.has(row.id)} onChange={e=>toggle(row.id,e.target.checked)}/>
          </label></li>)}
        </ul>
        {!matches.length && <p className={styles.empty}>No matching eligible members.</p>}
      </div> : <div className={styles.review} aria-label="Review email invitations">
        <h5>{review.recipients.length} email{review.recipients.length!==1 ? "s" : ""}</h5>
        {(()=>{
          const draft=dayInviteEmail(review.details,{email:"",name:"Event Team member"},"[Event Team sign-in link]");
          return <><strong>{draft.subject}</strong><p className={styles.preview}>{draft.text}</p></>;
        })()}
        <details open={review.recipients.length<=5}><summary>Recipients ({review.recipients.length})</summary>
          <ul className={styles.list}>{review.recipients.map(row=><li key={row.id}>{row.name} · {row.email}</li>)}</ul>
        </details>
      </div>}
      {error && <p className="event-staffing-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </EventStaffingSheet>}
    <section className={styles.card} aria-label="Invitation responses">
      <div className={styles.heading}><h4 className={styles.responseTitle}><EventIcon name="clipboard"/>{legacyOnly?"Role responses":"Responses"}</h4>
        <button type="button" disabled={sending} onClick={()=>{setError("");refresh();}} aria-label="Refresh responses" title="Refresh responses" className={styles.refresh}><EventIcon name="refresh-cw" /></button></div>
      {data ? <>
        <dl className={styles.counts}>{Object.entries(counts).slice(0,3).map(([status,n])=><div key={status} data-tone={responseTone(status)}><dt><EventIcon name={status==="Available"?"check-circle":status==="Not available"?"x-circle":"clock"}/>{status}</dt><dd>{n}</dd></div>)}</dl>
        {Boolean(counts["Delivery unconfirmed"] || counts["Not sent"]) && <p>{counts["Delivery unconfirmed"]} delivery unconfirmed · {counts["Not sent"]} not sent</p>}
        {history.length ? <>
          <select aria-label="Show responses" value={filter} onChange={e=>setFilter(e.target.value)}>
            {["All responses",...Object.keys(counts)].map(status=><option key={status}>{status}</option>)}
          </select>
          <ul className={styles.list} aria-label="Responses by member">
            {history.filter(row=>filter==="All responses" || statusOf(row)===filter)
              .map(row => {
                const status = statusOf(row);
                return <li className={styles.response} key={row.member_id}>
                  <span className={styles.avatar} aria-hidden="true">{responseInitials(row.recipient_name) || "?"}</span>
                  <strong>{row.recipient_name}{!role && row.role_label && <small style={{display:"block",fontWeight:400}}>{row.role_label}</small>}</strong>
                  <span className={styles.badge} data-tone={responseTone(status)}>{status}</span>
                </li>;
              })}
          </ul>
        </> : <p>No invitations yet.</p>}
      </> : !error && <p role="status">Loading responses…</p>}
    </section>
  </>;
}

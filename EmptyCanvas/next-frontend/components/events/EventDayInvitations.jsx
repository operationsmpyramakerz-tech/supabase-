"use client";

import { useCallback,useEffect,useRef,useState } from "react";
import { dayInviteEmail } from "../../lib/event-day-invitation.mjs";
import EventIcon from "./EventIcon";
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

  if(legacyOnly && (!data || !history.length)) return null;
  return <>
    {!legacyOnly && <div className="event-staffing-actions-card">
      <section className={styles.invites} aria-label="Event invitations">
        <header className={styles.heading}>
          <h4 className="event-staffing-row-title"><EventIcon name="mail" />Invitations</h4>
          {data?.canSend && !directory && <button className="event-staffing-accent" type="button" disabled={busy} onClick={choose}>{busy ? "Loading team…" : "Choose recipients"}</button>}
        </header>
        {error && <p className="event-staffing-error" role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {directory && !review && <>
          <label>Search eligible members<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Name or email"/></label>
          <div className={styles.actions}>
            <button type="button" disabled={!available.length} onClick={()=>setSelection(new Set(available.map(x=>x.id)))}>Select all eligible ({available.length})</button>
            <button type="button" disabled={!selection.size} onClick={()=>setSelection(new Set())}>Clear selection</button>
          </div>
          <ul className={styles.list} aria-label="Eligible recipients">
            {matches.map(row=><li key={row.id}><label className={styles.person}>
              <input type="checkbox" checked={selection.has(row.id)} onChange={e=>toggle(row.id,e.target.checked)}/>
              <span><strong>{row.name}</strong><small>{row.email}</small></span>
            </label></li>)}
          </ul>
          {!matches.length && <p>No matching eligible members.</p>}
          <div className={styles.actions}><button type="button" onClick={()=>setDirectory(null)}>Cancel</button>
            <button type="button" className="event-staffing-primary" disabled={!selected.length}
              onClick={()=>{setError("");setReview({recipients:selected,details:directory.details,revision:directory.revision});}}>Review {selected.length || ""} invitation{selected.length!==1 ? "s" : ""}</button></div>
        </>}
        {review && <div className={styles.review} aria-label="Review email invitations">
          <h5>Review {review.recipients.length} email{review.recipients.length!==1 ? "s" : ""}</h5>
          {(()=>{
            const draft=dayInviteEmail(review.details,{email:"",name:"Event Team member"},"[Personal invitation link]");
            return <><strong>{draft.subject}</strong><p className={styles.preview}>{draft.text}</p></>;
          })()}
          <details open={review.recipients.length<=5}><summary>Recipients ({review.recipients.length})</summary>
            <ul className={styles.list}>{review.recipients.map(row=><li key={row.id}>{row.name} · {row.email}</li>)}</ul>
          </details>
          <div className={styles.actions}>
            <button type="button" disabled={sending} onClick={()=>setReview(null)}>Back</button>
            <button type="button" disabled={sending} className="event-staffing-primary" onClick={send}>
              {sending ? "Sending…" : `Send ${review.recipients.length} email${review.recipients.length!==1 ? "s" : ""}`}
            </button>
          </div>
        </div>}
      </section>
    </div>}
    <section className={styles.card} aria-label="Invitation responses">
      <div className={styles.heading}><h4>{legacyOnly?"Existing day invitations":"Responses"}</h4>
        <button type="button" disabled={sending} onClick={()=>{setError("");refresh();}} aria-label="Refresh responses" title="Refresh responses" className={styles.refresh}><EventIcon name="refresh-cw" /></button></div>
      {data ? <>
        <dl className={styles.counts}>{Object.entries(counts).slice(0,3).map(([status,n])=><div key={status} data-tone={responseTone(status)}><dt>{status}</dt><dd>{n}</dd></div>)}</dl>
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
                  <strong>{row.recipient_name}</strong>
                  <span className={styles.badge} data-tone={responseTone(status)}>{status}</span>
                </li>;
              })}
          </ul>
        </> : <p>No invitations yet.</p>}
      </> : !error && <p role="status">Loading responses…</p>}
    </section>
  </>;
}

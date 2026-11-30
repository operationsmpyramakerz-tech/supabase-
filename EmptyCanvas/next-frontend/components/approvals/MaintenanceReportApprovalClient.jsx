"use client";
import {useEffect,useState} from "react";
import styles from "./OrderSignPanel.module.css";
import {MAINTENANCE_REPORT_APPROVAL_API} from "../../lib/maintenance-report-approval-policy.mjs";
const status={pending:"Pending approval",approved:"Approved",returned:"Returned for revision",rejected:"Rejected",reapproval_required:"Re-approval required",superseded:"Superseded"};
const stage={signed:"Signed",pending:"Your turn / Ready",waiting:"Waiting",returned:"Returned",rejected:"Rejected",closed:"Closed"};
async function json(url,options={}){
 const res=await fetch(url,{credentials:"include",cache:"no-store",...options});
 const body=await res.json().catch(()=>({}));
 if(!res.ok||body.ok!==true)throw new Error(body.error||"Approval service unavailable.");
 return body;
}
export default function MaintenanceReportApprovalClient({number}){
 const [data,setData]=useState(null),[error,setError]=useState(""),[actionError,setActionError]=useState(""),[reload,setReload]=useState(0);
 const [choice,setChoice]=useState(""),[reason,setReason]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[signature,setSignature]=useState(null);
 const [reviewed,setReviewed]=useState(false);
 useEffect(()=>{
  const controller=new AbortController();
  setData(null);setError("");setActionError("");setChoice("");setConfirmed(false);setReason("");setSignature(null);setReviewed(false);
  json(MAINTENANCE_REPORT_APPROVAL_API+"?number="+number,{signal:controller.signal}).then(body=>{if(!controller.signal.aborted)setData(body);})
   .catch(err=>{if(!controller.signal.aborted)setError(err.message);});
  return ()=>controller.abort();
 },[number,reload]);
 useEffect(()=>{
  if(choice!=="approve"||!data?.signatureVersion)return;
  const controller=new AbortController();
  json("/next/api/account/signature?preview=1",{signal:controller.signal}).then(body=>{
   if(controller.signal.aborted)return;
   if(body.signature?.version!==data.signatureVersion||!body.signature?.image)throw new Error("Your signature has changed. Refresh before signing.");
   setSignature(body.signature);
  }).catch(err=>{if(!controller.signal.aborted)setActionError(err.message);});
  return ()=>controller.abort();
 },[choice,data?.signatureVersion]);
 const r=data?.request;
 const download=kind=>MAINTENANCE_REPORT_APPROVAL_API+"?"+new URLSearchParams({number,download:kind,revision:data.currentRevision});
 async function reviewPdf(){
  if(!data||busy)return;
  setBusy(true);setActionError("");setReviewed(false);setConfirmed(false);
  try{
   const res=await fetch(download("preview"),{credentials:"include",cache:"no-store"});
   if(!res.ok||!res.headers.get("content-type")?.includes("application/pdf")){
    const failure=await res.json().catch(()=>({}));
    throw new Error(failure.error||"Unable to download the saved maintenance report. Refresh and try again.");
   }
   const blob=await res.blob(),url=URL.createObjectURL(blob);
   const link=document.createElement("a");link.href=url;link.download="Maintenance-Report-ORD-"+number+"-review.pdf";
   document.body.appendChild(link);link.click();link.remove();
   setTimeout(()=>URL.revokeObjectURL(url),60000);
   setReviewed(true);
  }catch(err){setActionError(err.message);}finally{setBusy(false);}
 }
 function select(next){setChoice(next);setReason("");setConfirmed(false);setSignature(null);setActionError("");}
 async function submit(){
  if(!data||busy||!choice||!reviewed||!confirmed)return;
  if(choice==="approve"&&signature?.version!==data.signatureVersion)return;
  if(["return","reject"].includes(choice)&&!reason.trim())return;
  setBusy(true);setActionError("");
  try{
   await json(MAINTENANCE_REPORT_APPROVAL_API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
    number,operation:choice==="submit"?"submit":"decide",id:r?.id??null,revision:data.currentRevision,confirmed:true,
    ...(choice==="submit"?{}:{decision:choice,...(choice==="approve"?{signature:signature.version}:{reason:reason.trim()})}),
   })});
   setReload(n=>n+1);
  }catch(err){setActionError(err.message);}finally{setBusy(false);}
 }
 return <div style={{maxWidth:780,margin:"12px auto 120px",padding:"0 12px"}}>
  <section className={styles.root} aria-label="Electronic Maintenance Report Approval">
   <div className={styles.heading}><span className={styles.icon} aria-hidden="true">✓</span><div><strong>Maintenance Report Approval</strong><small>ORD-{number} · Pilot</small></div><button type="button" className={styles.refresh} aria-label="Refresh approval" disabled={busy} onClick={()=>setReload(n=>n+1)}>↻</button></div>
   <p className={styles.muted}>Review and sign the saved technical report. This does not close the order, replace technician / machine owner signatures or approve costs. Live catalogue prices are excluded. Ordinary maintenance logs, uploads and PDF downloads remain unchanged.</p>
   {error?<p className={styles.error} role="alert">{error}</p>:!data?<p className={styles.muted} role="status">Loading saved report…</p>:<>
    <div className={styles.summary}><strong>{data.reportTitle}</strong><span>{r?status[r.status]||r.status:"Not submitted"}</span></div>
    <p className={styles.muted}>Saved version: <code>{data.currentRevision.slice(0,12)}</code></p>
    {!data.fresh&&<p className={styles.error} role="alert">The saved report needs to be completed for every component. Save the missing technical logs before approving.</p>}
    <div className={styles.actions}>{data.fresh&&<button type="button" disabled={busy} onClick={reviewPdf}>Review saved report (PDF)</button>}{r?.verifiedCurrentApproval&&<a href={download("certificate")}>Download approved PDF</a>}</div>
    {r&&<>
     <div className={styles.summary}><strong data-status={r.status}>{status[r.status]||r.status}</strong><span>{r.approvedCount}/{r.requiredCount} signed · Cycle {r.cycle}</span></div>
     <div className={styles.track}><span style={{width:Math.min(100,100*r.approvedCount/Math.max(1,r.requiredCount))+"%"}}/></div>
     <ul className={styles.stages}>{r.assignments.map(s=><li key={s.ordinal}><span>{s.ordinal}. {s.label||"Approver"}</span><strong>{stage[s.stageStatus]||s.stageStatus}</strong></li>)}</ul>
     {r.decisions.map(d=><div className={styles.reason} key={d.id}><strong>{d.actorName} · {d.decision}</strong>{d.reason&&<p dir="auto">{d.reason}</p>}<p>{new Date(d.decidedAt).toLocaleString("en-GB",{timeZone:"Africa/Cairo"})}</p></div>)}
    </>}
    {!data.ruleEnabled&&<p className={styles.reason}>The Maintenance completion signature rule is disabled. Enable Maintenance completion in Signature &amp; Approval Settings to start the pilot. No order status is changed automatically.</p>}
    {(data.canSubmit||data.canAct)&&!reviewed&&<p className={styles.muted}>Open the exact saved PDF above before confirming any action.</p>}
    {!choice&&data.canSubmit&&<button type="button" className={styles.primary} disabled={!reviewed||busy} onClick={()=>select("submit")}>{r?"Resubmit updated report":"Submit for approval"}</button>}
    {!choice&&data.canAct&&<div className={styles.actions}>
     <button type="button" className={styles.primary} disabled={!reviewed||!data.signatureVersion||busy} onClick={()=>select("approve")}>Sign &amp; Approve</button>
     <button type="button" disabled={!reviewed||busy} onClick={()=>select("return")}>Return for revision</button>
     <button type="button" className={styles.danger} disabled={!reviewed||busy} onClick={()=>select("reject")}>Reject</button>
    </div>}
    {data.canAct&&!data.signatureVersion&&<p className={styles.reason}>Register your personal signature in <a href="/next/account">User Profile</a>, then refresh.</p>}
    {choice&&<div className={styles.confirm}><strong>{choice==="approve"?"Confirm your signed approval":choice==="submit"?"Confirm submission":choice==="return"?"Return for revision":"Reject report"}</strong>
     {choice==="approve"&&(signature?<div className={styles.signature}><img src={signature.image} alt="Your registered signature"/></div>:<p role="status">Loading your signature…</p>)}
     {["return","reject"].includes(choice)&&<label>Reason<textarea rows={3} maxLength={2000} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>}
     <label className={styles.checkbox}><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/><span>I reviewed this exact saved maintenance report version and confirm {choice==="approve"?"use of my registered signature":"this action"}.</span></label>
     <div className={styles.actions}><button type="button" disabled={busy} onClick={()=>select("")}>Cancel</button><button type="button" className={choice==="reject"?styles.danger:styles.primary} disabled={busy||!confirmed||(choice==="approve"&&!signature)||(["return","reject"].includes(choice)&&!reason.trim())} onClick={submit}>{busy?"Saving…":"Confirm"}</button></div>
    </div>}
    {actionError&&<p className={styles.error} role="alert">{actionError}</p>}
   </>}
   <a href="/next/maintenance-orders">Back to Maintenance Orders</a>
  </section>
 </div>;
}

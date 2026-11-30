"use client";
import {useEffect,useState} from "react";
import styles from "./OrderSignPanel.module.css";
import {STAGE_APPROVAL_API} from "../../lib/preparing-stage-approval-policy.mjs";
const status={pending:"Pending approval",approved:"Approved",returned:"Returned for revision",rejected:"Rejected",reapproval_required:"Re-approval required",superseded:"Superseded"};
const stage={signed:"Signed",pending:"Your turn / Ready",waiting:"Waiting",returned:"Returned",rejected:"Rejected",closed:"Closed"};
async function json(url,options={}){
 const res=await fetch(url,{credentials:"include",cache:"no-store",...options});
 const body=await res.json().catch(()=>({}));
 if(!res.ok||body.ok!==true)throw new Error(body.error||"Approval service unavailable.");
 return body;
}
export default function PreparingStageApprovalClient({projectId,stageKey}){
 const [data,setData]=useState(null),[error,setError]=useState(""),[actionError,setActionError]=useState(""),[reload,setReload]=useState(0);
 const [choice,setChoice]=useState(""),[reason,setReason]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[signature,setSignature]=useState(null);
 const [reviewed,setReviewed]=useState(false),[evidence,setEvidence]=useState([]);
 useEffect(()=>{
  const controller=new AbortController();
  setData(null);setError("");setActionError("");setChoice("");setConfirmed(false);setReason("");setSignature(null);setReviewed(false);setEvidence([]);
  json(STAGE_APPROVAL_API+"?"+new URLSearchParams({projectId,stage:stageKey}),{signal:controller.signal}).then(body=>{if(!controller.signal.aborted)setData(body);})
   .catch(err=>{if(!controller.signal.aborted)setError(err.message);});
  return ()=>controller.abort();
 },[projectId,stageKey,reload]);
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
 const download=(kind,index)=>STAGE_APPROVAL_API+"?"+new URLSearchParams({projectId,stage:stageKey,download:kind,revision:data.currentRevision,...(index==null?{}:{index})});
 const allReviewed=reviewed&&data?.document.documents.every(d=>evidence.includes(d.index));
 async function reviewFile(kind,index){
  if(!data||busy)return;
  setBusy(true);setActionError("");setConfirmed(false);
  if(kind==="preview")setReviewed(false);
  else setEvidence(list=>list.filter(n=>n!==index));
  try{
   const res=await fetch(download(kind,index),{credentials:"include",cache:"no-store"});
   const file=kind==="evidence"?data.document.documents[index]:null;
   const mime=file?.mime||"application/pdf";
   if(!res.ok||res.headers.get("content-type")?.split(";")[0]!==mime){
    const failure=await res.json().catch(()=>({}));
    throw new Error(failure.error||"Unable to download this saved version. Refresh and try again.");
   }
   const blob=await res.blob(),url=URL.createObjectURL(blob);
   const link=document.createElement("a");link.href=url;link.download=file?.name||"Stage-Closure-"+stageKey+"-review.pdf";
   document.body.appendChild(link);link.click();link.remove();
   setTimeout(()=>URL.revokeObjectURL(url),60000);
   if(kind==="preview")setReviewed(true);else setEvidence(list=>[...new Set([...list,index])]);
  }catch(err){setActionError(err.message);}finally{setBusy(false);}
 }
 function select(next){setChoice(next);setReason("");setConfirmed(false);setSignature(null);setActionError("");}
 async function submit(){
  if(!data||busy||!choice||!allReviewed||!confirmed)return;
  if(choice==="approve"&&signature?.version!==data.signatureVersion)return;
  if(["return","reject"].includes(choice)&&!reason.trim())return;
  setBusy(true);setActionError("");
  try{
   await json(STAGE_APPROVAL_API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
    projectId,stage:stageKey,operation:choice==="submit"?"submit":"decide",id:r?.id??null,revision:data.currentRevision,confirmed:true,
    ...(choice==="submit"?{}:{decision:choice,...(choice==="approve"?{signature:signature.version}:{reason:reason.trim()})}),
   })});
   setReload(n=>n+1);
  }catch(err){setActionError(err.message);}finally{setBusy(false);}
 }
 return <div style={{maxWidth:780,margin:"12px auto 120px",padding:"0 12px"}}>
  <section className={styles.root} aria-label="Electronic Project Stage Approval">
   <div className={styles.heading}><span className={styles.icon} aria-hidden="true">✓</span><div><strong>Project Stage Approval</strong><small>Saved stage closure · Pilot</small></div><button type="button" className={styles.refresh} aria-label="Refresh approval" disabled={busy} onClick={()=>setReload(n=>n+1)}>↻</button></div>
   <p className={styles.muted}>Review the saved closure record and every uploaded file. Electronic approval is recorded separately; it does not close or reopen the stage, replace paper signatures, modify files or change the project workflow.</p>
   {error?<p className={styles.error} role="alert">{error}</p>:!data?<p className={styles.muted} role="status">Loading saved closure…</p>:<>
    <div className={styles.summary}><strong>{data.document.projectName} · {data.document.stageLabel}</strong><span>{r?status[r.status]||r.status:"Not submitted"}</span></div>
    <p className={styles.muted}>Saved version: <code>{data.currentRevision.slice(0,12)}</code></p>
    <p className={styles.muted}>Closed by <strong>{data.document.closedBy}</strong> · {new Date(data.document.closedAt).toLocaleString("en-GB",{timeZone:"Africa/Cairo"})}</p>
    <div className={styles.actions}><button type="button" disabled={busy} onClick={()=>reviewFile("preview")}>{reviewed?"✓ Review closure record (PDF)":"Review closure record (PDF)"}</button>{r?.verifiedCurrentApproval&&<a href={download("certificate")}>Download approved PDF</a>}</div>
    <div className={styles.summary}><strong>Saved closure evidence</strong><span>{evidence.length}/{data.document.documents.length} downloaded</span></div>
    <ul className={styles.stages}>{data.document.documents.map(file=><li key={file.index}><span style={{overflowWrap:"anywhere",minWidth:0}}>{file.index+1}. {file.name}<small style={{display:"block"}}>{Math.ceil(file.size/1024)} KB</small></span><button type="button" disabled={busy} onClick={()=>reviewFile("evidence",file.index)}>{evidence.includes(file.index)?"✓ Open again":"Download"}</button></li>)}</ul>
    {r&&<>
     <div className={styles.summary}><strong data-status={r.status}>{status[r.status]||r.status}</strong><span>{r.approvedCount}/{r.requiredCount} signed · Cycle {r.cycle}</span></div>
     <div className={styles.track}><span style={{width:Math.min(100,100*r.approvedCount/Math.max(1,r.requiredCount))+"%"}}/></div>
     <ul className={styles.stages}>{r.assignments.map(s=><li key={s.ordinal}><span>{s.ordinal}. {s.label||"Approver"}</span><strong>{stage[s.stageStatus]||s.stageStatus}</strong></li>)}</ul>
     {r.decisions.map(d=><div className={styles.reason} key={d.id}><strong>{d.actorName} · {d.decision}</strong>{d.reason&&<p dir="auto">{d.reason}</p>}<p>{new Date(d.decidedAt).toLocaleString("en-GB",{timeZone:"Africa/Cairo"})}</p></div>)}
    </>}
    {!data.ruleEnabled&&<p className={styles.reason}>The Stage closing signature rule is disabled. Enable Stage closing in Signature &amp; Approval Settings to start the pilot. Existing stage closure is unaffected.</p>}
    {(data.canSubmit||data.canAct)&&!allReviewed&&<p className={styles.muted}>Download the exact closure PDF and all saved evidence files, then review them before confirming any action.</p>}
    {!choice&&data.canSubmit&&<button type="button" className={styles.primary} disabled={!allReviewed||busy} onClick={()=>select("submit")}>{r?"Resubmit closure record":"Submit for approval"}</button>}
    {!choice&&data.canAct&&<div className={styles.actions}>
     <button type="button" className={styles.primary} disabled={!allReviewed||!data.signatureVersion||busy} onClick={()=>select("approve")}>Sign &amp; Approve</button>
     <button type="button" disabled={!allReviewed||busy} onClick={()=>select("return")}>Return for revision</button>
     <button type="button" className={styles.danger} disabled={!allReviewed||busy} onClick={()=>select("reject")}>Reject</button>
    </div>}
    {data.canAct&&!data.signatureVersion&&<p className={styles.reason}>Register your personal signature in <a href="/next/account">User Profile</a>, then refresh.</p>}
    {choice&&<div className={styles.confirm}><strong>{choice==="approve"?"Confirm your signed approval":choice==="submit"?"Confirm submission":choice==="return"?"Return for revision":"Reject electronic approval"}</strong>
     {choice==="approve"&&(signature?<div className={styles.signature}><img src={signature.image} alt="Your registered signature"/></div>:<p role="status">Loading your signature…</p>)}
     {["return","reject"].includes(choice)&&<label>Reason<textarea rows={3} maxLength={2000} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>}
     <label className={styles.checkbox}><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/><span>I reviewed this exact saved stage closure and all its evidence and confirm {choice==="approve"?"use of my registered signature":"this action"}.</span></label>
     <div className={styles.actions}><button type="button" disabled={busy} onClick={()=>select("")}>Cancel</button><button type="button" className={choice==="reject"?styles.danger:styles.primary} disabled={busy||!allReviewed||!confirmed||(choice==="approve"&&!signature)||(["return","reject"].includes(choice)&&!reason.trim())} onClick={submit}>{busy?"Saving…":"Confirm"}</button></div>
    </div>}
    {actionError&&<p className={styles.error} role="alert">{actionError}</p>}
   </>}
   <a href="/next/projects-preparing">Back to Projects Preparing</a>
  </section>
 </div>;
}

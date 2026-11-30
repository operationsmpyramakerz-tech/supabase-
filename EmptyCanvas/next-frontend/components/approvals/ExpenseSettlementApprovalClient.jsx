"use client";
import {useEffect,useState} from "react";
import styles from "./OrderSignPanel.module.css";
import {SETTLEMENT_APPROVAL_API} from "../../lib/expense-settlement-approval-policy.mjs";
const status={pending:"Pending approval",approved:"Approved",returned:"Returned for revision",rejected:"Rejected",reapproval_required:"Re-approval required",superseded:"Superseded"};
const stage={signed:"Signed",pending:"Your turn / Ready",waiting:"Waiting",returned:"Returned",rejected:"Rejected",closed:"Closed"};
async function json(url,options={}){
 const res=await fetch(url,{credentials:"include",cache:"no-store",...options});
 const body=await res.json().catch(()=>({}));
 if(!res.ok||body.ok!==true)throw new Error(body.error||"Approval service unavailable.");
 return body;
}
export default function ExpenseSettlementApprovalClient({expenseId,ownAccess}){
 const [data,setData]=useState(null),[error,setError]=useState(""),[actionError,setActionError]=useState(""),[reload,setReload]=useState(0);
 const [choice,setChoice]=useState(""),[reason,setReason]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[signature,setSignature]=useState(null);
 const [reviewed,setReviewed]=useState(false),[evidence,setEvidence]=useState([]);
 useEffect(()=>{
  const controller=new AbortController();
  setData(null);setError("");setActionError("");setChoice("");setConfirmed(false);setReason("");setSignature(null);setReviewed(false);setEvidence([]);
  json(SETTLEMENT_APPROVAL_API+"?"+new URLSearchParams({expenseId}),{signal:controller.signal}).then(body=>{if(!controller.signal.aborted)setData(body);})
   .catch(err=>{if(!controller.signal.aborted)setError(err.message);});
  return ()=>controller.abort();
 },[expenseId,reload]);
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
 const download=(kind,index)=>SETTLEMENT_APPROVAL_API+"?"+new URLSearchParams({expenseId,download:kind,revision:data.currentRevision,...(index==null?{}:{index})});
 const allReviewed=reviewed&&data?.document.documents.every(d=>evidence.includes(d.index));
 async function reviewFile(){
  if(!data||busy)return;
  setBusy(true);setActionError("");setConfirmed(false);setReviewed(false);
  try{
   const res=await fetch(download("preview"),{credentials:"include",cache:"no-store"});
   if(!res.ok||res.headers.get("content-type")?.split(";")[0]!=="application/pdf"){
    const failure=await res.json().catch(()=>({}));
    throw new Error(failure.error||"Unable to download this saved version. Refresh and try again.");
   }
   const blob=await res.blob(),url=URL.createObjectURL(blob);
   const link=document.createElement("a");link.href=url;link.download="Expense-Settlement-review.pdf";
   document.body.appendChild(link);link.click();link.remove();
   setTimeout(()=>URL.revokeObjectURL(url),60000);setReviewed(true);
  }catch(err){setActionError(err.message);}finally{setBusy(false);}
 }
 function select(next){setChoice(next);setReason("");setConfirmed(false);setSignature(null);setActionError("");}
 async function submit(){
  if(!data||busy||!choice||!allReviewed||!confirmed)return;
  if(choice==="approve"&&signature?.version!==data.signatureVersion)return;
  if(["return","reject"].includes(choice)&&!reason.trim())return;
  setBusy(true);setActionError("");
  try{
   await json(SETTLEMENT_APPROVAL_API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
    expenseId,operation:choice==="submit"?"submit":"decide",id:r?.id??null,revision:data.currentRevision,confirmed:true,
    ...(choice==="submit"?{}:{decision:choice,...(choice==="approve"?{signature:signature.version}:{reason:reason.trim()})}),
   })});
   setReload(n=>n+1);
  }catch(err){setActionError(err.message);}finally{setBusy(false);}
 }
 return <div style={{maxWidth:780,margin:"12px auto 120px",padding:"0 12px"}}>
  <section className={styles.root} aria-label="Electronic Expense Settlement Approval">
   <div className={styles.heading}><span className={styles.icon} aria-hidden="true">✓</span><div><strong>Expense Settlement Approval</strong><small>Saved account settlement · Pilot</small></div><button type="button" className={styles.refresh} aria-label="Refresh approval" disabled={busy} onClick={()=>setReload(n=>n+1)}>↻</button></div>
   <p className={styles.muted}>Review the saved settlement and its original evidence. This pilot does not create another transaction, change the balance or certify the full expense ledger.</p>
   {error?<p className={styles.error} role="alert">{error}</p>:!data?<p className={styles.muted} role="status">Loading saved settlement…</p>:<>
    <div className={styles.summary}><strong>{data.document.memberName} · {data.document.date}</strong><span>{r?status[r.status]||r.status:"Not submitted"}</span></div>
    <p className={styles.muted}>Saved version: <code>{data.currentRevision.slice(0,12)}</code></p>
    <p className={styles.muted}>Settled by <strong>{data.document.settledBy}</strong> · {new Date(data.document.createdAt).toLocaleString("en-GB",{timeZone:"Africa/Cairo"})}</p>
    <ul className={styles.stages}>{[["Payment method",data.document.fundsType],["Recipient",data.document.recipient],["Cash In","EGP "+data.document.cashIn],["Cash Out","EGP "+data.document.cashOut],["Receipt",data.document.receipt||"See transfer evidence"]].map(([name,value])=><li key={name}><span>{name}</span><strong style={{overflowWrap:"anywhere",minWidth:0}} dir="auto">{value}</strong></li>)}</ul>
    <div className={styles.actions}><button type="button" disabled={busy} onClick={reviewFile}>{reviewed?"✓ Review settlement record (PDF)":"Review settlement record (PDF)"}</button>{r?.verifiedCurrentApproval&&<a href={download("certificate")}>Download approved PDF</a>}</div>
    <div className={styles.summary}><strong>Saved settlement evidence</strong><span>{evidence.length}/{data.document.documents.length} opened</span></div>
    <ul className={styles.stages}>{data.document.documents.map(file=><li key={file.index}><span style={{overflowWrap:"anywhere",minWidth:0}}>{file.index+1}. {file.name}</span><a href={download("evidence",file.index)} target="_blank" rel="noopener noreferrer" onClick={()=>{setEvidence(list=>[...new Set([...list,file.index])]);setConfirmed(false);}}>{evidence.includes(file.index)?"✓ Open again":"Open receipt"}</a></li>)}</ul>
    {!data.document.documents.length&&<p className={styles.muted}>No uploaded evidence. Review the recorded cash receipt number.</p>}
    {r&&<>
     <div className={styles.summary}><strong data-status={r.status}>{status[r.status]||r.status}</strong><span>{r.approvedCount}/{r.requiredCount} signed · Cycle {r.cycle}</span></div>
     <div className={styles.track}><span style={{width:Math.min(100,100*r.approvedCount/Math.max(1,r.requiredCount))+"%"}}/></div>
     <ul className={styles.stages}>{r.assignments.map(s=><li key={s.ordinal}><span>{s.ordinal}. {s.label||"Approver"}</span><strong>{stage[s.stageStatus]||s.stageStatus}</strong></li>)}</ul>
     {r.decisions.map(d=><div className={styles.reason} key={d.id}><strong>{d.actorName} · {d.decision}</strong>{d.reason&&<p dir="auto">{d.reason}</p>}<p>{new Date(d.decidedAt).toLocaleString("en-GB",{timeZone:"Africa/Cairo"})}</p></div>)}
    </>}
    {!data.ruleEnabled&&<p className={styles.reason}>The Account settlement signature rule is disabled. Enable Account settlement in Signature &amp; Approval Settings to start the pilot. Existing financial settlement is unaffected.</p>}
    {(data.canSubmit||data.canAct)&&!allReviewed&&<p className={styles.muted}>Download the settlement PDF and open every saved evidence link. Review the contents before confirming.</p>}
    {!choice&&data.canSubmit&&<button type="button" className={styles.primary} disabled={!allReviewed||busy} onClick={()=>select("submit")}>{r?"Resubmit settlement record":"Submit for approval"}</button>}
    {!choice&&data.canAct&&<div className={styles.actions}>
     <button type="button" className={styles.primary} disabled={!allReviewed||!data.signatureVersion||busy} onClick={()=>select("approve")}>Sign &amp; Approve</button>
     <button type="button" disabled={!allReviewed||busy} onClick={()=>select("return")}>Return for revision</button>
     <button type="button" className={styles.danger} disabled={!allReviewed||busy} onClick={()=>select("reject")}>Reject</button>
    </div>}
    {data.canAct&&!data.signatureVersion&&<p className={styles.reason}>Register your personal signature in <a href="/next/account">User Profile</a>, then refresh.</p>}
    {choice&&<div className={styles.confirm}><strong>{choice==="approve"?"Confirm your signed approval":choice==="submit"?"Confirm submission":choice==="return"?"Return for revision":"Reject electronic approval"}</strong>
     {choice==="approve"&&(signature?<div className={styles.signature}><img src={signature.image} alt="Your registered signature"/></div>:<p role="status">Loading your signature…</p>)}
     {["return","reject"].includes(choice)&&<label>Reason<textarea rows={3} maxLength={2000} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>}
     <label className={styles.checkbox}><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/><span>I reviewed this exact saved settlement and all its evidence and confirm {choice==="approve"?"use of my registered signature":"this action"}.</span></label>
     <div className={styles.actions}><button type="button" disabled={busy} onClick={()=>select("")}>Cancel</button><button type="button" className={choice==="reject"?styles.danger:styles.primary} disabled={busy||!allReviewed||!confirmed||(choice==="approve"&&!signature)||(["return","reject"].includes(choice)&&!reason.trim())} onClick={submit}>{busy?"Saving…":"Confirm"}</button></div>
    </div>}
    {actionError&&<p className={styles.error} role="alert">{actionError}</p>}
   </>}
   {ownAccess&&<a href="/next/expenses/approval">Back to saved settlements</a>}<a href="/next/approvals">Back to Approvals Center</a>
  </section>
 </div>;
}

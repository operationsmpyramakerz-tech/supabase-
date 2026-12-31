"use client";
import {useEffect,useState} from "react";
import styles from "./OrderSignPanel.module.css";
const statusText={pending:"Pending",approved:"Approved",returned:"Returned for revision",rejected:"Rejected",superseded:"Superseded",reapproval_required:"Re-approval required"};
const stageText={signed:"Signed",pending:"Ready",waiting:"Waiting",returned:"Returned",rejected:"Rejected",closed:"Closed"};
const value=v=>v==null||v===""?"":typeof v==="object"?JSON.stringify(v):String(v);
const money=v=>v==null?"—":Number.isFinite(Number(v))?"EGP "+Number(v).toLocaleString("en-GB",{maximumFractionDigits:2}):value(v);
const fields=[["product_id","Product ID"],["product_url","Product URL"],["product_tag","Product tag"],["kit_tag","Kit"],["customize_id","Customization"],["serial_number","Serial number"],["source_kits","Source kits"],["reason","Reason"],["issue_description","Initial issue"],["priority_level","Priority"],["requested_delivery_date","Delivery date"]];
async function json(url,options={}){
 const response=await fetch(url,{credentials:"include",cache:"no-store",...options});
 const result=await response.json().catch(()=>({}));
 if(!response.ok||result.ok!==true)throw new Error(result.error||"Approval service is unavailable.");
 return result;
}
export default function OrderSignPanel({target,surface="review",cycleId,revisionKey="",onLegacy,onChange,compactFooter=false,hideApprovedSummary=false}){
 const [data,setData]=useState(null),[error,setError]=useState(""),[reload,setReload]=useState(0);
 const [choice,setChoice]=useState(""),[reason,setReason]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[signature,setSignature]=useState(null);
 const [actionError,setActionError]=useState("");
 const action=target?.action,number=target?.number;
 const directConfirm=compactFooter&&surface==="review";
 useEffect(()=>{
  if(!action||!number)return;
  const controller=new AbortController();
  setData(null);setError("");setChoice("");setConfirmed(false);setSignature(null);setReason("");setActionError("");
  onLegacy?.(false);
  const params=new URLSearchParams({action,number,surface,...(cycleId?{id:cycleId}:{})});
  json("/next/api/approvals/orders-review?"+params,{signal:controller.signal}).then(result=>{
   if(!controller.signal.aborted){setData(result);onLegacy?.(result.legacy===true);}
  }).catch(err=>{if(!controller.signal.aborted)setError(err.message);});
  return ()=>controller.abort();
 },[action,number,surface,cycleId,revisionKey,reload]); // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{
  if(choice!=="approve"||!data?.signatureVersion)return;
  const controller=new AbortController();
  json("/next/api/account/signature?preview=1",{signal:controller.signal}).then(result=>{
   if(controller.signal.aborted)return;
   if(result.signature?.version!==data.signatureVersion||!result.signature?.image)throw new Error("Your signature changed. Refresh before signing.");
   setSignature(result.signature);
  }).catch(err=>{if(!controller.signal.aborted)setActionError(err.message);});
  return ()=>controller.abort();
 },[choice,data?.signatureVersion]);
 // Order details keep their shared loading sheet; never add a second
 // signature-checking placeholder below the components.
 if(!action||!number||data?.legacy||data?.historical||(surface==="review"&&!data&&!error))return null;
 function select(next){setChoice(next);setReason("");setConfirmed(false);setSignature(null);setActionError("");}
 async function submit(clickedConfirm=false){
  // In the compact order detail, the explicit Confirm click is the consent.
  // Other approval surfaces retain their existing checkbox requirement.
  if(busy||clickedConfirm!==true||(!directConfirm&&!confirmed)||!data?.request||!choice)return;
  if(choice==="approve"&&(!signature||signature.version!==data.signatureVersion))return;
  if(["return","reject"].includes(choice)&&!reason.trim())return;
  setBusy(true);setActionError("");
  try{
   const operation=choice==="resubmit"?"resubmit":"decide";
   const result=await json("/next/api/approvals/orders-review",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action,number,surface,operation,id:data.request.id,
     revision:operation==="resubmit"?data.currentRevision:data.request.documentRevision,confirmed:true,
     ...(operation==="decide"?{decision:choice,...(choice==="approve"?{signature:signature.version}:{reason:reason.trim()})}:{})})});
   setChoice("");setConfirmed(false);setReload(n=>n+1);onChange?.(result.status);
  }catch(err){setActionError(err.message);}finally{setBusy(false);}
 }
 const r=data?.request;
 if(hideApprovedSummary && (r?.effectiveStatus||r?.status)==="approved" && r?.verifiedCurrentApproval===true) return null;
 const documentDetails=!directConfirm&&r&&((data.canAct||data.canResubmit)&&<details className={styles.document} open>
      <summary>Review exact current order ({data.document.items.length} components)</summary>
      <div className={styles.items}>{data.document.items.map(item=><div className={styles.item} key={value(item.id)}>
        <strong dir="auto">{item.product_name||"Component"}</strong><div className={styles.meta}><span>Requested: <b>{value(item.quantity_requested)||"—"}</b></span><span>Reviewed: <b>{value(item.quantity_edited_by_supervisor??item.quantity_requested)||"—"}</b></span><span>Unit: <b>{money(item.unit_price)}</b></span></div>
        {fields.filter(([key])=>value(item[key])).map(([key,label])=><p key={key}><small>{label}</small><span dir="auto">{value(item[key])}</span></p>)}
      </div>)}</div>
    </details>);
 const confirmation=choice&&<div className={styles.confirm}>
      <strong>{choice==="approve"?"Confirm your signed approval":choice==="return"?"Return this order":choice==="reject"?"Reject this order":"Confirm resubmission"}</strong>
      {choice==="approve"&&(signature?<div className={styles.signature}><img alt="Your saved signature" src={signature.image}/></div>:<p className={styles.muted}>Loading saved signature…</p>)}
      {["return","reject"].includes(choice)&&<label>Reason<textarea value={reason} maxLength={2000} onChange={e=>setReason(e.target.value)} placeholder="Explain the reason…" rows={3} disabled={busy}/></label>}
      {!directConfirm&&<label className={styles.checkbox}><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy}/><span>{choice==="approve"?"I reviewed this version and authorize use of my saved signature.":choice==="resubmit"?"I reviewed the current version and want to restart approval.":"I confirm this decision and reason."}</span></label>}
      <div className={styles.actions}><button type="button" disabled={busy} onClick={()=>select("")}>Cancel</button><button type="button" className={directConfirm?styles.confirmButton:choice==="reject"?styles.danger:styles.primary} disabled={busy||(!directConfirm&&!confirmed)||(choice==="approve"&&(!signature||signature.version!==data?.signatureVersion))||(["return","reject"].includes(choice)&&!reason.trim())} onClick={()=>submit(true)}>{busy?"Saving…":"Confirm"}</button></div>
    </div>;
 // The compact presentation is opt-in for Orders Review details.
 // The visible order replaces the duplicate review section while the
 // revision-bound signature check and confirmed POST are still shared.
 if(compactFooter&&surface==="review"){
  const status=r?.effectiveStatus||r?.status;
  const verified=status==="approved"&&r?.verifiedCurrentApproval===true;
  const signers=verified?[...new Set(r.decisions.filter(d=>d.decision==="approve").map(d=>d.actorName).filter(Boolean))]:[];
  const refresh=()=>setReload(n=>n+1);
  return <section className={styles.root+" "+styles.compactFooter} aria-label="Order approval actions">
   {error?<p className={styles.error} role="alert">{error} <button type="button" className={styles.link} disabled={busy} onClick={refresh}>Retry</button></p>
   :data.restricted?<p className={styles.muted}>Approval is unavailable for your current permissions or selected order owners. <button type="button" className={styles.link} onClick={refresh}>Refresh</button></p>
   :r?<>
    {verified?<div className={styles.approvedCard} role="status"><span className={styles.approvedIcon} aria-hidden="true">✓</span><div><strong>Approved &amp; Signed</strong>{signers.length>0&&<small>By {signers.join(", ")}</small>}</div><span className={styles.approvedLabel}>Approved</span></div>
     :(!data.canAct||r.requiredCount>1)&&<div className={styles.compactStatus}><span>{status==="approved"?"Re-approval required":statusText[status]||status}{status==="pending"&&" · "+r.approvedCount+"/"+r.requiredCount+" signed"}</span><button type="button" className={styles.link} disabled={busy} onClick={refresh}>Refresh</button></div>}
    {r.decisions.filter(d=>d.reason).map(d=><div className={styles.reason} key={d.id}><strong>{d.actorName} · {d.decision==="return"?"Returned":"Rejected"}</strong><p dir="auto">{d.reason}</p></div>)}
    {data.canAct&&!choice&&<div className={styles.compactActions}>
      <button type="button" className={styles.returnButton} onClick={()=>select("return")}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 10 4 15l5 5M4 15h10a5 5 0 0 0 0-10"/></svg>Return for revision</button>
      <button type="button" className={styles.rejectButton} onClick={()=>select("reject")}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>Reject</button>
      <button type="button" className={styles.signButton} disabled={!data.signatureVersion} onClick={()=>select("approve")}><svg viewBox="0 0 40 28" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 17c9-5 17-1 24-3 6-2 11-7 9-10-3-4-13 7-16 13-2 4-3 7-1 7 3 0 6-8 9-11"/></svg>Sign &amp; Approve</button>
    </div>}
    {data.canAct&&!data.signatureVersion&&<p className={styles.muted}>Register your signature in <a href="/next/account">Account</a> before approving. Reopen this order afterwards.</p>}
    {data.canResubmit&&!choice&&<button type="button" className={styles.primary} onClick={()=>select("resubmit")}>Resubmit for approval</button>}
    {choice&&<div className={styles.compactConfirm}>{confirmation}</div>}
    {actionError&&<p className={styles.error} role="alert">{actionError} <button type="button" className={styles.link} disabled={busy} onClick={refresh}>Refresh</button></p>}
   </>:null}
  </section>;
 }

 return <section className={styles.root} aria-label="Sign and approve" aria-busy={!data&&!error||undefined}>
  <div className={styles.heading}><span className={styles.icon} aria-hidden="true">✓</span><div><strong>Sign &amp; Approve</strong><small>Order ORD-{number}</small></div><button type="button" className={styles.refresh} disabled={busy} onClick={()=>setReload(n=>n+1)} aria-label="Refresh approval">↻</button></div>
  {error?<p className={styles.error} role="alert">{error}</p>:!data?null:data.restricted?<p className={styles.muted}>Approval is unavailable for your current permissions or selected order owners.</p>:r?<>
    <div className={styles.summary}><strong data-status={r.effectiveStatus||r.status}>{statusText[r.effectiveStatus||r.status]||r.status}</strong><span>{r.approvedCount}/{r.requiredCount} signed · Cycle {r.cycle}</span></div>
    <div className={styles.track}><span style={{width:Math.min(100,100*r.approvedCount/r.requiredCount)+"%"}}/></div>
    <ul className={styles.stages}>{r.assignments.map(item=><li key={item.ordinal}><span>{item.ordinal}. {item.label||"Approver"}</span><strong>{stageText[item.stageStatus]||item.stageStatus}</strong></li>)}</ul>
    {r.decisions.filter(d=>d.reason).map(d=><div className={styles.reason} key={d.id}><strong>{d.actorName} · {d.decision==="return"?"Returned":"Rejected"}</strong><p dir="auto">{d.reason}</p></div>)}
    {documentDetails}
    {data.canAct&&!choice&&<div className={styles.actions}>
      <button type="button" className={styles.primary} disabled={!data.signatureVersion} onClick={()=>select("approve")}>Sign &amp; Approve</button>
      <button type="button" onClick={()=>select("return")}>Return for revision</button>
      <button type="button" className={styles.danger} onClick={()=>select("reject")}>Reject</button>
    </div>}
    {data.canAct&&!data.signatureVersion&&<p className={styles.reason}>Register your signature in <a href="/next/account">Account</a> before approving. Reopen this order afterwards.</p>}
    {data.canResubmit&&!choice&&<button type="button" className={styles.primary} onClick={()=>select("resubmit")}>Resubmit for approval</button>}
    {confirmation}
    {actionError&&<p className={styles.error} role="alert">{actionError} <button type="button" className={styles.link} disabled={busy} onClick={()=>setReload(n=>n+1)}>Refresh</button></p>}
    {!data.canAct&&!data.canResubmit&&r.status==="pending"&&<p className={styles.muted}>Waiting for the authorized approver or preceding step.</p>}
  </>:null}
 </section>;
}

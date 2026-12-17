"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "./OrderAmendmentsQueue.module.css";

const endpoint="/next/api/orders/amendments";
async function json(url, init) {
  const r=await fetch(url,{cache:"no-store",credentials:"same-origin",...init});
  const body=await r.json();
  if(!r.ok) throw Object.assign(new Error(body.error || "Unable to load the order amendment."),{status:r.status});
  return body;
}
function quantity(value) { return Number(value).toLocaleString("en-GB",{maximumFractionDigits:6}); }
function amount(value) { return Number(value).toLocaleString("en-EG",{style:"currency",currency:"EGP",maximumFractionDigits:2}); }

export default function OrderAmendmentsQueue({mode}) {
  const [items,setItems]=useState([]);
  const [open,setOpen]=useState(false);
  const [selected,setSelected]=useState(null);
  const [decision,setDecision]=useState("");
  const [signature,setSignature]=useState(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const reload=useCallback(async signal=>{
    const body=await json(`${endpoint}?mode=${mode}`,{signal});
    if(!signal?.aborted) setItems(body.items || []);
  },[mode]);
  useEffect(()=>{
    const abort=new AbortController();
    reload(abort.signal).catch(e=>{ if (!abort.signal.aborted && e.status!==503 && e.status!==403) setError(e.message); });
    return ()=>abort.abort();
  },[reload]);
  useEffect(()=>{
    if(decision!=="approve") return;
    const abort=new AbortController();
    setSignature(null);
    json("/next/api/account/signature?preview=1",{signal:abort.signal}).then(x=>{
      if(!abort.signal.aborted) {
        const value=x.signature;
        setSignature(value?.version && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value.image || "") ? value : {});
      }
    }).catch(e=>{ if(!abort.signal.aborted) setError(e.message); });
    return ()=>abort.abort();
  },[decision,selected]);
  async function submit() {
    if(busy || !selected || (decision==="approve" && !signature?.version)) return;
    setBusy(true);setError("");
    try {
      const result=await json(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        mode,id:selected.id,revision:selected.revision,decision,signature:signature?.version,confirmed:true,
      })});
      setNotice(result.status==="applied"?"Amendment approved. New quantities are now available for Warehouse preparation.":result.status==="rejected"?"Amendment declined. The original order is unchanged.":result.status==="approved"?"Amendment sent to Accounts.":"Signature recorded; waiting for the remaining reviewers.");
      setSelected(null);setDecision("");
      await reload().catch(()=>{});
    }catch(e){setError(e.message);}
    finally {setBusy(false);}
  }
  if(!items.length && !notice && !error) return null;
  return <section className={styles.queue} aria-label="Order amendments">
    <button type="button" className={styles.toggle} aria-expanded={open} onClick={()=>{setOpen(x=>!x);if(!open)reload().catch(e=>setError(e.message));}}>
      <span>Order amendments</span><b>{items.length}</b>
    </button>
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {open && <div className={styles.body}>
      {items.map(item=>{
        const active=selected?.id===item.id;
        return <article key={item.id} className={styles.item}>
          <button type="button" className={styles.head} aria-expanded={active} disabled={busy} onClick={()=>{setSelected(active?null:item);setDecision("");setError("");}}>
            <strong>ORD-{item.orderNumber}</strong><span>{item.document.orderOwner || "Order amendment"}</span>
          </button>
          {active && <div className={styles.details}>
            <p>Only these changes are submitted. Earlier receipts and signatures aren't part of this decision.</p>
            <ul>{item.document.lines.map((line,i)=><li key={line.id || `new-${i}`}><span>{line.name}</span><span>{line.id ? `${quantity(line.before)} → ${quantity(line.qty)}` : `Add ${quantity(line.qty)}`} · {amount((line.qty-(line.before||0))*line.unitPrice)}</span></li>)}</ul>
            {item.stale && <p role="status">The order changed after submission. Decline this amendment so Operations can submit it again.</p>}
            {item.canSign && !decision && <div className={styles.actions}>
              <button type="button" onClick={()=>{setSignature(null);setDecision("approve");}} disabled={busy || item.stale}>Sign &amp; Approve</button>
              <button type="button" onClick={()=>setDecision("reject")} disabled={busy}>Decline</button>
            </div>}
            {decision && <div className={styles.confirm}>
              <strong>{decision==="approve"?"Confirm your signature":"Decline this amendment?"}</strong>
              {decision==="approve" && (signature?.image
                ? <img src={signature.image} alt="Your saved signature" />
                : signature ? <p>Register a signature in <a href="/next/account">Account</a> first.</p> : <p>Loading your signature…</p>)}
              <div className={styles.actions}>
                <button type="button" onClick={submit} disabled={busy || (decision==="approve" && !signature?.image)}>Confirm</button>
                <button type="button" onClick={()=>{setDecision("");setError("");}} disabled={busy}>Back</button>
              </div>
            </div>}
          </div>}
        </article>;
      })}
    </div>}
  </section>;
}

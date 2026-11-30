"use client";
import { useEffect, useId, useRef, useState } from "react";
import styles from "./ApprovalCenter.module.css";
import OrderSignPanel from "./OrderSignPanel";

const scopes=[["all","All"],["assigned","To Approve"],["owned","My Requests"]];
const statuses=[["all","All"],["pending","Pending"],["approved","Approved"],["returned","Returned"],["rejected","Rejected"],["superseded","Superseded"]];
const scopeIcons={all:"layers",assigned:"clipboard",owned:"user"};
const statusIcons={all:"layers",pending:"clock",approved:"check",returned:"return",rejected:"x",superseded:"layers"};
const labels={...Object.fromEntries(statuses),reapproval_required:"Re-approval required"};
const stages={signed:"Signed",pending:"Pending",waiting:"Waiting",returned:"Returned",rejected:"Rejected",closed:"Closed"};
const date=(value)=>value&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short"}).format(new Date(value)):"—";
function Glyph({name}) {
  const paths={
    inbox:<><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m3 13 5 0 2 3h4l2-3h5"/></>,
    check:<path d="m5 12 4 4L19 6"/>,
    clock:<><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    return:<><path d="m9 10-5-5-5 5" transform="translate(4 1)"/><path d="M8 6v7a5 5 0 0 0 5 5h7"/></>,
    x:<path d="m6 6 12 12M18 6 6 18"/>,
    refresh:<><path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 4v7h-7"/></>,
    arrow:<path d="m9 18 6-6-6-6"/>,
    shield:<><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/></>,
    search:<><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
    layers:<><path d="m12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5"/></>,
    clipboard:<><rect x="5" y="5" width="14" height="16" rx="2"/><rect x="9" y="2.5" width="6" height="5" rx="1.5" fill="currentColor" stroke="none"/><path d="m8 14 3 3 5-6"/></>,
    user:<><circle cx="12" cy="7" r="4"/><path d="M4 21v-1a8 8 0 0 1 16 0v1"/></>,
    bell:<><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></>,
    settings:<><path d="m10 2-.7 3-2 .9-2.6-1.5-2 3.5 2.3 2.2v2.4l-2.3 2.2 2 3.5 2.6-1.5 2 .9.7 3h4l.7-3 2-.9 2.6 1.5 2-3.5-2.3-2.2v-2.4l2.3-2.2-2-3.5-2.6 1.5-2-.9-.7-3Z"/><circle cx="12" cy="12" r="3"/></>,
    filter:<path d="M3 4h18l-7 8v6l-4 3v-9Z"/>,
    down:<path d="m6 9 6 6 6-6"/>,
  };
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]||paths.inbox}</svg>;
}
function Status({status}) {
  return <span className={styles.status} data-status={status}>{labels[status]||stages[status]||status}</span>;
}
async function readJSON(path,signal) {
  const response=await fetch(path,{credentials:"include",cache:"no-store",headers:{Accept:"application/json"},signal});
  const value=await response.json().catch(()=>({}));
  if(!response.ok||value.ok!==true)throw new Error(value.error||"Couldn't load approvals.");
  return value;
}
function Detail({data,onChange}) {
  return <>
    <div className={styles.detailTop}><div><span className={styles.eyebrow}>{data.module}</span><h2>{data.recordLabel}</h2><p>{data.title} · Cycle {data.cycle}</p></div><Status status={data.status}/></div>
    <div className={styles.detailStats}><span><small>Workflow</small><strong>{data.mode}</strong></span><span><small>Signed</small><strong>{data.approvedCount} / {data.requiredCount}</strong></span><span><small>Created</small><strong>{date(data.createdAt)}</strong></span></div>
    <h3>Approval workflow</h3>
    <div className={styles.timeline}>{data.assignments.map((item,i)=><div className={styles.step} key={i}><span className={styles.ordinal}>{item.stageStatus==="signed"?<Glyph name="check"/>:item.ordinal}</span><strong>{item.label}</strong><Status status={item.stageStatus}/></div>)}</div>
    <h3>Decision history</h3>
    {data.decisions.length?data.decisions.map((d,i)=><div className={styles.decision} key={d.id||i}><div><strong>{d.actorName}</strong><span>{date(d.decidedAt)}</span></div><Status status={{approve:"approved",return:"returned",reject:"rejected"}[d.decision]||d.decision}/>{d.reason&&<p>{d.reason}</p>}</div>):<p className={styles.muted}>No decisions yet.</p>}
    {data.subjectKey.startsWith("order:")&&["pending","returned"].includes(data.status)&&<OrderSignPanel target={{action:data.actionKey,number:data.subjectKey.slice(6)}} cycleId={data.id} surface="center" onChange={onChange}/>}
    <p className={styles.disclaimer}>This is the recorded approval cycle. The original request determines the current document and approval eligibility.</p>
    <a className={styles.primary} href={data.href}>Open original request <Glyph name="arrow"/></a>
  </>;
}
export default function ApprovalCenterClient({canManage=false,canOpenNotifications=false}) {
  const [scope,setScope]=useState("all"),[status,setStatus]=useState("all"),[search,setSearch]=useState("");
  const [items,setItems]=useState([]),[cursor,setCursor]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState("");
  const [reload,setReload]=useState(0),[selection,setSelection]=useState(null),[detail,setDetail]=useState(null),[detailError,setDetailError]=useState("");
  const moreRef=useRef(null),listVersion=useRef(0),dialogRef=useRef(null);
  const filterRef=useRef(null),filterTitleId=useId();
  const [filterOpen,setFilterOpen]=useState(false);
  const makeQuery=(before)=>new URLSearchParams({scope,status,...(before?{before}:{})});
  useEffect(()=>{
    const controller=new AbortController(), version=++listVersion.current;
    moreRef.current?.abort();
    setItems([]);setCursor(null);setError("");setLoading(true);
    readJSON("/next/api/approvals?"+makeQuery(),controller.signal).then(data=>{
      if(controller.signal.aborted||version!==listVersion.current)return;
      setItems(data.items);setCursor(data.hasMore?data.nextCursor:null);
    }).catch(err=>{if(!controller.signal.aborted)setError(err.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>{controller.abort();moreRef.current?.abort();};
  },[scope,status,reload]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{
    if(!selection)return;
    const controller=new AbortController();
    setDetail(null);setDetailError("");
    const dialog=dialogRef.current;
    if(dialog&&!dialog.open)dialog.showModal();
    const p=new URLSearchParams({id:selection.id,action:selection.actionKey,subject:selection.subjectKey});
    readJSON("/next/api/approvals/detail?"+p,controller.signal).then(data=>{if(!controller.signal.aborted)setDetail(data.detail);}).catch(err=>{if(!controller.signal.aborted)setDetailError(err.message);});
    return ()=>{controller.abort();};
  },[selection]);
  async function more() {
    if(!cursor||loading)return;
    const controller=new AbortController();moreRef.current=controller;
    const version=listVersion.current;
    setLoading(true);setError("");
    try{
      const result=await readJSON("/next/api/approvals?"+makeQuery(cursor),controller.signal);
      if(controller.signal.aborted||version!==listVersion.current)return;
      setItems(old=>[...old,...result.items.filter(row=>!old.some(item=>item.id===row.id))]);
      setCursor(result.hasMore?result.nextCursor:null);
    }catch(err){if(!controller.signal.aborted)setError(err.message);}
    finally{if(!controller.signal.aborted)setLoading(false);}
  }
  function close(){dialogRef.current?.close();setSelection(null);setDetail(null);setDetailError("");}
  function open(row){setDetail(null);setDetailError("");setSelection(row);}
  const q=search.trim().toLowerCase();
  const visible=items.filter(row=>!q||[row.recordLabel,row.module,row.title,labels[row.status]].some(value=>String(value).toLowerCase().includes(q)));
  return <div className={styles.root}>
    <div className={styles.heading}>
      <h1>Manage Approvals</h1>
      <button className={styles.refresh} type="button" disabled={loading} onClick={()=>setReload(n=>n+1)} aria-label="Refresh approvals"><Glyph name="refresh"/></button>
    </div>
    {(canOpenNotifications||canManage)&&<nav className={styles.shortcuts} aria-label="Approval shortcuts">
      {canOpenNotifications&&<a className={styles.settingsLink} href="/next/approvals/notifications"><span className={styles.shortcutIcon}><Glyph name="bell"/></span><strong>Approval Notifications</strong><Glyph name="arrow"/></a>}
      {canManage&&<a className={styles.settingsLink} href="/next/approval-settings"><span className={styles.shortcutIcon}><Glyph name="settings"/></span><strong>Approval Settings</strong><Glyph name="arrow"/></a>}
    </nav>}
    <div className={styles.tabs} role="group" aria-label="Request scope">{scopes.map(([key,label])=><button type="button" key={key} aria-pressed={scope===key} onClick={()=>setScope(key)}><Glyph name={scopeIcons[key]}/><span>{label}</span></button>)}</div>
    <div className={styles.toolbar}>
      <label className={styles.search}><Glyph name="search"/><input aria-label="Search loaded approval requests" placeholder="Search requests" value={search} onChange={event=>setSearch(event.target.value)}/></label>
      <button type="button" className={styles.filterButton} data-active={status!=="all"} aria-haspopup="dialog" aria-expanded={filterOpen} aria-label={"Filter by status: "+(status==="all"?"All statuses":labels[status])} onClick={()=>{const node=filterRef.current;if(node&&!node.open){node.showModal();setFilterOpen(true);node.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});}}}><Glyph name="filter"/><span>{status==="all"?"All statuses":labels[status]}</span><Glyph name="down"/></button>
    </div>
    {error&&<div className={styles.error} role="alert">{error}</div>}
    <section aria-label="Approval requests" aria-busy={loading} className={styles.list}>
      {visible.map(row=><button type="button" key={row.id} className={styles.card} onClick={()=>open(row)}><span className={styles.cardIcon}><Glyph name={row.status==="approved"?"check":row.status==="pending"?"clock":row.status==="rejected"?"x":"inbox"}/></span><span className={styles.cardCopy}><strong>{row.recordLabel}</strong><small>{row.title} · {row.module}</small><small>{date(row.createdAt)} · Cycle {row.cycle}</small><span className={styles.cardProgress}><span className={styles.track}><span style={{width:`${row.approvedCount/row.requiredCount*100}%`}}/></span><span>{row.approvedCount}/{row.requiredCount} signed</span></span>{row.awaitingMember&&<small className={styles.awaiting}>Your turn to review</small>}</span><span className={styles.cardEnd}><Status status={row.status}/><Glyph name="arrow"/></span></button>)}
      {!loading&&!error&&!visible.length&&<div className={styles.empty}><span><Glyph name="inbox"/></span><h2>{search.trim()?"No matching requests":"No "+(status==="all"?"":labels[status].toLowerCase()+" ")+"approval requests"}</h2></div>}
    </section>
    {loading&&<div className={styles.loading} role="status"><span/> Loading approvals…</div>}
    {cursor&&!loading&&<button type="button" className={styles.more} onClick={more}>Load more</button>}
    <dialog ref={filterRef} className={styles.filterDialog} aria-labelledby={filterTitleId} onCancel={event=>{event.preventDefault();setFilterOpen(false);filterRef.current?.close();}} onClose={()=>{if(!filterRef.current?.open)setFilterOpen(false);}}>
      <span className={styles.filterHero}><Glyph name="filter"/></span>
      <div className={styles.filterSheet}>
        <header className={styles.filterHeader}><h2 id={filterTitleId}>Filter by status</h2></header>
        <div className={styles.filterChoices} role="group" aria-label="Approval status">
          {statuses.map(([key,label])=><button type="button" key={key} className={styles.filterChoice} aria-pressed={status===key} onClick={()=>{setStatus(key);setFilterOpen(false);filterRef.current?.close();}}>
            <span className={styles.filterOptionIcon} data-status={key}><Glyph name={statusIcons[key]}/></span>
            <strong>{label}</strong><span className={styles.filterMark} aria-hidden="true">{status===key&&<Glyph name="check"/>}</span>
          </button>)}
        </div>
        <footer className={styles.filterFooter}><button type="button" onClick={()=>{setFilterOpen(false);filterRef.current?.close();}}>Cancel</button></footer>
      </div>
    </dialog>
    <dialog ref={dialogRef} className={styles.dialog} aria-label="Approval request details" onClose={()=>{setSelection(null);setDetail(null);setDetailError("");}} onClick={e=>{if(e.target===e.currentTarget)close();}}>
      <div className={styles.sheet}>
        <div className={styles.sheetIcon}><Glyph name="shield"/></div>
        <button type="button" className={styles.close} aria-label="Close details" onClick={close}><Glyph name="x"/></button>
        {detailError?<div className={styles.error} role="alert">{detailError}</div>:detail?<Detail data={detail} onChange={()=>{close();setReload(n=>n+1);}}/>:<div className={styles.loading} role="status">Loading details…</div>}
      </div>
    </dialog>
  </div>;
}

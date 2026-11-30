"use client";
import {useEffect,useState} from "react";
import {APPROVAL_NOTIFICATION_API,DEFAULT_APPROVAL_NOTIFICATIONS} from "../../lib/approval-notification-policy.mjs";
import styles from "./ApprovalNotificationSettings.module.css";
async function request(body,signal){
 const res=await fetch(APPROVAL_NOTIFICATION_API,{credentials:"include",cache:"no-store",signal,...(body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
 const value=await res.json().catch(()=>({}));
 if(!res.ok||value.ok!==true)throw new Error(value.error||"Unable to load approval notification settings.");
 return value;
}
function Toggle({label,detail,checked,disabled,onChange}){
 return <label className={styles.toggle}><span><strong>{label}</strong><small>{detail}</small></span><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/></label>;
}
export default function ApprovalNotificationSettingsClient(){
 const [data,setData]=useState(null),[draft,setDraft]=useState({...DEFAULT_APPROVAL_NOTIFICATIONS}),[busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState(""),[reload,setReload]=useState(0),[approver,setApprover]=useState(""),[manager,setManager]=useState("");
 useEffect(()=>{
  const c=new AbortController();setError("");setMessage("");
  request(null,c.signal).then(v=>{if(!c.signal.aborted){setData(v);setDraft(v.settings);}}).catch(e=>{if(!c.signal.aborted)setError(e.message);});
  return ()=>c.abort();
 },[reload]);
 const change=(key,value)=>{setDraft(d=>({...d,[key]:value,...(key==="reminderHours"&&d.escalationHours<=value?{escalationHours:[24,48,72,96].find(v=>v>value)}:{})}));setMessage("");};
 const update=async body=>{
  setBusy(true);setError("");setMessage("");
  try{const result=await request(body);setData(result);setDraft(result.settings);setMessage(body.operation==="manager"?"Manager route saved.":"Notification settings saved.");}
  catch(e){setError(e.message);}finally{setBusy(false);}
 };
 const canEdit=data?.canEdit===true&&!busy,dirty=data&&JSON.stringify(draft)!==JSON.stringify(data.settings),valid=!draft.enabled||draft.inApp||draft.push||draft.email;
 const name=id=>data?.members?.find(m=>m.id===id)?.name||"Unavailable member";
 return <div className={styles.root}>
  <header className={styles.head}><span className={styles.icon} aria-hidden="true"><svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg></span><div><small>APPROVAL GOVERNANCE</small><h1>Smart Notifications</h1><p>Review alerts, reminders and manager follow-up.</p></div><button type="button" aria-label="Refresh settings" disabled={busy} onClick={()=>setReload(n=>n+1)}>↻</button></header>
  <div className={styles.banner}><b>Opt-in only</b><span>Nothing is sent until you enable your own notification settings. Approval workflows and signing permissions remain unchanged.</span></div>
  {error&&<p className={styles.error} role="alert">{error}</p>}
  {message&&<p className={styles.success} role="status">{message}</p>}
  {!data&&!error&&<p role="status">Loading settings…</p>}
  {data&&<>
   <section className={styles.card}>
    <div className={styles.sectionHead}><h2>My notifications</h2><span className={styles.badge} data-active={draft.enabled}>{draft.enabled?"Enabled":"Disabled"}</span></div>
    <Toggle label="Enable approval notifications" detail="Receive alerts for your own approval cycles only." checked={draft.enabled} disabled={!canEdit} onChange={v=>change("enabled",v)}/>
    <h3>Delivery channels</h3>
    <Toggle label="In-app" detail="ERP notification bell" checked={draft.inApp} disabled={!canEdit} onChange={v=>change("inApp",v)}/>
    <Toggle label="Push" detail="Registered device notifications" checked={draft.push} disabled={!canEdit} onChange={v=>change("push",v)}/>
    <Toggle label="Email" detail="Your ERP account email" checked={draft.email} disabled={!canEdit} onChange={v=>change("email",v)}/>
    <p className={styles.muted}>Alerts are sent for a new actionable request and a final decision. Push and email respect your existing quiet hours.</p>
    <div className={styles.times}>
     <label>Reminder after<select value={draft.reminderHours} disabled={!canEdit} onChange={e=>change("reminderHours",Number(e.target.value))}>{[12,24,48].map(h=><option key={h} value={h}>{h} hours</option>)}</select></label>
     <label>Escalation after<select value={draft.escalationHours} disabled={!canEdit} onChange={e=>change("escalationHours",Number(e.target.value))}>{[24,48,72,96].filter(h=>h>draft.reminderHours).map(h=><option key={h} value={h}>{h} hours</option>)}</select></label>
    </div>
    <h3>Manager follow-up</h3>
    <Toggle label="Share overdue reminders with my direct manager" detail="Only an explicitly configured manager receives a follow-up alert." checked={draft.shareEscalation} disabled={!canEdit} onChange={v=>change("shareEscalation",v)}/>
    <Toggle label="Receive escalation alerts" detail="Receive alerts for your configured direct reports." checked={draft.receiveEscalation} disabled={!canEdit} onChange={v=>change("receiveEscalation",v)}/>
    <p className={styles.muted}>One reminder and one escalation per approval cycle. In sequential workflows, timing starts when your turn becomes available. No document contents or signature images are sent to a manager.</p>
    {!valid&&<p className={styles.error}>Select at least one channel before enabling.</p>}
    <div className={styles.actions}><button type="button" disabled={!canEdit||!dirty} onClick={()=>setDraft(data.settings)}>Cancel</button><button type="button" className={styles.primary} disabled={!canEdit||!dirty||!valid} onClick={()=>update({operation:"settings",...draft})}>{busy?"Saving…":"Save Settings"}</button></div>
   </section>
   {data.canManage&&<section className={styles.card}>
    <div className={styles.sectionHead}><h2>Direct manager routes</h2><span className={styles.badge}>{data.routes.length}</span></div>
    <p className={styles.muted}>Choose the direct manager of an approver. Both accounts must have explicit access; both must opt in before escalation. This does not grant permission to view or sign a request.</p>
    <label className={styles.label}>Approver<select value={approver} disabled={busy} onChange={e=>{setApprover(e.target.value);setManager(data.routes.find(r=>r.approver===e.target.value)?.manager||"");}}><option value="">Choose approver</option>{data.members.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
    <label className={styles.label}>Direct manager<select value={manager} disabled={busy||!approver} onChange={e=>setManager(e.target.value)}><option value="">Choose manager</option>{data.members.filter(m=>m.id!==approver).map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
    <button type="button" className={styles.primary} disabled={busy||!approver||!manager||dirty} onClick={()=>update({operation:"manager",approver,manager})}>Save manager route</button>
    {dirty&&<p className={styles.muted}>Save or cancel personal changes first.</p>}
    {data.routes.map(r=><div className={styles.route} key={r.approver}><span><strong>{name(r.approver)}</strong><small>Reports to {name(r.manager)}</small></span><button type="button" disabled={busy||dirty} onClick={()=>update({operation:"manager",approver:r.approver,manager:null})}>Remove</button></div>)}
   </section>}
  </>}
  <a className={styles.back} href="/next/approvals">Back to Approvals Center</a>
 </div>;
}

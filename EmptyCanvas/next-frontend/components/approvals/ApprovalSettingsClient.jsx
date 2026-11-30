"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { APPROVAL_MODES } from "../../lib/approval-settings-policy.mjs";
import styles from "./ApprovalSettings.module.css";

const operationIcons={
  "orders.review.request_products":"box",
  "orders.review.withdraw_products":"cart",
  "orders.review.request_maintenance":"wrench",
  "orders.operations.approve":"shield",
  "orders.operations.purchase_requisition":"document",
  "orders.maintenance.close":"wrench",
  "expenses.settlement":"wallet",
  "tasks.delivery":"task",
  "preparing.stage_close":"project",
  "events.confirmation":"calendar",
};
const endpoint="/next/api/approval-settings";
const modeTitle=mode=>APPROVAL_MODES.find(item=>item.key===mode)?.label||mode;
const draftFrom=rule=>({actionKey:rule.actionKey,expectedRevision:rule.revision,requireSignature:rule.requireSignature,mode:rule.mode,memberIds:rule.approvers.map(a=>a.memberId)});
const timestamp=value=>value?new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short"}).format(new Date(value)):"Not saved";
function SettingsIcon({name}) {
  const paths={
    check:<path d="m5 12 4 4L19 6"/>,
    arrow:<><path d="m9 18 6-6-6-6"/></>,
    signature:<><path d="M3 19c3-6 5-10 7-10 3 0-1 9 2 9 1 0 4-4 5-4s1 4 4 4"/><path d="M3 21h18"/></>,
    search:<><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
    up:<path d="m6 15 6-6 6 6"/>,
    down:<path d="m6 9 6 6 6-6"/>,
    x:<path d="m6 6 12 12M18 6 6 18"/>,
    shield:<><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/></>,
    refresh:<><path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 4v7h-7"/></>,
    list:<><path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></>,
    optional:<><circle cx="12" cy="12" r="9"/><path d="m6 18 12-12"/></>,
    single:<><circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2Z"/></>,
    sequential:<><circle cx="5" cy="18" r="3"/><circle cx="12" cy="6" r="3"/><circle cx="20" cy="12" r="3"/><path d="m6.5 15.4 4-6.8m4 0 3 2"/></>,
    parallel:<><circle cx="12" cy="5" r="3"/><circle cx="5" cy="19" r="3"/><circle cx="19" cy="19" r="3"/><path d="M12 8v3m-7 5v-2l7-3 7 3v2"/></>,
    userPlus:<><circle cx="9" cy="7" r="4"/><path d="M2 21v-2a7 7 0 0 1 14 0v2Zm17-14v8m-4-4h8"/></>,
    box:<><path d="m12 3 9 5-9 5-9-5Zm-9 5v9l9 5 9-5V8M12 13v9M7.5 5.5l9 5"/></>,
    cart:<><path d="M2 3h3l3 13h11l3-10H6"/><circle cx="9" cy="21" r="1"/><circle cx="18" cy="21" r="1"/></>,
    wrench:<path d="M14.8 6.1a6 6 0 0 1 6.5-2.7l-4.2 4.2 3.3 3.3 4.2-4.2a6 6 0 0 1-7.7 7.4L8 23l-4-4 8.9-8.9a6 6 0 0 1 1.9-4Z" transform="translate(-1 -1) scale(.95)"/>,
    calendar:<><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18"/></>,
    wallet:<><rect x="3" y="5" width="18" height="15" rx="3"/><path d="M21 10h-6a3 3 0 0 0 0 6h6m-5-3h.01"/></>,
    task:<><rect x="3" y="4" width="18" height="17" rx="3"/><path d="m7 13 3 3 7-7"/></>,
    project:<><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><path d="M10 6.5h7.5V14M6.5 10v7.5H14"/></>,
    document:<><path d="M6 2h8l5 5v15H5V3a1 1 0 0 1 1-1Zm8 0v6h5M8 12h8m-8 4h8"/></>,
    history:<><path d="M3 12a9 9 0 1 0 2.6-6.4L3 8m0-5v5h5m4-1v5l4 2"/></>,
  };
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
async function settingsRequest(options={}) {
  const response=await fetch(endpoint,{credentials:"include",cache:"no-store",...options,headers:{Accept:"application/json",...(options.body?{"Content-Type":"application/json"}:{})}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||data.ok!==true)throw Object.assign(new Error(data.error||"Could not load approval settings."),{status:response.status});
  return data;
}

export default function ApprovalSettingsClient() {
  const [rules,setRules]=useState([]);
  const [members,setMembers]=useState([]);
  const [selected,setSelected]=useState("");
  const [draft,setDraft]=useState(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [search,setSearch]=useState("");
  const [memberSearch,setMemberSearch]=useState("");
  const [historyOpen,setHistoryOpen]=useState(false);
  const dialogRef=useRef(null);
  const titleId=useId();

  const rule=rules.find(row=>row.actionKey===selected);
  const changed=!!rule&&!!draft&&JSON.stringify(draft)!==JSON.stringify(draftFrom(rule));
  const byId=useMemo(()=>new Map(members.map(member=>[member.id,member])),[members]);
  const grouped=useMemo(()=>{
    const map=new Map(),q=search.trim().toLowerCase();
    for(const row of rules) {
      if(q&&!((row.module+" "+row.title).toLowerCase().includes(q)))continue;
      if(!map.has(row.module))map.set(row.module,[]);
      map.get(row.module).push(row);
    }
    return [...map];
  },[rules,search]);

  useEffect(()=>{
    let live=true;
    settingsRequest().then(data=>{
      if(!live)return;
      setRules(data.rules);setMembers(data.members);
    }).catch(err=>{if(live)setError(err.message);}).finally(()=>{if(live)setLoading(false);});
    return ()=>{live=false;};
  },[]);

  useEffect(()=>{
    if(!selected)return;
    const node=dialogRef.current;
    if(node&&!node.open)node.showModal();
    node?.querySelector("h2")?.focus({preventScroll:true});
    return ()=>{if(node?.open)node.close();};
  },[selected]);

  function pickRule(row) {
    if(busy)return;
    setSelected(row.actionKey);setDraft(draftFrom(row));setMemberSearch("");setError("");setNotice("");setHistoryOpen(false);
  }
  function closeEditor(){
    if(busy)return;
    dialogRef.current?.close();
    setSelected("");setDraft(null);setMemberSearch("");setError("");setNotice("");setHistoryOpen(false);
  }
  function patchDraft(patch){setDraft(current=>({...current,...patch}));setNotice("");}
  function addMember(id) {
    if(draft.memberIds.includes(id)||draft.memberIds.length>=30)return;
    patchDraft({memberIds:[...draft.memberIds,id]});setMemberSearch("");
  }
  function moveMember(index,direction){
    const other=index+direction;
    if(other<0||other>=draft.memberIds.length)return;
    const ids=[...draft.memberIds];[ids[index],ids[other]]=[ids[other],ids[index]];patchDraft({memberIds:ids});
  }

  async function refresh() {
    if(busy||(changed&&!window.confirm("Discard unsaved rule changes and refresh?")))return;
    setLoading(true);setError("");setNotice("");
    try{
      const data=await settingsRequest();
      setRules(data.rules);setMembers(data.members);
      setSelected("");setDraft(null);setMemberSearch("");setHistoryOpen(false);
    }catch(err){setError(err.message);}finally{setLoading(false);}
  }
  async function save(event) {
    event.preventDefault();
    if(!draft||!changed||busy)return;
    if(draft.requireSignature&&!draft.memberIds.length){setError("Add at least one approver to require a signature.");return;}
    if(draft.memberIds.some(id=>!byId.has(id))){setError("Remove unavailable approvers before saving.");return;}
    setBusy(true);setError("");setNotice("");
    try{
      const result=await settingsRequest({method:"POST",body:JSON.stringify(draft)});
      const updated={...rule,...result.rule,history:result.changed?[result.rule,...rule.history].slice(0,10):rule.history};
      setRules(previous=>previous.map(row=>row.actionKey===updated.actionKey?updated:row));
      setDraft(draftFrom(updated));setNotice(result.changed?"Settings saved.":"Rule is already up to date.");
    }catch(err){setError(err.message);}finally{setBusy(false);}
  }

  const missing=draft?.memberIds.some(id=>!byId.has(id));
  const candidates=draft?members.filter(member=>!draft.memberIds.includes(member.id)&&
    (member.name+" "+member.department).toLowerCase().includes(memberSearch.toLowerCase().trim())).slice(0,12):[];
  const enabledCount=rules.filter(item=>item.requireSignature).length;

  return <div className={styles.root}>
    <div className={styles.heading}>
      <h1>Approval Settings</h1>
      <button className={styles.refresh} type="button" onClick={refresh} disabled={loading||busy} title="Refresh settings" aria-label="Refresh settings"><SettingsIcon name="refresh"/></button>
    </div>
    <div className={styles.metrics}>
      <div><SettingsIcon name="list"/><span>Operations</span><strong>{loading?"—":rules.length}</strong></div>
      <div><SettingsIcon name="shield"/><span>Signature required</span><strong>{loading?"—":enabledCount}</strong></div>
      <div><SettingsIcon name="optional"/><span>Not required</span><strong>{loading?"—":rules.length-enabledCount}</strong></div>
    </div>
    {error&&!selected?<p className={styles.error} role="alert">{error}</p>:null}
    {loading?<div className={styles.loading} role="status">Loading approval settings…</div>:null}
    {!loading&&(!rules.length)?<div className={styles.loading}>No rules are available. Use Refresh to try again.</div>:null}
    {!loading&&rules.length>0&&<div className={styles.layout}>
      <section className={styles.operationList} aria-label="Approval operations">
        <div className={styles.panelTitle}><h2>Operations</h2><span>{rules.length}</span></div>
        <label className={styles.search}><SettingsIcon name="search"/><input aria-label="Search operations" placeholder="Search operations" value={search} onChange={event=>setSearch(event.target.value)}/></label>
        {grouped.map(([module,items])=><div className={styles.group} key={module}><h3>{module}</h3>
          {items.map(item=><button type="button" key={item.actionKey} className={styles.operation} data-active={selected===item.actionKey} aria-haspopup="dialog" disabled={busy} onClick={()=>pickRule(item)}>
            <span className={styles.operationIcon}><SettingsIcon name={operationIcons[item.actionKey]||"signature"}/></span>
            <div><strong>{item.title}</strong><small className={styles.ruleBadge} data-enabled={item.requireSignature}>{item.requireSignature?"Signature required":"Not required"}</small></div><SettingsIcon name="arrow"/>
          </button>)}
        </div>)}
        {grouped.length===0&&<p className={styles.muted}>No matching operations.</p>}
      </section>
    </div>}
    {draft&&rule&&<dialog ref={dialogRef} className={styles.dialog} aria-labelledby={titleId} onCancel={event=>{event.preventDefault();closeEditor();}}>
      <span className={styles.heroIcon}><SettingsIcon name="signature"/></span>
      <form className={styles.editor} onSubmit={save}>
        <div className={styles.sheetBody}>
        <header className={styles.editorTitle}>
          <h2 id={titleId} tabIndex={-1}>{rule.title}</h2>
          <span className={styles.moduleLabel}>{rule.module}</span>
          <small className={styles.ruleRevision}>Rule {rule.revision?("#"+rule.revision):"not saved"}</small>
        </header>
        <label className={styles.switchRow}>
          <strong>Require signature</strong>
          <input type="checkbox" className={styles.switch} checked={draft.requireSignature} onChange={event=>patchDraft({requireSignature:event.target.checked})} disabled={busy}/>
        </label>
        <fieldset className={styles.fieldset} disabled={busy}>
          <legend>Approval workflow</legend>
          <div className={styles.modes}>
            {APPROVAL_MODES.map(mode=><label key={mode.key} className={styles.mode} data-active={draft.mode===mode.key}>
              <span className={styles.modeIcon}><SettingsIcon name={mode.key}/></span>
              <strong>{mode.label}</strong>
              <input type="radio" name="approval-mode" value={mode.key} aria-label={mode.label} title={mode.description} checked={draft.mode===mode.key} onChange={()=>patchDraft({mode:mode.key})}/>
              <span className={styles.modeIndicator} aria-hidden="true">{draft.mode===mode.key&&<SettingsIcon name="check"/>}</span>
            </label>)}
          </div>
        </fieldset>
        <fieldset className={styles.fieldset} disabled={busy}>
          <legend>Approvers <span className={styles.count}>{draft.memberIds.length}/30</span></legend>
          <label className={styles.search}><SettingsIcon name="search"/><input aria-label="Search team members" value={memberSearch} onChange={event=>setMemberSearch(event.target.value)} placeholder="Search name or department" disabled={draft.memberIds.length>=30}/></label>
          {memberSearch.trim()&&<div className={styles.memberResults}>
            {candidates.length?candidates.map(member=><button type="button" key={member.id} onClick={()=>addMember(member.id)}><span><strong>{member.name}</strong><small>{member.department}</small></span><b>+</b></button>):<p className={styles.muted}>No matching available users.</p>}
          </div>}
          {!memberSearch.trim()&&draft.memberIds.length===0&&<div className={styles.empty}><SettingsIcon name="userPlus"/>No approvers selected</div>}
          <div className={styles.approverList}>
            {draft.memberIds.map((id,index)=>{
              const member=byId.get(id), previous=rule.approvers.find(a=>a.memberId===id);
              return <div className={styles.approver} key={id}>
                <span className={styles.ordinal}>{draft.mode==="sequential"?index+1:<SettingsIcon name="check"/>}</span>
                <div className={styles.person}><strong>{member?.name||previous?.label||id}</strong><small>{member?member.department:"Unavailable — remove to save"}</small></div>
                {draft.mode==="sequential"&&<div className={styles.move}><button type="button" aria-label={"Move "+(member?.name||id)+" up"} onClick={()=>moveMember(index,-1)} disabled={index===0}><SettingsIcon name="up"/></button><button type="button" aria-label={"Move "+(member?.name||id)+" down"} onClick={()=>moveMember(index,1)} disabled={index===draft.memberIds.length-1}><SettingsIcon name="down"/></button></div>}
                <button type="button" className={styles.remove} onClick={()=>patchDraft({memberIds:draft.memberIds.filter(value=>value!==id)})} aria-label={"Remove "+(member?.name||id)}><SettingsIcon name="x"/></button>
              </div>;
            })}
          </div>
        </fieldset>
        <div className={styles.history}>
          <button type="button" className={styles.historyToggle} onClick={()=>setHistoryOpen(value=>!value)} aria-expanded={historyOpen}><strong><SettingsIcon name="history"/>Configuration history</strong><span>{rule.history.length} recent <SettingsIcon name={historyOpen?"up":"down"}/></span></button>
          {historyOpen&&(rule.history.length?rule.history.map(row=><div key={row.revision} className={styles.historyRow}><div><strong>Revision #{row.revision} · {row.requireSignature?"Required":"Not required"}</strong><small>{modeTitle(row.mode)} · {row.approvers.length} approver(s) · {row.updatedBy}</small><small>{row.approvers.map((a,i)=>row.mode==="sequential"?`${i+1}. ${a.label}`:a.label).join(" · ")||"No approvers"}</small></div><time>{timestamp(row.updatedAt)}</time></div>):<p className={styles.muted}>No saved revisions yet.</p>)}
        </div>
        </div>
        <div className={styles.footer}>
          {error&&<p className={styles.error} role="alert">{error}</p>}
          {notice&&<div className={styles.saved} role="status"><SettingsIcon name="check"/>{notice}</div>}
          <div className={styles.actions}>
            <button type="button" className={styles.cancel} onClick={closeEditor} disabled={busy}>Cancel</button>
            <button className={styles.save} type="submit" disabled={busy||!changed||missing||(draft.requireSignature&&draft.memberIds.length===0)}>{busy?"Saving…":"Save Settings"}</button>
          </div>
        </div>
      </form>
    </dialog>}
  </div>;
}

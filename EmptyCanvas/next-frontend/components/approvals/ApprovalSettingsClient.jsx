"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { APPROVAL_MODES } from "../../lib/approval-settings-policy.mjs";
import styles from "./ApprovalSettings.module.css";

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
    lock:<><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></>,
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
  const editorRef=useRef(null);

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
      const first=data.rules[0];
      if(first){setSelected(first.actionKey);setDraft(draftFrom(first));}
    }).catch(err=>{if(live)setError(err.message);}).finally(()=>{if(live)setLoading(false);});
    return ()=>{live=false;};
  },[]);

  function pickRule(row) {
    if(busy)return;
    if(row.actionKey===selected){if(window.matchMedia("(max-width: 760px)").matches)editorRef.current?.scrollIntoView({block:"start",behavior:"instant"});return;}
    if(changed&&!window.confirm("Discard unsaved rule changes?"))return;
    setSelected(row.actionKey);setDraft(draftFrom(row));setMemberSearch("");setError("");setNotice("");setHistoryOpen(false);
    if(window.matchMedia("(max-width: 760px)").matches)requestAnimationFrame(()=>editorRef.current?.scrollIntoView({block:"start",behavior:"instant"}));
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
      const active=data.rules.find(row=>row.actionKey===selected)||data.rules[0];
      setSelected(active?.actionKey||"");setDraft(active?draftFrom(active):null);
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
      setDraft(draftFrom(updated));setNotice(result.changed?"Approval rule saved. Existing records are unchanged.":"Rule is already up to date.");
    }catch(err){setError(err.message);}finally{setBusy(false);}
  }

  const missing=draft?.memberIds.some(id=>!byId.has(id));
  const candidates=draft?members.filter(member=>!draft.memberIds.includes(member.id)&&
    (member.name+" "+member.department).toLowerCase().includes(memberSearch.toLowerCase().trim())).slice(0,12):[];
  const enabledCount=rules.filter(item=>item.requireSignature).length;

  return <div className={styles.root}>
    <div className={styles.heading}>
      <div className={styles.headingCopy}>
        <span className={styles.eyebrow}><SettingsIcon name="shield"/> APPROVAL GOVERNANCE</span>
        <h1>Signature &amp; Approval Settings</h1><p>Set who signs each operation, and in which order.</p>
      </div>
      <button className={styles.refresh} type="button" onClick={refresh} disabled={loading||busy} title="Refresh settings" aria-label="Refresh settings"><SettingsIcon name="refresh"/></button>
    </div>
    <div className={styles.info}><SettingsIcon name="lock"/><div><strong>Orders Review · Active pilot</strong><span>Enabled rules apply to new Request Products, Withdraw Products and Request Maintenance orders only. Existing orders keep their original workflow. Other modules remain configuration only.</span></div></div>
    <div className={styles.metrics}>
      <div><span>Operations</span><strong>{loading?"—":rules.length}</strong></div>
      <div><span>Signature required</span><strong>{loading?"—":enabledCount}</strong></div>
      <div><span>Not required</span><strong>{loading?"—":rules.length-enabledCount}</strong></div>
    </div>
    {error?<p className={styles.error} role="alert">{error}</p>:null}
    {loading?<div className={styles.loading} role="status">Loading approval settings…</div>:null}
    {!loading&&(!rules.length)?<div className={styles.loading}>No rules are available. Use Refresh to try again.</div>:null}
    {!loading&&rules.length>0&&<div className={styles.layout}>
      <aside className={styles.operationList} aria-label="Approval operations">
        <div className={styles.panelTitle}><h2>Operations</h2><span>{rules.length}</span></div>
        <label className={styles.search}><SettingsIcon name="search"/><input aria-label="Search operations" placeholder="Search operations" value={search} onChange={event=>setSearch(event.target.value)}/></label>
        {grouped.map(([module,items])=><div className={styles.group} key={module}><h3>{module}</h3>
          {items.map(item=><button type="button" key={item.actionKey} className={styles.operation} data-active={selected===item.actionKey} aria-pressed={selected===item.actionKey} disabled={busy} onClick={()=>pickRule(item)}>
            <div><strong>{item.title}</strong><small>{item.requireSignature?"Signature required":"Not required"}</small></div><span className={styles.dot} data-enabled={item.requireSignature}/><SettingsIcon name="arrow"/>
          </button>)}
        </div>)}
        {grouped.length===0&&<p className={styles.muted}>No matching operations.</p>}
      </aside>
      {draft&&rule&&<form ref={editorRef} className={styles.editor} onSubmit={save}>
        <div className={styles.editorTitle}>
          <span className={styles.heroIcon}><SettingsIcon name="signature"/></span>
          <div><span className={styles.eyebrow}>{rule.module}</span><h2>{rule.title}</h2><small>Rule {rule.revision?("#"+rule.revision):"not saved"}</small></div>
        </div>
        <label className={styles.switchRow}>
          <div><strong>Require signature</strong><small>Sign &amp; Approve is mandatory when this rule is integrated.</small></div>
          <input type="checkbox" className={styles.switch} checked={draft.requireSignature} onChange={event=>patchDraft({requireSignature:event.target.checked})} disabled={busy}/>
        </label>
        <fieldset className={styles.fieldset} disabled={busy}>
          <legend>Approval workflow</legend>
          <div className={styles.modes}>
            {APPROVAL_MODES.map(mode=><label key={mode.key} className={styles.mode} data-active={draft.mode===mode.key}>
              <input type="radio" name="approval-mode" value={mode.key} checked={draft.mode===mode.key} onChange={()=>patchDraft({mode:mode.key})}/>
              <span><strong>{mode.label}</strong><small>{mode.description}</small></span>
            </label>)}
          </div>
        </fieldset>
        <fieldset className={styles.fieldset} disabled={busy}>
          <legend>Approvers <span className={styles.count}>{draft.memberIds.length}/30</span></legend>
          <p className={styles.muted}>{draft.mode==="sequential"?"Use the arrows to set the signing order.":draft.mode==="parallel"?"All selected approvers must sign.":"Any one of the selected eligible approvers may sign."}</p>
          <label className={styles.search}><SettingsIcon name="search"/><input aria-label="Search team members" value={memberSearch} onChange={event=>setMemberSearch(event.target.value)} placeholder="Search name or department" disabled={draft.memberIds.length>=30}/></label>
          {memberSearch.trim()&&<div className={styles.memberResults}>
            {candidates.length?candidates.map(member=><button type="button" key={member.id} onClick={()=>addMember(member.id)}><span><strong>{member.name}</strong><small>{member.department}</small></span><b>+</b></button>):<p className={styles.muted}>No matching available users.</p>}
          </div>}
          {!memberSearch.trim()&&draft.memberIds.length===0&&<div className={styles.empty}>Search for a team member to add an approver.</div>}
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
        <div className={styles.note}><SettingsIcon name="shield"/><span>Approver selection does not grant module permissions. Only authorized users can sign when integration is activated. Saved approval cycles keep their original configuration.</span></div>
        {notice&&<div className={styles.saved} role="status"><SettingsIcon name="check"/>{notice}</div>}
        <div className={styles.actions}>
          <button type="button" className={styles.cancel} onClick={()=>{setDraft(draftFrom(rule));setError("");setNotice("");setMemberSearch("");}} disabled={busy||!changed}>Cancel</button>
          <button className={styles.save} type="submit" disabled={busy||!changed||missing||(draft.requireSignature&&draft.memberIds.length===0)}>{busy?"Saving…":"Save Settings"}</button>
        </div>
        <div className={styles.history}>
          <button type="button" className={styles.historyToggle} onClick={()=>setHistoryOpen(value=>!value)} aria-expanded={historyOpen}><strong>Configuration history</strong><span>{rule.history.length} recent <SettingsIcon name={historyOpen?"up":"down"}/></span></button>
          {historyOpen&&(rule.history.length?rule.history.map(row=><div key={row.revision} className={styles.historyRow}><div><strong>Revision #{row.revision} · {row.requireSignature?"Required":"Not required"}</strong><small>{modeTitle(row.mode)} · {row.approvers.length} approver(s) · {row.updatedBy}</small><small>{row.approvers.map((a,i)=>row.mode==="sequential"?`${i+1}. ${a.label}`:a.label).join(" · ")||"No approvers"}</small></div><time>{timestamp(row.updatedAt)}</time></div>):<p className={styles.muted}>No saved revisions yet.</p>)}
        </div>
      </form>}
    </div>}
  </div>;
}

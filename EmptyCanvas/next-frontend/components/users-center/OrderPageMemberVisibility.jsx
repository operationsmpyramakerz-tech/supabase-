"use client";

import { useEffect, useId, useState } from "react";
import { requestJson, usersCenterMutation } from "./usersCenterClientShared";
import styles from "./OrderPageMemberVisibility.module.css";

const sort = ids=>[...ids].sort();
const key = state=>JSON.stringify([state.enabled,sort(state.enabled ? state.memberIds : [])]);
export default function OrderPageMemberVisibility({member,page,protect}) {
  const uid=useId();
  const [saved,setSaved]=useState(null), [draft,setDraft]=useState(null), [members,setMembers]=useState([]);
  const [search,setSearch]=useState(""), [error,setError]=useState(""), [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false), [attempt,retry]=useState(0);
  const review=page==="orders.review";
  useEffect(()=>{
    let live=true;
    setDraft(null);setSaved(null);setError("");setNotice("");
    requestJson(`/next/api/users-center/order-page-members?id=${encodeURIComponent(member.id)}&page=${encodeURIComponent(page)}`)
      .then(data=>{if(live){setSaved(data.settings);setDraft(data.settings);setMembers(data.members);}})
      .catch(failure=>{if(live)setError(failure.message);});
    return ()=>{live=false;};
  },[member.id,page,attempt]);

  function save(){
    if(busy||!draft||!saved||key(draft)===key(saved))return;
    const message=!draft.enabled && review ? `Remove ${member.name}'s Orders Review supervision assignments?`
      : draft.enabled ? `Set ${member.name}'s order visibility for this page to the selected users?`
      : `Restore ${member.name}'s existing visibility rules for this page?`;
    protect({title:"Save order visibility",message},async()=>{
      setBusy(true);setError("");setNotice("");
      try{
        const data=await usersCenterMutation("order-page-members-save",{memberId:member.id,page,settings:draft});
        setSaved(data.settings);setDraft(data.settings);setNotice("Order visibility saved.");
      }catch(failure){setError(failure.message);}finally{setBusy(false);}
    });
  }
  const selected=new Set(draft?.memberIds||[]);
  const q=search.trim().toLowerCase();
  // Keep removed directory entries visible so the administrator can clear
  // them rather than silently dropping them in an unrelated save.
  const known=new Set(members.map(item=>item.id));
  const choices=[...members,...[...selected].filter(id=>!known.has(id)).map(id=>({id,name:`Unavailable user (${id})`,department:""}))]
    .filter(item=>!q||`${item.name} ${item.department||""}`.toLowerCase().includes(q))
    .sort((a,b)=>a.name.localeCompare(b.name));
  return <section className={`ua-page-preferences-panel ${styles.panel}`} aria-label="Order visibility">
    <div className="ua-page-preferences-heading"><div><strong>Order visibility</strong><p>Choose whose orders {member.name} can open on this page.</p></div></div>
    {!draft&&!error?<p role="status" className={styles.hint}>Loading order visibility…</p>:null}
    {draft?<><label htmlFor={uid} className={styles.switchRow}><span><strong>Limit to selected users</strong><small>{review ? "Off removes Orders Review supervision, not just the filter." : "Off keeps the page’s existing visibility rules."}</small></span>
      <span className="ua-switch"><input id={uid} type="checkbox" checked={draft.enabled} disabled={busy} onChange={event=>{setNotice("");setDraft({...draft,enabled:event.target.checked});}}/><span/></span>
    </label>
    {draft.enabled ? <div className={styles.picker}>
      <label htmlFor={uid+"-search"}><strong>Order owners</strong><small>{selected.size} selected</small></label>
      <input id={uid+"-search"} placeholder="Search name or department" value={search} onChange={event=>setSearch(event.target.value)}/>
      {!selected.size?<p className={styles.hint}>No users selected means no orders are visible.</p>:null}
      <div className={styles.list}>{choices.length ? choices.map(item=>
        <label key={item.id}><span><strong>{item.name}</strong><small>{item.id===member.id?"This user":item.department}</small></span>
          <input type="checkbox" checked={selected.has(item.id)} disabled={busy||(!selected.has(item.id)&&selected.size>=500)} onChange={()=>{
            setNotice("");
            const ids=new Set(draft.memberIds);if(ids.has(item.id))ids.delete(item.id);else ids.add(item.id);
            setDraft({...draft,memberIds:[...ids]});
          }}/>
        </label>):<p className={styles.hint}>No matching users.</p>}</div>
      <p className={styles.hint}>Existing page and action permissions still apply.</p>
    </div>:null}
    <button type="button" className="ua-btn ua-btn--dark" disabled={busy||key(draft)===key(saved)} onClick={save}>{busy?"Saving…":"Save Order Visibility"}</button></>:null}
    {notice?<p role="status" className={styles.hint}>{notice}</p>:null}
    {error?<p role="alert" className="ua-form-error">{error}</p>:null}
    {!draft&&error?<button type="button" className="ua-mini-btn" onClick={()=>retry(n=>n+1)}>Retry</button>:null}
  </section>;
}

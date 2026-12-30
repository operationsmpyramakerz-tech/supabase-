"use client";

import { useEffect,useRef,useState } from "react";
import EventIcon from "./EventIcon";
import EventStaffingSheet from "./EventStaffingSheet";
import styles from "./EventStaffingDailyPlan.module.css";
import { STAFFING_ROLES } from "../../lib/event-staffing.mjs";

const NEW_ROLE = "add-new-role";
const money = value => new Intl.NumberFormat("en-EG",{minimumFractionDigits:0,maximumFractionDigits:2}).format(value) + " EGP";
const roleIcon = key => ({instructor:"award",usher:"user",organizer:"clipboard"})[key] || "briefcase";

function RolePicker({roles,value,onChange,disabled}) {
  const [open,setOpen]=useState(false);
  const [search,setSearch]=useState("");
  const root=useRef(null),trigger=useRef(null),field=useRef(null);
  const options=roles.filter(r=>r.label.toLowerCase().includes(search.trim().toLowerCase()));
  const selected=roles.find(r=>r.id===value);
  useEffect(()=>{
    if(!open) return;
    field.current?.focus();
    const outside=e=>{if(!root.current?.contains(e.target)) setOpen(false);};
    const escape=e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();setOpen(false);trigger.current?.focus();}};
    document.addEventListener("pointerdown",outside);
    document.addEventListener("keydown",escape,true);
    return ()=>{document.removeEventListener("pointerdown",outside);document.removeEventListener("keydown",escape,true);};
  },[open]);
  function choose(key){onChange(key);setOpen(false);trigger.current?.focus();}
  return <div ref={root} className={styles.picker}>
    <button ref={trigger} type="button" className={styles.pickButton} disabled={disabled} aria-label="Select a role" aria-expanded={open} onClick={()=>{setOpen(!open);setSearch("");}}>
      <span className={styles.roleIcon}><EventIcon name={value===NEW_ROLE?"plus-circle":roleIcon(value)}/></span>
      <strong>{selected?.label || (value===NEW_ROLE?"New role":"Select a role")}</strong><EventIcon name="chevron-down"/>
    </button>
    {open && <div className={styles.menu}>
      <div className={styles.search}><EventIcon name="search"/><input ref={field} type="search" placeholder="Search roles" aria-label="Search roles" value={search} onChange={e=>setSearch(e.target.value)}/></div>
      <div className={styles.options}>
        {options.map(r=><button key={r.id} type="button" className={styles.option} aria-pressed={r.id===value} onClick={()=>choose(r.id)}>
          <span className={styles.roleIcon}><EventIcon name={roleIcon(r.id)}/></span><strong>{r.label}</strong>{r.id===value&&<EventIcon name="check"/>}
        </button>)}
        {!options.length && <span className={styles.note}>No matching roles</span>}
      </div>
      <button type="button" className={styles.newRole} onClick={()=>choose(NEW_ROLE)}><EventIcon name="plus-circle"/>Add new role</button>
    </div>}
  </div>;
}

export default function EventStaffingDailyPlan({ data, busy, save, selectedRole, onSelect, roleInvitations, saveError, clearError }) {
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState("");
  const [label, setLabel] = useState("");
  const [number, setNumber] = useState("");
  const [cost,setCost] = useState("");
  const [expected, setExpected] = useState(null);
  const [expectedCost,setExpectedCost] = useState(null);
  const roles = [...STAFFING_ROLES, ...(data.dailyRoles || []).map(row => ({ id: `daily:${row.id}`, label: row.label }))];
  const needs = new Map(data.needs.map(row => [row.role,row]));
  const rows = roles.filter(item => (needs.get(item.id)?.needed || 0) > 0).map(item => ({ ...item, ...needs.get(item.id) }));
  const item = rows.find(r=>r.id===selectedRole);
  const canEdit = data.editable && data.dailyRolesReady && data.costReady;
  const isNew = role === NEW_ROLE;
  const amount=Number(cost);
  const validCost=cost.trim()!=="" && /^\d+(?:\.\d{1,2})?$/.test(cost.trim()) && amount>=0 && amount<=1000000;
  const valid = role && number !== "" && Number.isInteger(Number(number)) && Number(number) >= (isNew ? 1 : 0)
    && Number(number) <= 100 && (!isNew || label.trim().length >= 2) && (Number(number)===0 || validCost);
  function choose(key) {
    const current = needs.get(key);
    setRole(key); setLabel(""); setNumber(current?.needed > 0 ? String(current.needed) : ""); setExpected(current?.needed ?? null);
    setCost(current?.unit_cost == null ? "" : String(current.unit_cost));setExpectedCost(current?.unit_cost == null ? null : Number(current.unit_cost));
  }
  function start(key = "") { clearError?.(); choose(key); setEditing(true); }
  function closeSheet() { if(busy) return; setEditing(false); clearError?.(); if(item) onSelect(null); }
  function cancelEdit() { if(busy) return; setEditing(false); clearError?.(); }
  async function submit(e) {
    e.preventDefault();
    if (!canEdit || busy || !valid) return;
    const saved = await save("daily-plan", {
      role: isNew ? null : role, label: isNew ? label : null, needed: Number(number), expected,
      unitCost:Number(number)===0 ? null : amount, expectedCost,
    });
    if (saved) {setEditing(false);if(Number(number)===0 && selectedRole===role) onSelect(null);}
  }
  const total=rows.reduce((sum,r)=>sum+(r.unit_cost==null?0:Number(r.unit_cost)*r.needed),0);
  const incomplete=rows.some(r=>r.unit_cost==null);
  const form=editing && <form className="event-staffing-assign" onSubmit={submit}>
    {!item && <div className={styles.field}><span>Role</span><RolePicker roles={roles} value={role} onChange={choose} disabled={busy}/></div>}
    {isNew && <label>New role name<input value={label} required minLength={2} maxLength={48} disabled={busy}
      placeholder="e.g. Photographer" onChange={e => setLabel(e.target.value)} /></label>}
    <div className={styles.fields}>
      <label>Required for the day<input type="number" inputMode="numeric" min={isNew ? 1 : 0} max={100} step={1}
        required value={number} disabled={busy} onChange={e => setNumber(e.target.value)} /></label>
      <label>Cost / person (EGP)<input type="number" inputMode="decimal" min="0" max="1000000" step="0.01"
        required={Number(number)!==0} value={cost} disabled={busy} placeholder="0.00" onChange={e=>setCost(e.target.value)}/></label>
    </div>
    <div className={styles.total}><span>Estimated cost</span><strong>{validCost && number!=="" && Number(number)>=0?money(Number(number)*amount):"—"}</strong></div>
    {saveError && <p className="event-staffing-error" role="alert">{saveError}</p>}
    <div className="event-staffing-shift-actions">
      <button type="button" disabled={busy} onClick={cancelEdit}>Cancel</button>
      <button type="submit" className="event-staffing-primary" disabled={busy || !valid}>{expected > 0 && number !== "" && Number(number) === 0 ? "Remove requirement" : "Save requirement"}</button>
    </div>
  </form>;
  return <section className={styles.plan} aria-label="Daily staffing requirements">
      {canEdit && <header className={styles.heading}>
        <button type="button" className={styles.addRole} disabled={busy} aria-haspopup="dialog" onClick={() => start()}>
          <span className={styles.addRolePlus} aria-hidden="true">+</span> Add role
        </button>
      </header>}
      {(!data.dailyRolesReady || !data.costReady) && <p className={styles.note}>Apply the Staffing Role Costs SQL update to edit this plan.</p>}
      {rows.length>0 && <ul className={styles.list}>{rows.map(r=><li key={r.id}>
        <button type="button" className={styles.roleCard} disabled={busy} aria-haspopup="dialog" onClick={()=>{clearError?.();setEditing(false);onSelect(r.id);}}>
          <span className={styles.roleCardHeader}>
            <span className={styles.roleCardIcon}><EventIcon name={roleIcon(r.id)}/></span>
            <strong>{r.label}</strong>
            <span className={styles.roleCardArrow} aria-hidden="true"><EventIcon name="chevron-right"/></span>
          </span>
          <span className={styles.roleCardMetrics}>
            <span><small>Required</small><strong>{r.needed}</strong></span>
            <span><small>Per person</small><strong>{r.unit_cost==null?"—":money(r.unit_cost)}</strong></span>
            <span><small>Total</small><strong>{r.unit_cost==null?"—":money(Number(r.unit_cost)*r.needed)}</strong></span>
          </span>
        </button>
      </li>)}</ul>}
      {rows.length>0 && <div className={`${styles.total} ${styles.dailyTotal}`}>
        <span className={styles.totalIcon} aria-hidden="true"><EventIcon name="credit-card"/></span>
        <span className={styles.totalLabel}>{incomplete?"Known estimated cost":"Daily estimated cost"}</span><strong>{money(total)}</strong>
      </div>}
    {(item || editing) && <EventStaffingSheet
      title={item ? (editing ? "Edit " + item.label : item.label) : "Add role"}
      icon={item ? roleIcon(item.id) : "user-plus"} busy={busy} onClose={closeSheet}
      onEdit={item && canEdit && !editing ? ()=>start(item.id) : undefined}>
      {item && !editing && <>
        <div className={styles.detailCard}>
          <div className={styles.roleCostHero}>
            <span className={styles.roleCostIcon}><EventIcon name="credit-card"/></span>
            <div><small>Estimated role cost</small><strong>{item.unit_cost==null?"—":money(Number(item.unit_cost)*item.needed)}</strong></div>
          </div>
          <dl className={styles.roleFacts}>
            <div><dt><EventIcon name="user"/>Required</dt><dd>{item.needed}</dd></div>
            <div><dt><EventIcon name="credit-card"/>Cost / person</dt><dd>{item.unit_cost==null?"Not set":money(item.unit_cost)}</dd></div>
          </dl>
        </div>
        {saveError && <p className="event-staffing-error" role="alert">{saveError}</p>}
      </>}
      {item && roleInvitations && <div className={styles.roleInvitations} hidden={editing}>{roleInvitations}</div>}
      {form}
    </EventStaffingSheet>}
  </section>;
}

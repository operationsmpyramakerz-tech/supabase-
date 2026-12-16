"use client";

import { useState } from "react";
import EventIcon from "./EventIcon";
import styles from "./EventStaffingDailyPlan.module.css";
import { STAFFING_ROLES, staffingCoverage } from "../../lib/event-staffing.mjs";

const NEW_ROLE = "add-new-role";

export default function EventStaffingDailyPlan({ data, busy, save }) {
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState("");
  const [label, setLabel] = useState("");
  const [number, setNumber] = useState("");
  const [expected, setExpected] = useState(null);
  const [message, setMessage] = useState("");
  const roles = [...STAFFING_ROLES, ...(data.dailyRoles || []).map(row => ({ id: `daily:${row.id}`, label: row.label }))];
  const needs = new Map(data.needs.map(row => [row.role, row.needed]));
  const rows = roles.filter(item => (needs.get(item.id) || 0) > 0).map(item => {
    const needed = needs.get(item.id);
    return { ...item, needed, ...staffingCoverage(data.assignments, item.id, needed) };
  });
  const canEdit = data.editable && data.dailyRolesReady;
  const isNew = role === NEW_ROLE;
  const valid = role && number !== "" && Number.isInteger(Number(number)) && Number(number) >= (isNew ? 1 : 0)
    && Number(number) <= 100 && (!isNew || label.trim().length >= 2);
  function choose(key) {
    const current = needs.get(key) ?? null;
    setRole(key); setLabel(""); setNumber(current > 0 ? String(current) : ""); setExpected(current);
  }
  function start(key = "") {
    choose(key); setMessage(""); setEditing(true);
  }
  async function submit(e) {
    e.preventDefault();
    if (!canEdit || busy || !valid) return;
    const saved = await save("daily-plan", {
      role: isNew ? null : role, label: isNew ? label : null,
      needed: Number(number), expected,
    });
    if (saved) {
      setEditing(false);
      setMessage(Number(number) === 0 ? "Day requirement removed." : "Day requirement saved.");
    }
  }

  return <section className={styles.plan} aria-label="Daily staffing requirements">
    <header className={styles.heading}>
      <div><h4>Daily requirements</h4><p>Whole-day headcount, separate from station assignments.</p></div>
      {canEdit && !editing && <button type="button" className="event-staffing-primary" disabled={busy} onClick={() => start()}>
        <EventIcon name="plus-circle" /> Add requirement
      </button>}
    </header>
    {!data.dailyRolesReady && <p className={styles.note}>Apply the Daily Staffing SQL update to edit this plan.</p>}
    {rows.length === 0 ? <p className={styles.note}>No requirements for this day yet.</p> :
      <ul className={styles.list}>
        {rows.map(item => <li key={item.id}>
          <div><strong>{item.label}</strong><p>{item.needed} required · {item.confirmed} confirmed · {item.missing} remaining</p></div>
          {canEdit && <button type="button" aria-label={`Edit ${item.label} requirement`} disabled={busy} onClick={() => start(item.id)}>Edit</button>}
        </li>)}
      </ul>}
    {editing && <form className="event-staffing-assign" onSubmit={submit}>
      <label>Role<select autoFocus value={role} required disabled={busy} onChange={e => choose(e.target.value)}>
        <option value="">Select a role</option>
        {roles.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        <option value={NEW_ROLE}>+ Add new role</option>
      </select></label>
      {isNew && <label>New role name<input value={label} required minLength={2} maxLength={48} disabled={busy}
        placeholder="e.g. Photographer" onChange={e => setLabel(e.target.value)} /></label>}
      <label>Required for the day<input type="number" inputMode="numeric" min={isNew ? 1 : 0} max={100} step={1}
        required value={number} disabled={busy} onChange={e => setNumber(e.target.value)} /></label>
      {expected > 0 && <small>Set to 0 to remove this requirement for the selected day.</small>}
      <div className="event-staffing-shift-actions">
        <button type="button" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
        <button type="submit" className="event-staffing-primary" disabled={busy || !valid}>Save requirement</button>
      </div>
    </form>}
    {message && <p role="status" className={styles.note}>{message}</p>}
  </section>;
}

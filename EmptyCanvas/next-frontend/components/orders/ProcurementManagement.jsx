"use client";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ClassicOrderIcon from "./ClassicOrderIcon";

const ICON = { edit: "edit-2", delete: "trash-2", archive: "archive", restore: "rotate-ccw" };
const LABEL = { edit: "Edit", delete: "Delete", archive: "Archive", restore: "Restore" };
const PROMPT = {
  edit: "Adjust the quantities sent to Procurement. The original order and stock will not change.",
  delete: "Remove this unpurchased referral from Procurement? The original order stays in Warehouse and can be sent again.",
  archive: "Move this completed referral to Archive? Its purchase and receipt history will stay intact.",
  restore: "Move this referral back to Delivered?",
};

export default function ProcurementManagement({ order, permissions, busy, onManage, menuTarget }) {
  const [action, setAction] = useState("");
  const [draft, setDraft] = useState({});
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const opener = useRef(null);
  const menu = useRef(null);
  const form = useRef(null);
  const menuId = useId();
  const actions = [
    permissions.edit && order.canEdit && Object.keys(order.editLimits || {}).length && "edit",
    permissions.archive && order.canArchive && "archive",
    permissions.archive && order.archived && "restore",
    permissions.delete && order.canDelete && "delete",
  ].filter(Boolean);
  const chosen = actions.includes(action) ? action : "";
  useEffect(() => {
    if (open) menu.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (chosen) {
      form.current?.scrollIntoView({ block: "nearest" });
      form.current?.focus({ preventScroll: true });
    }
  }, [chosen]);
  useEffect(() => {
    if (!open && !chosen) return undefined;
    function dismissPointer(event) {
      if (open && !opener.current?.contains(event.target) && !menu.current?.contains(event.target)) setOpen(false);
    }
    function dismissKey(event) {
      if (event.key !== "Escape" || (!open && busy)) return;
      event.preventDefault();
      event.stopPropagation();
      if (open) setOpen(false);
      else setAction("");
      opener.current?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", dismissPointer, true);
    document.addEventListener("keydown", dismissKey, true);
    return () => {
      document.removeEventListener("pointerdown", dismissPointer, true);
      document.removeEventListener("keydown", dismissKey, true);
    };
  }, [open, chosen, busy]);
  if (!order.manageRevision || !actions.length || !menuTarget) return null;
  const limit = order.editLimits || {};
  const editable = order.items.filter(item => Number(limit[item.id]) > 0);
  const changes = editable.filter(item => Number(draft[item.id]) !== Number(item.qty));
  const valid = changes.length > 0 && changes.every(item => {
    const count = Number(draft[item.id]);
    return Number.isFinite(count) && count > 0 && count <= Number(limit[item.id]);
  });
  function choose(next) {
    setError(""); setOpen(false); setAction(next);
    if (!next) opener.current?.focus({ preventScroll: true });
    if (next === "edit") setDraft(Object.fromEntries(editable.map(item => [item.id, String(item.qty)])));
  }
  return <>
    {createPortal(<div className="co-modal-more procurement-header-actions"
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <button ref={opener} type="button" className="co-modal-more-btn" aria-label="Order actions"
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        disabled={busy} onClick={() => setOpen(value => !value)}
        onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); } }}>
        <span className="co-modal-more-dots" aria-hidden="true">⋮</span>
      </button>
      {open ? <div className="co-modal-more-panel" ref={menu} id={menuId} role="menu" aria-label="Order actions"
        onKeyDown={event => {
          const items = [...menu.current.querySelectorAll('[role="menuitem"]')];
          const index = items.indexOf(document.activeElement);
          const next = event.key === "ArrowDown" ? (index + 1) % items.length
            : event.key === "ArrowUp" ? (index - 1 + items.length) % items.length
            : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
          if (next >= 0) { event.preventDefault(); items[next]?.focus(); }
        }}>
        {actions.map(next => <button type="button" role="menuitem" key={next} disabled={busy} tabIndex={-1}
          className={`co-modal-more-item${next === "delete" ? " co-modal-more-item--danger" : ""}`}
          onClick={() => choose(next)}><ClassicOrderIcon name={ICON[next]} /><span>{LABEL[next]}</span></button>)}
      </div> : null}
    </div>, menuTarget)}
    {chosen ? <section className="procurement-management" aria-label="Manage procurement referral">
      <form ref={form} tabIndex={-1} onSubmit={async event => {
        event.preventDefault();
        if (busy || (chosen === "edit" && !valid)) return;
        setError("");
        try {
          const quantities = chosen === "edit"
            ? Object.fromEntries(changes.map(item => [item.id, Number(draft[item.id])])) : undefined;
          await onManage(chosen, quantities);
        } catch (failure) { setError(failure.message || "Could not save the referral."); }
      }}>
        <p>{PROMPT[chosen]}</p>
        {chosen === "edit" ? editable.map(item => <label className="procurement-edit-quantity" key={item.id}>
          <span>{item.name}<small>Max {limit[item.id]}</small></span>
          <input type="number" inputMode="decimal" aria-label={`Quantity for ${item.name}`}
            min="0.000001" step="0.000001" max={limit[item.id]} value={draft[item.id] ?? ""}
            onChange={event=>setDraft(previous=>({...previous,[item.id]:event.target.value}))} required disabled={busy}/>
        </label>) : null}
        {error ? <p className="oh-error" role="alert">{error}</p> : null}
        <div className="procurement-management-buttons">
          <button type="button" disabled={busy} onClick={()=>choose("")}>Cancel</button>
          <button className={chosen === "delete" ? "procurement-delete-confirm" : ""} type="submit"
            disabled={busy || (chosen === "edit" && !valid)}>
            {busy ? "Saving…" : chosen === "edit" ? "Save Quantities" : `Confirm ${LABEL[chosen]}`}
          </button>
        </div>
      </form>
    </section> : null}
  </>;
}

"use client";
import { useState } from "react";

const LABEL = { edit: "Edit", delete: "Delete", archive: "Archive", restore: "Restore" };
const PROMPT = {
  edit: "Adjust the quantities sent to Procurement. The original order and stock will not change.",
  delete: "Remove this unpurchased referral from Procurement? The original order stays in Warehouse and can be sent again.",
  archive: "Move this completed referral to Archive? Its purchase and receipt history will stay intact.",
  restore: "Move this referral back to Delivered?",
};

export default function ProcurementManagement({ order, permissions, busy, onManage }) {
  const [action, setAction] = useState("");
  const [draft, setDraft] = useState({});
  const [error, setError] = useState("");
  const actions = [
    permissions.edit && order.canEdit && Object.keys(order.editLimits || {}).length && "edit",
    permissions.delete && order.canDelete && "delete",
    permissions.archive && order.canArchive && "archive",
    permissions.archive && order.archived && "restore",
  ].filter(Boolean);
  if (!order.manageRevision || !actions.length) return null;
  const chosen = actions.includes(action) ? action : "";
  const limit = order.editLimits || {};
  const editable = order.items.filter(item => Number(limit[item.id]) > 0);
  const changes = editable.filter(item => Number(draft[item.id]) !== Number(item.qty));
  const valid = changes.length > 0 && changes.every(item => {
    const count = Number(draft[item.id]);
    return Number.isFinite(count) && count > 0 && count <= Number(limit[item.id]);
  });
  function choose(next) {
    setError(""); setAction(next);
    if (next === "edit") setDraft(Object.fromEntries(editable.map(item => [item.id, String(item.qty)])));
  }
  return <section className="procurement-management" aria-label="Manage procurement referral">
    {!chosen ? <div className="procurement-management-buttons">{actions.map(next =>
      <button type="button" key={next} disabled={busy} onClick={()=>choose(next)}>{LABEL[next]}</button>)}</div> : (
      <form onSubmit={async event => {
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
    )}
  </section>;
}

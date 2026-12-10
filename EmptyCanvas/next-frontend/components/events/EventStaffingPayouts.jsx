"use client";
import { useEffect, useState } from "react";
import EventIcon from "./EventIcon";
import { attendedForPayout, parsePayoutAmount, paymentSheetRows, payoutMoney, readyForPayout } from "../../lib/event-staffing-payouts.mjs";

const cairoDay = () => new Intl.DateTimeFormat("sv-SE", { timeZone:"Africa/Cairo", year:"numeric", month:"2-digit", day:"2-digit" }).format(new Date());
const attendance = { present:"Present",late:"Late",absent:"Absent",excused:"Excused" };
const titles = { instructor:"Instructor",usher:"Usher",organizer:"Organizer" };
const time = value => String(value || "").slice(0,5);

function rowState(row) {
  if (row.state === "paid") return "Paid";
  if (row.state === "approved") return readyForPayout(row) ? "Approved" : "Recheck attendance";
  if (row.response === "declined" || ["excused","absent"].includes(row.attendance)) return "Not payable";
  if (row.attendance === "late") return "Review late arrival";
  if (row.attendance === "present") return row.amount == null ? "Set amount" : row.amount === 0 ? "No payment due" : "Awaiting approval";
  return "Attendance not recorded";
}
export default function EventStaffingPayouts({ event }) {
  const from = String(event.eventStartDate || "").slice(0,10);
  const to = String(event.eventEndDate || from).slice(0,10);
  const endpoint = `/next/api/events/${encodeURIComponent(event.id)}/payouts`;
  const [day,setDay] = useState(() => cairoDay() >= from && cairoDay() <= to ? cairoDay() : from);
  const [data,setData] = useState(null);
  const [stamp,refresh] = useState(0);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [edit,setEdit] = useState(null);
  const rows = data?.day === day ? data.rows : [];
  const loaded = data?.day === day;
  const canPrepare = loaded && data.canPrepare;
  const canAccount = loaded && data.canAccount;
  const canPrint = loaded && data.canPrint;
  const printable = paymentSheetRows(rows);
  const draftPresent = rows.filter(row => row.state === "draft" && row.attendance === "present"
    && attendedForPayout(row) && row.amount > 0);
  const total = printable.reduce((sum,row) => sum + row.amount,0);

  useEffect(() => {
    if (!day) return undefined;
    const controller = new AbortController();
    fetch(`${endpoint}?day=${encodeURIComponent(day)}`,{ cache:"no-store",signal:controller.signal })
      .then(async res => {
        const body = await res.json();
        if (!res.ok || !body.ok) throw new Error(body.error || "Could not load payouts.");
        if (!controller.signal.aborted) setData({ ...body,day });
      }).catch(err => { if (!controller.signal.aborted) setError(err.message || "Could not load payouts."); });
    return () => controller.abort();
  },[endpoint,day,stamp]);

  async function perform(action,payload,message) {
    if (busy) return;
    setBusy(true);setError("");setNotice("");
    try {
      const res = await fetch(endpoint,{ method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,day,payload}) });
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error(body.error || "Could not save this payout.");
      setEdit(null);setNotice(message);refresh(n=>n+1);
    } catch(err) { setError(err.message || "Could not save this payout."); }
    finally { setBusy(false); }
  }

  async function print() {
    if (busy || !canPrint || !printable.length) return;
    setBusy(true);setError("");setNotice("");
    try {
      const res = await fetch(`${endpoint}?day=${encodeURIComponent(day)}&format=pdf`,{cache:"no-store"});
      if (!res.ok) throw new Error((await res.json().catch(()=>null))?.error || "Could not prepare the payment sheet.");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await res.blob());
      link.download = `Event-Payment-Sheet-${day}.pdf`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      setNotice("PDF ready to print. No payouts were marked paid.");
    } catch (err) { setError(err.message || "Could not prepare the payment sheet."); }
    finally { setBusy(false); }
  }
  if (!from) return <p className="event-staffing-empty">Set the event dates before recording payouts.</p>;

  return <section className="event-staffing event-payouts" aria-label="Event team payouts">
    <div className="event-staffing-top">
      <div><h3>Team payouts</h3><p>Record arrival in Staffing. Then review the agreed amount here.</p></div>
      <label>Event day<input type="date" min={from} max={to} value={day} disabled={busy} onChange={e=>{
        if (e.target.value && e.target.value >= from && e.target.value <= to) {
          setDay(e.target.value);setEdit(null);setError("");setNotice("");
        }
      }} /></label>
    </div>
    {error ? <div className="event-staffing-error" role="alert">{error} <button type="button" onClick={()=>{setError("");refresh(n=>n+1);}}>Refresh</button></div> : null}
    {notice ? <p className="event-staffing-note" role="status">{notice}</p> : null}
    {!loaded && !error ? <p className="event-staffing-note" role="status">Loading payouts…</p> : null}
    {loaded ? <>
      <div className="event-payout-summary">
        <div><small>Approved and unpaid · {printable.length}</small><strong>EGP {payoutMoney(total)}</strong></div>
        {canPrint ? <button type="button" className="event-staffing-primary" disabled={busy || !printable.length} onClick={print}><EventIcon name="file-text" />Print Payment Sheet</button> : null}
      </div>
      {canAccount && draftPresent.length ? <button type="button" disabled={busy} onClick={()=>{
        const amount = draftPresent.reduce((sum,row)=>sum+row.amount,0);
        if (window.confirm(`Approve ${draftPresent.length} present payout(s) for EGP ${payoutMoney(amount)}? This does not record payment.`))
          perform("approve-present",{rows:draftPresent.map(row=>({id:row.id,expectedAmount:row.amount}))},"Present payouts approved.");
      }}>Approve present ({draftPresent.length})</button> : null}
      {canPrint ? <p className="event-staffing-note">The PDF includes approved unpaid rows only. Have each person sign after receiving the money.</p> : null}
      {!rows.length ? <p className="event-staffing-empty">No staffing assignments for this day.</p> : null}
      <div className="event-staffing-rows">{rows.map(row=>{
        const payload={id:row.id,expectedAmount:row.amount ?? null};
        const ready=readyForPayout(row);
        const status=rowState(row);
        return <article key={row.id} className="event-staffing-person">
          <div className="event-staffing-person-title"><div><strong>{row.name}</strong>
            <small>{titles[row.role] || row.role}{row.station ? ` · ${row.station}` : ""} · {time(row.start)}–{time(row.end)}</small></div>
            <span className={`event-staffing-state ${ready || row.state==="paid" ? "is-confirmed" : ""}`}>{status}</span>
          </div>
          <div className="event-payout-facts"><span>Attendance: <b>{attendance[row.attendance] || (row.response==="declined" ? "Declined" : "Not recorded")}</b></span>
            <strong>{row.amount==null ? "No amount set" : `EGP ${payoutMoney(row.amount)}`}</strong></div>
          {row.state==="paid" && row.paidAt ? <small>Recorded paid: {new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo", dateStyle:"medium"}).format(new Date(row.paidAt))}</small> : null}
          {edit?.id===row.id ? <form className="event-payout-rate" onSubmit={e=>{
            e.preventDefault();
            const amount=parsePayoutAmount(edit.value);
            if (amount===null) {setError("Enter a valid EGP amount with up to two decimals.");return;}
            perform("rate",{...payload,expectedAmount:edit.expected,amount},"Agreed amount saved.");
          }}>
            <label>Agreed amount (EGP)<input inputMode="decimal" type="text" maxLength={12} value={edit.value}
              onChange={e=>setEdit({...edit,value:e.target.value})} required disabled={busy} /></label>
            <button type="submit" className="event-staffing-primary" disabled={busy}>Save amount</button>
            <button type="button" onClick={()=>setEdit(null)} disabled={busy}>Cancel</button>
          </form> : <div className="event-staffing-shift-actions">
            {canPrepare && row.state==="draft" && row.response!=="declined" ? <button type="button" disabled={busy}
              onClick={()=>{setError("");setEdit({id:row.id,value:row.amount==null ? "" : (row.amount/100).toFixed(2),expected:row.amount ?? null});}}>Edit amount</button> : null}
            {canAccount && row.state==="draft" && row.attendance==="late" && attendedForPayout(row) && row.amount>0
              ? <button type="button" disabled={busy} onClick={()=>{
                if (window.confirm(`Approve ${row.name}'s late arrival at EGP ${payoutMoney(row.amount)}? This does not record payment.`))
                  perform("approve-late",payload,"Late arrival reviewed and approved.");
              }}>Review &amp; approve</button> : null}
            {canAccount && row.state==="approved" ? <button type="button" disabled={busy} onClick={()=>{
              if (window.confirm(`Reopen ${row.name}'s unpaid payout? It will be removed from new payment sheets.`))
                perform("reopen",payload,"Payout reopened.");
            }}>Reopen</button> : null}
            {canAccount && ready ? <button type="button" className="event-staffing-primary" disabled={busy} onClick={()=>{
              if (window.confirm(`Has ${row.name} received EGP ${payoutMoney(row.amount)} and signed the receipt?`))
                perform("mark-paid",payload,"Payment recorded.");
            }}>Mark Paid</button> : null}
          </div>}
        </article>;
      })}</div>
    </> : null}
  </section>;
}

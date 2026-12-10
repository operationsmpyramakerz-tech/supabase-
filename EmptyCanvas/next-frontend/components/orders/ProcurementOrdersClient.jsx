"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import ConnectedOrderStatusTabs from "./ConnectedOrderStatusTabs";
import OrdersEmptyState from "./OrdersEmptyState";
import OrderHandoffCard from "./OrderHandoffCard";
import { creatorPopoverPlacement } from "./UnifiedOrderCreatorPopover";
import HandoffOrderCreatorPopover from "./HandoffOrderCreatorPopover";
import HandoffOrderDetail from "./HandoffOrderDetail";
import OrdersListLoading from "./OrdersListLoading";
import { PROCUREMENT_TABS, procurementCardState } from "../../lib/procurement-status.mjs";

const detailPanel = "procurement-status-panel";
const keyFor = order => order.referralId;

export default function ProcurementOrdersClient({ initial, number, warehouse = false }) {
  const [orders, setOrders] = useState(initial.orders);
  const [tab, setTab] = useState(initial.tab ?? (warehouse ? "purchased" : "not_started"));
  const [cursor, setCursor] = useState(initial.cursor);
  const [access, setAccess] = useState({canPurchase:initial.canPurchase,canReceive:initial.canReceive});
  const [error, setError] = useState(initial.error || "");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [selectedNumber, setSelectedNumber] = useState(null);
  const [creator,setCreator] = useState(null);
  const pending = useRef(null);
  const posting = useRef(false);
  const selected = orders.find(order => keyFor(order) === selectedNumber);

  useEffect(()=>()=>pending.current?.abort(),[]);
  const close = useCallback(()=>{setSelectedNumber(null);setActionError("");},[]);
  async function load(nextTab = tab, append = false) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const switchTab = tab !== nextTab;
    if (switchTab) {setTab(nextTab);setOrders([]);setCursor(null);setCreator(null);close();}
    setBusy(true); setError("");
    const params = new URLSearchParams({tab:nextTab});
    if (number) params.set("number", number);
    if (append && cursor) params.set("cursor", cursor);
    if (warehouse) params.set("warehouse","1");
    try {
      const response = await fetch(`/next/api/orders/procurement?${params}`, { cache:"no-store", credentials:"same-origin", signal:controller.signal });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setOrders([]);setCursor(null);setAccess({});setCreator(null);close();
      }
      if (!response.ok || !Array.isArray(data.orders)) throw new Error(data.error || "Could not load orders.");
      setOrders(previous => append ? [...new Map([...previous,...data.orders].map(order=>[keyFor(order),order])).values()] : data.orders);
      setCursor(data.cursor);
      setAccess({canPurchase:data.canPurchase,canReceive:data.canReceive});
      if (!append) setSelectedNumber(previous => data.orders.some(order=>keyFor(order)===previous) ? previous : null);
    } catch (failure) {if (!controller.signal.aborted) setError(failure.message || "Could not load orders.");}
    finally {if (pending.current===controller) {pending.current=null;setBusy(false);}}
  }
  const action = selected?.state === "not_started" && access.canPurchase && !warehouse ? "purchase" :
    selected?.state === "purchased" && access.canReceive && warehouse ? "receive" : null;

  async function confirm(quantities) {
    if (posting.current || !action || !selected) return;
    posting.current = true;setSaving(true);setActionError("");
    try {
      const response = await fetch("/next/api/orders/procurement", {
        method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,referralId:selected.referralId,revision:selected.revision,verified:true,...(action==="purchase" ? {quantities} : {})}),
      });
      const data = await response.json();
      if (response.status === 401 || response.status === 403) {
        setOrders([]);setCursor(null);setAccess({});setCreator(null);close();setError(data.error || "You no longer have access.");return;
      }
      if (response.status === 409) {
        close();setNotice(data.error || "Status or quantities changed. Review the order again.");
        await load();
        return;
      }
      if (!response.ok || data.state !== (action==="purchase" ? "purchased" : "delivered")) {
        throw new Error(data.error || "Could not update order status.");
      }
      close();
      setOrders(previous=>previous.filter(order=>keyFor(order)!==selectedNumber));
      setNotice(action==="purchase" ? (data.hasRemaining
        ? `Selected quantities for ORD-${selected.orderNumber} recorded. The rest is still to purchase.`
        : `ORD-${selected.orderNumber} marked Purchased. Waiting for Warehouse receipt.`) : `Warehouse receipt confirmed for ORD-${selected.orderNumber}.`);
      await load(warehouse ? "purchased" : data.hasRemaining ? "not_started" : data.state);
    } catch (failure) {setActionError(failure.message || "Could not update order status.");}
    finally {posting.current=false;setSaving(false);}
  }

  return <section className="next-classic-orders-parity next-classic-operations-parity orders-workspace handoff-orders-workspace procurement-workspace"
    aria-label={warehouse ? "Receive Purchases" : "Procurement Orders"}>
    {!warehouse ? <ConnectedOrderStatusTabs tabs={PROCUREMENT_TABS} active={tab}
      onChange={next=>{setNotice("");load(next);}} label="Procurement Orders status" panelId={detailPanel}/> : null}
    {warehouse || number ? <div className="procurement-toolbar">
      {warehouse ? <Link href="/warehouse-orders">Warehouse Orders</Link> : <Link href="/procurement-orders">All orders</Link>}
    </div> : null}
    {notice ? <div className="orders-parity-success" role="status">{notice}</div> : null}
    {error ? <div className="oh-error" role="alert"><p>{error}</p><button type="button" className="oh-retry" disabled={busy} onClick={()=>load()}>Retry</button></div> : null}
    <section className="operations-orders-list-surface" id={!warehouse ? detailPanel : undefined} role={!warehouse ? "tabpanel" : undefined}
      aria-labelledby={!warehouse ? `${detailPanel}-tab-${tab}` : undefined} aria-label={warehouse ? "Awaiting Warehouse receipt" : undefined}>
      <div className="co-cards" aria-busy={busy}>
        {orders.map(order => {
          const status=procurementCardState(order.state);
          const label=order.state==="not_started" && order.purchasedAt ? "Partially Purchased" : status.label;
          return <OrderHandoffCard key={keyFor(order)} number={order.orderNumber} type="Request Products"
            owner={order.requesterName} status={label} statusStyle={status.style}
            onOpen={()=>{setCreator(null);setActionError("");setSelectedNumber(keyFor(order));}}
            onCreator={(name,anchor)=>setCreator({
              name,placement:creatorPopoverPlacement(anchor),
              request:{mode:warehouse ? "receiving" : "procurement",referralId:order.referralId,tab:order.state},
            })}/>;
        })}
        {!orders.length && busy ? <OrdersListLoading/> : null}
        {!orders.length && !busy && !error && !cursor ? (number
          ? <div className="procurement-none">No ORD-{number} records in this tab.</div> : <OrdersEmptyState/>) : null}
      </div>
      {cursor ? <div className="orders-workspace-load-more"><button className="oh-retry" type="button" disabled={busy} onClick={()=>load(tab,true)}>{busy ? "Loading…" : "Load more orders"}</button></div> : null}
    </section>
    {creator ? <HandoffOrderCreatorPopover key={JSON.stringify(creator.request)} creator={creator} onClose={()=>setCreator(null)}/> : null}
    {selected ? <HandoffOrderDetail key={keyFor(selected)} mode="procurement"
      order={{...selected,type:"Request Products",items:selected.items.map(item=>({...item,productName:item.name,idCode:item.code}))}}
      onClose={close} busy={saving}
      procurementDownload={!warehouse} procurementDetails={!warehouse} procurementAction={action} onProcurementConfirm={confirm} procurementError={actionError}/> : null}
  </section>;
}

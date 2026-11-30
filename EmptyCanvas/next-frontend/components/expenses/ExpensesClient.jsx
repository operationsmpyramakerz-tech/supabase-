"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import { featureAllowed } from "../../lib/feature-permissions-registry";
import { DEFAULT_OWN_CAR_RATE_EGP_PER_KM } from "../../lib/own-car-expense.mjs";

const ExpensesDialogs = dynamic(() => import("./ExpensesDialogs"), { ssr: false });

const DEFAULT_FUNDS_TYPES = [
  "Online Transfer", "SWVL", "Go Bus", "By Bus", "ترام", "Train", "Metro", "Indrive",
  "Uber", "DiDi", "Taxi", "توكتوك", "نقل", "Public transportation", "Cash Payment",
  "Meal allowance", "مشال", "مصروفات", "Own car", "Settled my account",
];
const HIDDEN_TYPE_KEYS = new Set(["cashreceipt", "cashreciept", "settledmyaccount"]);
const TYPE_COLORS = ["#7c3aed", "#2563eb", "#0891b2", "#16a34a", "#f59e0b", "#ef4444"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function text(value) { return String(value ?? "").trim(); }
function modernTrackingHref(order) {
  const groupId = text(order?.trackingGroupId);
  if (groupId) return `/next/orders/tracking?groupId=${encodeURIComponent(groupId)}`;
  const raw = text(order?.trackingUrl);
  if (!raw) return "";
  const match = raw.match(/[?&]groupId=([^&#]+)/i);
  if (match?.[1]) {
    let decoded = match[1];
    try { decoded = decodeURIComponent(decoded); } catch {}
    return `/next/orders/tracking?groupId=${encodeURIComponent(decoded)}`;
  }
  return raw.replace(/^\/orders\/tracking(?=\?|$)/i, "/next/orders/tracking");
}
function modernReceiptViewerHref(order) {
  const raw = text(order?.receiptViewerUrl);
  if (raw) return raw.replace(/^\/orders\/order-receipt-viewer(?=\?|$)/i, "/next/orders/receipt-viewer");
  const ids = (Array.isArray(order?.relationIds) ? order.relationIds : []).map((value) => text(value)).filter(Boolean);
  return ids.length ? `/next/orders/receipt-viewer?ids=${encodeURIComponent(ids.join(","))}` : "";
}
function lower(value) { return text(value).toLowerCase(); }
function number(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; }
function typeKey(value) { return lower(value).replace(/[^a-z0-9\u0600-\u06ff]+/g, ""); }
function isSettlement(item) { return typeKey(item?.fundsType) === "settledmyaccount" || typeKey(item?.reason) === "settledmyaccount"; }
function today() { return new Date().toISOString().slice(0, 10); }
function money(value, { signed = false } = {}) {
  const amount = number(value);
  const formatted = new Intl.NumberFormat("en-EG", { maximumFractionDigits: 2 }).format(Math.abs(amount));
  if (signed && amount !== 0) return `${amount > 0 ? "+" : "-"}£${formatted}`;
  return `${amount < 0 ? "-" : ""}£${formatted}`;
}
function formatDate(value, fallback = "—") {
  const raw = text(value);
  if (!raw) return fallback;
  const parsed = new Date(raw.length === 10 ? `${raw}T00:00:00` : raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}
function transactionTime(item) {
  const raw = text(item?.createdTime || item?.created_time || item?.date);
  const value = raw ? new Date(raw.length === 10 ? `${raw}T00:00:00` : raw).getTime() : 0;
  return Number.isFinite(value) ? value : 0;
}
function monthKey(item) {
  const rawDate = text(item?.date);
  const match = rawDate.match(/^(\d{4})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}`;
  const stamp = transactionTime(item);
  if (!stamp) return "";
  const date = new Date(stamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}
function screenshotsFor(item) {
  const entries = Array.isArray(item?.screenshots) ? item.screenshots : [];
  const normalized = entries.map((shot, index) => ({
    name: text(shot?.name || shot?.filename || shot?.fileName) || `Receipt ${index + 1}`,
    url: text(
      shot?.url ||
      shot?.href ||
      shot?.publicUrl ||
      shot?.public_url ||
      shot?.signedUrl ||
      shot?.signedURL ||
      shot?.downloadUrl ||
      shot?.downloadURL ||
      shot?.file?.url ||
      shot?.external?.url ||
      shot?.dataUrl ||
      shot?.data_url
    ),
  })).filter((shot) => shot.url);
  if (normalized.length) return normalized;
  const fallback = text(item?.screenshotUrl || item?.screenshot_url);
  return fallback ? [{ name: text(item?.screenshotName || item?.screenshot_name) || "Receipt", url: fallback }] : [];
}
function routeEndpoints(item) {
  const cashIn = number(item?.cashIn) > 0;
  const from = text(item?.from || item?.cashInFrom) || (cashIn ? "Cash in" : "—");
  const to = text(item?.to) || (cashIn ? "Wallet" : "—");
  return { from, to };
}
function displayReason(item) {
  const orders = Array.isArray(item?.orders) ? item.orders.filter(Boolean) : [];
  const rawReason = text(item?.reason);
  const primaryLabel = text(orders[0]?.label);
  if (rawReason && primaryLabel) {
    const normalizedReason = lower(rawReason).replace(/\s+/g, " ");
    const normalizedLabel = lower(primaryLabel).replace(/\s+/g, " ");
    if (normalizedReason === normalizedLabel || normalizedReason.startsWith(`${normalizedLabel} •`)) return primaryLabel;
  }
  return rawReason || primaryLabel || (number(item?.cashIn) > 0 ? "Cash In" : text(item?.fundsType) || "Cash Out");
}
function niceChartMax(value) {
  const raw = Math.max(0, number(value));
  if (!raw) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const niceNormalized = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
  return niceNormalized * magnitude;
}
function selectedMonthLabel(monthKeyValue) {
  const match = text(monthKeyValue).match(/^(\d{4})-(\d{2})$/);
  if (!match) return "—";
  const date = new Date(Number(match[1]), Number(match[2]) - 1, 1);
  return date.toLocaleDateString("en-GB", { month: "short", year: "numeric" });
}
function settlementReceiptNumber(item) {
  return text(item?.receiptNumber || item?.receipt || item?.ordersRaw);
}
function latestSettlementReceipt(items, lastSettledAt) {
  const source = Array.isArray(items) ? items : [];
  const exact = text(lastSettledAt);
  if (exact) {
    const match = source.find((item) => isSettlement(item) && text(item?.createdTime) === exact && settlementReceiptNumber(item));
    if (match) return settlementReceiptNumber(match);
  }
  let receipt = "";
  let latest = Number.NEGATIVE_INFINITY;
  source.forEach((item) => {
    if (!isSettlement(item)) return;
    const candidate = settlementReceiptNumber(item);
    if (!candidate) return;
    const stamp = transactionTime(item);
    if (stamp >= latest) { latest = stamp; receipt = candidate; }
  });
  return receipt;
}
function transactionValue(item) {
  const cashIn = number(item?.cashIn);
  const cashOut = number(item?.cashOut);
  return cashIn > 0 ? cashIn : -cashOut;
}
function sortTransactions(items) {
  return [...(Array.isArray(items) ? items : [])].sort((a, b) => transactionTime(b) - transactionTime(a));
}
function dedupeTypes(types) {
  const seen = new Set();
  return [...DEFAULT_FUNDS_TYPES, ...(Array.isArray(types) ? types : [])].filter((value) => {
    const raw = text(value);
    const key = typeKey(raw);
    if (!raw || !key || seen.has(key) || HIDDEN_TYPE_KEYS.has(key)) return false;
    seen.add(key);
    return true;
  });
}
async function requestJson(url, options = {}) {
  const response = await fetch(url, { credentials: "include", cache: "no-store", ...options });
  const body = await response.json().catch(() => null);
  if (response.status === 401) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    throw new Error("Login required.");
  }
  if (!response.ok || body?.success === false || body?.ok === false) {
    throw new Error(body?.error || body?.message || `Request failed with ${response.status}.`);
  }
  return body;
}


function TransactionCard({ item, onScreenshots, canViewOrderReceipts = true }) {
  const value = transactionValue(item);
  const route = routeEndpoints(item);
  const shots = screenshotsFor(item);
  const orders = Array.isArray(item?.orders) ? item.orders : [];
  return (
    <article className={`expense-transaction ${value > 0 ? "is-in" : value < 0 ? "is-out" : "is-neutral"}`}>
      <div className="expense-transaction__icon">{value > 0 ? "↙" : value < 0 ? "↗" : "✓"}</div>
      <div className="expense-transaction__main">
        <div className="expense-transaction__title"><strong>{displayReason(item)}</strong><time>{formatDate(item?.date || item?.createdTime)}</time></div>
        <div className="expense-transaction__meta"><span>{text(item?.fundsType) || "Other"}</span><span>{route.from}</span><i>→</i><span>{route.to}</span></div>
        {orders.length ? <div className="expense-order-links">{orders.map((order, index) => {
          const href = text(order?.publicDetailsHref);
          const receiptHref = canViewOrderReceipts ? modernReceiptViewerHref(order) : "";
          const label = text(order?.orderId || order?.label) || "Order";
          return <span className="expense-order-link-group" key={`${order?.key || order?.label}-${index}`}>{href ? <a href={href} target="_blank" rel="noreferrer">{label}</a> : <span>{label}</span>}{receiptHref ? <a className="receipt-link" href={receiptHref} target="_blank" rel="noreferrer">Receipts</a> : null}</span>;
        })}</div> : null}
      </div>
      <div className="expense-transaction__amount"><strong>{money(value, { signed: true })}</strong>{shots.length && onScreenshots ? <button type="button" onClick={() => onScreenshots(item)}>Receipt {shots.length > 1 ? `(${shots.length})` : ""}</button> : <span>No receipt</span>}</div>
    </article>
  );
}


function ClassicExpenseIcon({ name, size = 18 }) {
  const common = { viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true };
  const icons = {
    "arrow-down-left": <><line x1="17" y1="7" x2="7" y2="17"/><polyline points="17 17 7 17 7 7"/></>,
    "arrow-up-right": <><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></>,
    "arrow-right": <><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></>,
    calendar: <><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></>,
    "chevron-down": <polyline points="6 9 12 15 18 9"/>,
    clock: <><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></>,
    "check-circle": <><path d="M22 11.1V12a10 10 0 1 1-5.9-9.1"/><polyline points="22 4 12 14.01 9 11.01"/></>,
    "external-link": <><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></>,
    image: <><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></>,
    search: <><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></>,
    navigation: <polygon points="3 11 22 2 13 21 11 13 3 11"/>,
    "credit-card": <><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></>,
    car: <><path d="M5 17h14"/><path d="M6 17l1-6h10l1 6"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></>,
    tag: <><path d="M20.6 13.4L11 3H4v7l9.6 9.6a2 2 0 0 0 2.8 0l4.2-4.2a2 2 0 0 0 0-2.8z"/><line x1="7" y1="7" x2="7.01" y2="7"/></>,
    "plus-circle": <><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></>,
    user: <><path d="M20 21a8 8 0 0 0-16 0"/><circle cx="12" cy="7" r="4"/></>,
    hash: <><line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/></>,
    upload: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></>,
    "file-text": <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/></>,
    "edit-3": <><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></>,
    "log-out": <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></>,
    "log-in": <><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></>,
    "minus-circle": <><circle cx="12" cy="12" r="9"/><line x1="8" y1="12" x2="16" y2="12"/></>,
    "more-horizontal": <><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/></>,
    truck: <><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></>,
    coffee: <><path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4z"/><line x1="6" y1="1" x2="6" y2="4"/><line x1="10" y1="1" x2="10" y2="4"/><line x1="14" y1="1" x2="14" y2="4"/></>,
    monitor: <><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></>,
    "shopping-cart": <><circle cx="9" cy="20" r="1"/><circle cx="20" cy="20" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.6L21 6H6"/></>,
    tool: <><path d="M14.7 6.3a4 4 0 0 0-5-5L7 4 4 1 1 4l3 3-2.7 2.7a4 4 0 0 0 5 5L16 5z"/><path d="M12 12l8.5 8.5"/></>,
    package: <><path d="M21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.3 7 12 12 20.7 7"/><line x1="12" y1="22" x2="12" y2="12"/></>,
  };
  return <svg {...common}>{icons[name] || icons.tag}</svg>;
}

function compactMoney(value) {
  const amount = Math.abs(number(value));
  if (amount >= 1000000) return `£${(amount / 1000000).toFixed(amount >= 10000000 ? 0 : 1)}m`;
  if (amount >= 1000) return `£${(amount / 1000).toFixed(amount >= 10000 ? 0 : 1)}k`;
  return money(amount);
}

function groupTransactions(items, { byDestination = false } = {}) {
  const groups = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const reason = displayReason(item);
    const date = text(item?.date);
    // All Expenses must not present two different destinations as one ticket.
    const destinationName = text(item?.destinationUserName);
    const destinationId = text(item?.destinationUserId);
    const destinationKey = destinationId ? ["id", destinationId] : ["name", lower(destinationName)];
    const key = byDestination ? JSON.stringify([date, lower(reason), destinationKey]) : `${date}__${lower(reason)}`;
    if (!groups.has(key)) groups.set(key, { key, date, reason, destinationName, items: [], orders: new Map(), cashIn: 0, cashOut: 0, kilometers: 0, created: transactionTime(item) });
    const group = groups.get(key);
    group.items.push(item);
    group.cashIn += number(item?.cashIn);
    group.cashOut += number(item?.cashOut);
    group.kilometers += number(item?.kilometer);
    if (byDestination && destinationName && (!group.destinationName || transactionTime(item) >= group.created)) {
      group.destinationName = destinationName;
    }
    group.created = Math.max(group.created, transactionTime(item));
    for (const order of Array.isArray(item?.orders) ? item.orders : []) {
      const orderKey = text(order?.key || order?.trackingGroupId || order?.orderId || order?.label);
      if (orderKey && (!group.orders.has(orderKey) || (!group.orders.get(orderKey)?.publicDetailsHref && order.publicDetailsHref))) group.orders.set(orderKey, order);
    }
  }
  return [...groups.values()].map((group) => ({ ...group, orders: [...group.orders.values()], total: group.cashIn - group.cashOut })).sort((a, b) => {
    const da = new Date(`${a.date || ""}T00:00:00`).getTime();
    const db = new Date(`${b.date || ""}T00:00:00`).getTime();
    if (Number.isFinite(da) && Number.isFinite(db) && da !== db) return db - da;
    return b.created - a.created;
  });
}

function expenseAmount(item) {
  const cashIn = number(item?.cashIn);
  const cashOut = number(item?.cashOut);
  if (cashIn > 0) return { text: `+${money(cashIn)}`, tone: "is-positive" };
  if (cashOut > 0) return { text: `-${money(cashOut)}`, tone: "is-negative" };
  return { text: money(0), tone: "is-neutral" };
}

function groupAmount(group) {
  if (group.total > 0) return { text: `+${money(group.total)}`, tone: "is-positive" };
  if (group.total < 0) return { text: `-${money(Math.abs(group.total))}`, tone: "is-negative" };
  return { text: money(0), tone: "is-neutral" };
}

function orderMeta(order) {
  const key = typeKey(order?.orderType);
  if (key === "manualreason" || key === "otherreason" || key === "manual") return { icon: "edit-3", bg: "#F3F4F6", fg: "#111827", border: "#D1D5DB" };
  if (key === "requestproducts" || key === "delivery") return { icon: "shopping-cart", bg: "#DCFCE7", fg: "#166534", border: "#86EFAC" };
  if (key === "withdrawproducts" || key === "withdrawal") return { icon: "log-out", bg: "#FEE2E2", fg: "#B91C1C", border: "#FECACA" };
  if (key === "requestmaintenance" || key === "maintenance") return { icon: "tool", bg: "#FEF3C7", fg: "#92400E", border: "#FDE68A" };
  return { icon: "package", bg: "#EFF6FF", fg: "#1D4ED8", border: "#BFDBFE" };
}

function ExpenseOrderActions({ orders, reasonLabel = "", canViewOrderReceipts = true }) {
  if (!orders?.length) return null;
  return <div className="expense-ticket__order-actions">{orders.map((order, index) => {
    const href = text(order?.publicDetailsHref);
    const meta = orderMeta(order);
    const orderKind = typeKey(order?.orderType);
    const originalLabel = [text(order?.orderId), text(order?.orderType)].filter(Boolean).join(" · ") || text(order?.label) || "Order";
    const isManualReason = ["manualreason", "otherreason", "manual"].includes(orderKind) || typeKey(order?.label) === "otherreason";
    const label = isManualReason && text(reasonLabel) ? text(reasonLabel) : originalLabel;
    const style = { "--expense-order-btn-bg": meta.bg, "--expense-order-btn-fg": meta.fg, "--expense-order-btn-border": meta.border };
    return href ? <a className="expense-ticket__order-btn" style={style} href={href} target="_blank" rel="noreferrer" key={`${label}-${index}`}><ClassicExpenseIcon name={meta.icon} size={15}/><span>{label}</span><ClassicExpenseIcon name="external-link" size={14}/></a> : <span className="expense-ticket__order-btn expense-ticket__order-btn--disabled" style={style} key={`${label}-${index}`}><ClassicExpenseIcon name={meta.icon} size={15}/><span>{label}</span></span>;
  })}</div>;
}

function ExpenseShotButton({ item, onScreenshots }) {
  if (!onScreenshots) return null;
  const shots = screenshotsFor(item);
  return <button type="button" className={`expense-ticket__shot-btn${shots.length ? " expense-ticket__shot-btn--has-shots" : ""}`} disabled={!shots.length} onClick={() => shots.length && onScreenshots(item)} aria-label={shots.length ? `View ${shots.length} screenshots` : "No screenshots uploaded"}><span className="expense-ticket__shot-btn-icon"><ClassicExpenseIcon name="image" size={18}/></span></button>;
}

function expenseLedgerCategoryMeta(item) {
  const label = number(item?.cashIn) > 0 ? "Cash In" : text(item?.fundsType) || "Cash Out";
  const key = typeKey(label);
  if (number(item?.cashIn) > 0) return { icon: "credit-card", bg: "#edf9f2", fg: "#24935d" };
  if (/(uber|indrive|didi|taxi|bus|train|metro|swvl|transport|car)/.test(key)) return { icon: "truck", bg: "#eef5ff", fg: "#3978c9" };
  if (/(meal|food|allowance)/.test(key)) return { icon: "coffee", bg: "#fff4e9", fg: "#dd6b17" };
  if (/(online|transfer|cashpayment|payment)/.test(key)) return { icon: "credit-card", bg: "#edf9f2", fg: "#24935d" };
  if (/(software|subscription|internet)/.test(key)) return { icon: "monitor", bg: "#f5effb", fg: "#8555ad" };
  return { icon: "more-horizontal", bg: "#f1f4f8", fg: "#64748b" };
}

function LedgerGroup({ group, onScreenshots, canViewOrderReceipts = true }) {
  const total = groupAmount(group);
  const rows = [...(Array.isArray(group?.items) ? group.items : [])].sort((a, b) => transactionTime(a) - transactionTime(b));
  const receiptCount = rows.reduce((count, item) => count + screenshotsFor(item).length, 0);
  return <section className="expense-ledger-group">
    <div className="expense-ledger-group__summary">
      <div className="expense-ledger-group__identity"><span className="expense-ledger-group__date">{formatDate(group.date, group.date || "No date")}</span><span className="expense-ledger-group__reason" title={group.reason}>{group.reason}</span></div>
      <div className="expense-ledger-group__orders"><ExpenseOrderActions orders={group.orders} reasonLabel={group.reason} canViewOrderReceipts={canViewOrderReceipts}/></div>
      <span className={`expense-ledger-group__total ${total.tone}`}>{total.text}</span>
      <span className="expense-ledger-group__receipt-label">{receiptCount ? `${receiptCount} file${receiptCount === 1 ? "" : "s"}` : "—"}</span>
    </div>
    <div className="expense-ledger-group__rows">{rows.map((item, index) => {
      const amount = expenseAmount(item);
      const route = routeEndpoints(item);
      const cashIn = number(item?.cashIn) > 0;
      const category = expenseLedgerCategoryMeta(item);
      const typeLabel = cashIn ? "Cash In" : text(item?.fundsType) || "Cash Out";
      const kindLabel = cashIn ? "Cash in" : "Cash out";
      return <div className="expense-ledger-row" key={text(item?.id) || `${group.key}-${index}`}>
        <div className="expense-ledger-row__context"><span className="expense-ledger-row__category-icon" style={{ "--category-bg": category.bg, "--category-fg": category.fg }}><ClassicExpenseIcon name={category.icon} size={14}/></span><span className="expense-ledger-row__context-copy"><span className="expense-ledger-row__type" title={typeLabel}>{typeLabel}</span><span className="expense-ledger-row__kind">{kindLabel}</span></span></div>
        <div className="expense-ledger-row__route"><span className="expense-ledger-row__route-main" title={group.reason}>{group.reason || "Expense"}</span><span className="expense-ledger-row__route-sub"><span title={route.from}>{route.from}</span><ClassicExpenseIcon name="arrow-right" size={10}/><span title={route.to}>{route.to}</span></span></div>
        <span className={`expense-ledger-row__amount ${amount.tone}`}>{amount.text}</span>
        {onScreenshots ? <span className="expense-ledger-row__shot"><ExpenseShotButton item={item} onScreenshots={onScreenshots}/></span> : null}
      </div>;
    })}</div>
  </section>;
}

function shouldHideExpenseGroupReason(group) {
  const reason = lower(group?.reason).replace(/\s+/g, " ");
  if (!reason || !Array.isArray(group?.orders) || !group.orders.length) return false;
  return group.orders.some((order) => {
    const label = lower(order?.label).replace(/\s+/g, " ");
    const orderId = lower(order?.orderId).replace(/\s+/g, " ");
    return (label && reason === label) || (orderId && reason === orderId);
  });
}

function ExpenseTicket({ group, onScreenshots, compact = false, canViewOrderReceipts = true, showDestination = false }) {
  const total = groupAmount(group);
  const rows = [...(Array.isArray(group?.items) ? group.items : [])].sort((a, b) => transactionTime(a) - transactionTime(b));
  const hideReason = shouldHideExpenseGroupReason(group);
  const hasOrders = Array.isArray(group?.orders) && group.orders.length > 0;
  const hasManualReasonOrder = hasOrders && group.orders.some((order) => ["manualreason", "otherreason", "manual"].includes(typeKey(order?.orderType)) || typeKey(order?.label) === "otherreason");
  return <article className={`expense-ticket${compact ? " expense-ticket--compact" : ""}`}>
    <div className="expense-ticket__top">
      {showDestination ? <>
        <div className="expense-ticket__destination-date">
          <div className="expense-ticket__destination" title={group.destinationName || "No destination recorded"}>
            <span className="expense-ticket__destination-icon"><ClassicExpenseIcon name="user" size={15}/></span>
            <span className="expense-ticket__destination-copy"><span className="expense-ticket__destination-label">Destination</span><strong dir="auto">{group.destinationName || "—"}</strong></span>
          </div>
          <span className="expense-ticket__date">{formatDate(group.date, group.date || "No date")}</span>
        </div>
        <div className="expense-ticket__destination-divider" aria-hidden="true"/>
      </> : null}
      <div className={`expense-ticket__header-row expense-ticket__header-row--centered${hasOrders ? " expense-ticket__header-row--with-order" : ""}`}>
        {!showDestination ? <div className="expense-ticket__meta"><span className="expense-ticket__date">{formatDate(group.date, group.date || "No date")}</span></div> : null}
        <div className="expense-ticket__header-side">{hasOrders ? <ExpenseOrderActions orders={group.orders} reasonLabel={group.reason} canViewOrderReceipts={canViewOrderReceipts}/> : !hideReason ? <div className="expense-ticket__reason expense-ticket__reason--label">{group.reason}</div> : null}</div>
      </div>
      {hasOrders && !hideReason && !hasManualReasonOrder ? <div className="expense-ticket__reason expense-ticket__reason--block expense-ticket__reason--centered">{group.reason}</div> : null}
      <div className="expense-ticket__header-divider" />
    </div>
    <div className="expense-ticket__legs">{rows.map((item, index) => { const route = routeEndpoints(item); const amount = expenseAmount(item); return <div className="expense-ticket__route" key={text(item?.id) || index}><div className="expense-ticket__route-frame">{onScreenshots ? <div className="expense-ticket__route-shot"><ExpenseShotButton item={item} onScreenshots={onScreenshots}/></div> : null}<div className="expense-ticket__route-body"><div className="expense-ticket__route-top"><div className="expense-ticket__route-title">{number(item?.cashIn) > 0 ? "Cash In" : text(item?.fundsType) || "Cash Out"}</div><div className={`expense-ticket__route-amount ${amount.tone}`}>{amount.text}</div></div><div className="expense-ticket__route-sub"><span className="expense-ticket__route-endpoint expense-ticket__route-endpoint--from">{route.from}</span><span className="expense-ticket__route-arrow"><ClassicExpenseIcon name="arrow-right" size={16}/></span><span className="expense-ticket__route-endpoint expense-ticket__route-endpoint--to">{route.to}</span></div></div></div></div>; })}</div>
    <div className="expense-ticket__separator" />
    <div className="expense-ticket__footer"><span className="expense-ticket__footer-label">Total</span><span className={`expense-ticket__footer-value ${total.tone}`}>{total.text}</span></div>
  </article>;
}

function AllExpensesSheet({ items, lastSettledAt, onClose, onScreenshots, onExport, canViewOrderReceipts = true }) {
  const [showPast, setShowPast] = useState(false);
  const overlayRef = useRef(null);
  // Mobile browser chrome / navigation can make the visible viewport shorter
  // than 100dvh. Size only this sheet from the smallest reported height.
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const viewport = window.visualViewport;
    const syncViewport = () => {
      const heights = [viewport?.height, window.innerHeight, document.documentElement.clientHeight]
        .filter((height) => Number.isFinite(height) && height > 0);
      if (heights.length) overlay.style.setProperty("--all-expenses-visible-height", `${Math.floor(Math.min(...heights))}px`);
      overlay.style.setProperty("--all-expenses-visible-top", `${Math.max(0, viewport?.offsetTop || 0)}px`);
    };
    syncViewport();
    window.addEventListener("resize", syncViewport);
    viewport?.addEventListener("resize", syncViewport);
    viewport?.addEventListener("scroll", syncViewport);
    return () => {
      window.removeEventListener("resize", syncViewport);
      viewport?.removeEventListener("resize", syncViewport);
      viewport?.removeEventListener("scroll", syncViewport);
    };
  }, []);
  const boundary = lastSettledAt ? new Date(lastSettledAt).getTime() : Number.NaN;
  const recentItems = Number.isFinite(boundary) ? items.filter((item) => transactionTime(item) > boundary) : items;
  const pastItems = Number.isFinite(boundary) ? items.filter((item) => transactionTime(item) <= boundary) : [];
  const recentGroups = groupTransactions(recentItems, { byDestination: true });
  const pastGroups = showPast ? groupTransactions(pastItems, { byDestination: true }) : [];
  if (typeof document === "undefined") return null;
  return createPortal(<div id="allExpenses" ref={overlayRef} className="ios-modal next-ios-modal-open all-expenses-bottom-sheet" style={{ display: "flex" }} role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="ios-sheet all-expenses-sheet" role="dialog" aria-modal="true" aria-labelledby="allExpensesTitle">
      <span className="all-expenses-sheet__badge" aria-hidden="true"><ClassicExpenseIcon name="file-text" size={28}/></span>
      <header className="all-expenses-sheet__header">
        <h3 id="allExpensesTitle" className="ex-modal-title">All Expenses</h3>
        <div className="next-all-expenses-sheet-actions">{onExport ? <button className="view-all-chip" type="button" onClick={onExport}>Export</button> : null}</div>
      </header>
      <div id="allExpensesList">
        {recentGroups.length ? recentGroups.map((group) => <ExpenseTicket group={group} onScreenshots={onScreenshots} canViewOrderReceipts={canViewOrderReceipts} compact showDestination key={group.key}/>) : <div className="expenses-empty">Sorry, No data available</div>}
        {showPast && pastGroups.length ? <><div className="expenses-separator"><span>Past expenses</span></div>{pastGroups.map((group) => <ExpenseTicket group={group} onScreenshots={onScreenshots} canViewOrderReceipts={canViewOrderReceipts} compact showDestination key={`past-${group.key}`}/>)}</> : null}
        {pastItems.length ? <div className="past-expenses-wrapper"><button type="button" className="past-expenses-btn" onClick={() => setShowPast((current) => !current)}>{showPast ? "Hide past expenses" : "Show past expenses"}</button></div> : null}
      </div>
      <footer className="all-expenses-sheet__footer"><button className="next-all-expenses-close" type="button" onClick={onClose}>Close</button></footer>
    </section>
  </div>, document.body);
}

export default function ExpensesClient({ account, initialPayload = {}, initialTypes = [], cashInFromOptions = [], orderOptions = [], bootstrapWarnings = [], settlementApprovalEnabled = false }) {
  const [items, setItems] = useState(() => sortTransactions(initialPayload?.items));
  const [lastSettledAt, setLastSettledAt] = useState(initialPayload?.lastSettledAt || null);
  const [lastSettledDate, setLastSettledDate] = useState(initialPayload?.lastSettledDate || null);
  const [filter, setFilter] = useState("recent");
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState("");
  const [screenshotTransaction, setScreenshotTransaction] = useState(null);
  const can = (action) => featureAllowed(account, `expenses.${action}`);
  const canViewOrderReceipts = featureAllowed(account, "orders.documents.view_receipts");
  const [toast, setToast] = useState(null);
  const [expenseTypeOptions, setExpenseTypeOptions] = useState(() => Array.isArray(initialTypes) ? initialTypes : []);
  const [ownCarRate, setOwnCarRate] = useState(() => number(initialPayload?.ownCarRate) || DEFAULT_OWN_CAR_RATE_EGP_PER_KM);
  const [cashInPeople, setCashInPeople] = useState(() => Array.isArray(cashInFromOptions) ? cashInFromOptions : []);
  const [destinationPeople, setDestinationPeople] = useState([]);
  const [expenseOrderOptions, setExpenseOrderOptions] = useState(() => Array.isArray(orderOptions) ? orderOptions : []);
  const supportLoadedRef = useRef({
    types: Array.isArray(initialTypes) && initialTypes.length > 0,
    cashInPeople: Array.isArray(cashInFromOptions) && cashInFromOptions.length > 0,
    destinations: false,
    orders: Array.isArray(orderOptions) && orderOptions.length > 0,
  });
  const supportInflightRef = useRef({});

  useEffect(() => {
    const input = document.querySelector(".classic-app-shell .main-header .searchbar input");
    if (!input) return undefined;
    input.value = search;
    input.placeholder = "Search expenses, funds type, route, order, or receipt…";
    const handle = (event) => setSearch(event.target.value || "");
    input.addEventListener("input", handle);
    return () => {
      input.removeEventListener("input", handle);
      input.placeholder = "Search";
    };
  }, []);

  const years = useMemo(() => {
    const found = new Set(items.filter((item) => number(item?.cashOut) > 0 && !isSettlement(item)).map((item) => Number(monthKey(item).slice(0, 4))).filter(Number.isFinite));
    found.add(new Date().getFullYear());
    return [...found].sort((a, b) => b - a);
  }, [items]);
  const [selectedYear, setSelectedYear] = useState(years[0] || new Date().getFullYear());
  useEffect(() => {
    if (!years.includes(Number(selectedYear))) setSelectedYear(years[0] || new Date().getFullYear());
  }, [years, selectedYear]);
  const monthlyTotals = useMemo(() => MONTHS.map((_, monthIndex) => items.reduce((sum, item) => {
    if (isSettlement(item) || number(item?.cashOut) <= 0) return sum;
    return monthKey(item) === `${selectedYear}-${String(monthIndex + 1).padStart(2, "0")}` ? sum + number(item?.cashOut) : sum;
  }, 0)), [items, selectedYear]);
  const defaultMonth = useMemo(() => {
    const current = new Date();
    if (selectedYear === current.getFullYear() && monthlyTotals[current.getMonth()] > 0) return `${selectedYear}-${String(current.getMonth() + 1).padStart(2, "0")}`;
    let latest = 11;
    monthlyTotals.forEach((value, index) => { if (value > 0) latest = index; });
    return `${selectedYear}-${String(latest + 1).padStart(2, "0")}`;
  }, [selectedYear, monthlyTotals]);
  const [selectedMonth, setSelectedMonth] = useState(defaultMonth);
  const effectiveSelectedMonth = selectedMonth.startsWith(`${selectedYear}-`) ? selectedMonth : defaultMonth;
  const fundsTypes = useMemo(() => dedupeTypes(expenseTypeOptions), [expenseTypeOptions]);

  const notify = (message, type = "info") => {
    setToast({ message, type, id: Date.now() });
    window.setTimeout(() => setToast((current) => current?.message === message ? null : current), 4500);
  };
  const refresh = async () => {
    const body = await requestJson("/next/api/expenses");
    setItems(sortTransactions(body?.items));
    setLastSettledAt(body?.lastSettledAt || null);
    setLastSettledDate(body?.lastSettledDate || null);
    if (number(body?.ownCarRate) > 0) setOwnCarRate(number(body.ownCarRate));
  };

  const ensureSupportOptions = async (kind) => {
    if (supportLoadedRef.current[kind]) return;
    if (supportInflightRef.current[kind]) return await supportInflightRef.current[kind];

    const load = async () => {
      if (kind === "types") {
        const body = await requestJson("/next/api/expenses/types");
        setExpenseTypeOptions(Array.isArray(body?.options) ? body.options : []);
        if (number(body?.ownCarRate) > 0) setOwnCarRate(number(body.ownCarRate));
      } else if (kind === "cashInPeople") {
        const body = await requestJson("/next/api/expenses/cash-in-from/options");
        setCashInPeople(Array.isArray(body?.options) ? body.options : []);
      } else if (kind === "orders") {
        const body = await requestJson("/next/api/expenses/orders/options");
        setExpenseOrderOptions(Array.isArray(body?.options) ? body.options : []);
      } else if (kind === "destinations") {
        const body = await requestJson("/next/api/expenses/destinations/options");
        setDestinationPeople(Array.isArray(body?.options) ? body.options : []);
      }
      supportLoadedRef.current[kind] = true;
    };

    const pending = load();
    supportInflightRef.current[kind] = pending;
    try {
      await pending;
    } finally {
      if (supportInflightRef.current[kind] === pending) delete supportInflightRef.current[kind];
    }
  };

  const openCashIn = () => {
    setModal("cash-in");
    void ensureSupportOptions("cashInPeople").catch((error) => notify(error?.message || "Cash-in names could not be refreshed.", "error"));
  };

  const openCashOut = () => {
    setModal("cash-out");
    void Promise.all([ensureSupportOptions("types"), ensureSupportOptions("orders"), ensureSupportOptions("destinations")])
      .catch((error) => notify(error?.message || "Expense options could not be refreshed.", "error"));
  };

  const currentCycle = useMemo(() => {
    const boundary = lastSettledAt ? new Date(lastSettledAt).getTime() : 0;
    return items.filter((item) => !isSettlement(item) && (!boundary || transactionTime(item) > boundary));
  }, [items, lastSettledAt]);
  const summary = useMemo(() => {
    const cashIn = currentCycle.reduce((sum, item) => sum + number(item?.cashIn), 0);
    const cashOut = currentCycle.reduce((sum, item) => sum + number(item?.cashOut), 0);
    return { cashIn, cashOut, balance: cashIn - cashOut };
  }, [currentCycle]);
  const lastSettlementReceipt = useMemo(() => latestSettlementReceipt(items, lastSettledAt), [items, lastSettledAt]);
  const typeRows = useMemo(() => {
    const totals = new Map();
    items.forEach((item) => {
      if (isSettlement(item) || number(item?.cashOut) <= 0 || monthKey(item) !== effectiveSelectedMonth) return;
      const label = text(item?.fundsType) || text(item?.reason) || "Other";
      totals.set(label, number(totals.get(label)) + number(item?.cashOut));
    });
    const sorted = [...totals.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
    if (sorted.length <= 5) return sorted;
    return [...sorted.slice(0, 5), { label: "Other", value: sorted.slice(5).reduce((sum, item) => sum + item.value, 0) }];
  }, [items, effectiveSelectedMonth]);
  const typeTotal = typeRows.reduce((sum, row) => sum + row.value, 0);
  const donutGradient = typeRows.length && typeTotal > 0 ? `conic-gradient(${typeRows.map((row, index) => {
    const previous = typeRows.slice(0, index).reduce((sum, item) => sum + item.value, 0) / typeTotal * 100;
    const end = previous + row.value / typeTotal * 100;
    return `${TYPE_COLORS[index % TYPE_COLORS.length]} ${previous.toFixed(2)}% ${end.toFixed(2)}%`;
  }).join(",")})` : "#edf1f6";
  const filteredItems = useMemo(() => {
    const now = Date.now();
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    const query = lower(search);
    return items.filter((item) => {
      if (filter === "recent" && now - transactionTime(item) > sevenDays) return false;
      if (filter === "cash-in" && number(item?.cashIn) <= 0) return false;
      if (filter === "cash-out" && number(item?.cashOut) <= 0) return false;
      const orderSearch = (Array.isArray(item?.orders) ? item.orders : []).map((order) => [order?.orderId, order?.orderType, order?.label].join(" ")).join(" ");
      if (query && !lower([displayReason(item), item?.fundsType, item?.from, item?.to, item?.receiptNumber, item?.ordersRaw, orderSearch].join(" ")).includes(query)) return false;
      return true;
    });
  }, [items, filter, search]);
  const maxMonthly = niceChartMax(Math.max(0, ...monthlyTotals));

  const filteredGroups = useMemo(() => groupTransactions(filteredItems), [filteredItems]);

  return (
    <>
      {bootstrapWarnings.length ? <div className="dashboard-notice" role="status"><strong>Some expense options could not refresh.</strong><span>The loaded transactions remain available while the missing options recover.</span></div> : null}
      {toast ? <div className={`next-toast next-toast--${toast.type}`} role="status"><span>{toast.type === "success" ? "✓" : toast.type === "error" ? "!" : "i"}</span><strong>{toast.message}</strong><button onClick={() => setToast(null)}>×</button></div> : null}

      <div className="expenses-layout expenses-dashboard next-expenses-classic-parity">
        <aside className="expenses-dashboard__sidebar" aria-label="Expense analytics">
          <section className="total-card expenses-summary-card" aria-label="Expenses summary">
            <div className="total-label">Current balance</div>
            <div className="total-card__main"><div className="total-amount">{money(summary.balance)}</div><div className="total-currency">EGP</div></div>
            <div className="total-card__side" aria-label="Cash flow summary">
              <div className="summary-pill summary-pill--in"><span className="summary-pill__icon"><ClassicExpenseIcon name="arrow-down-left"/></span><span className="summary-pill__copy"><span className="summary-pill__label">Cash in</span><span className="summary-pill__value">+{money(summary.cashIn)}</span></span></div>
              <div className="summary-pill summary-pill--out"><span className="summary-pill__icon"><ClassicExpenseIcon name="arrow-up-right"/></span><span className="summary-pill__copy"><span className="summary-pill__label">Cash out</span><span className="summary-pill__value">-{money(summary.cashOut)}</span></span></div>
            </div>
            <div className="total-card__actions">{can("settle") ? <button className="settle-btn" type="button" onClick={() => setModal("settle")}><ClassicExpenseIcon name="check-circle" size={15}/><span>Settled my account</span></button> : null}<div className={`last-settled ${lastSettledDate || lastSettledAt ? "" : "last-settled--empty"}`}><span className="last-settled__label">Last settlement</span><span className="last-settled__date">{formatDate(lastSettledDate || lastSettledAt, "No settlements yet")}</span><span className="last-settled__receipt">{lastSettlementReceipt ? `Receipt #${lastSettlementReceipt}` : ""}</span></div></div>
          </section>
          {settlementApprovalEnabled && <a className="secondary-button" href="/next/expenses/approval" style={{display:"flex",justifyContent:"center",alignItems:"center",gap:8,marginTop:12,padding:"12px 14px"}}><ClassicExpenseIcon name="check-circle" size={18}/>Settlement approvals</a>}

        </aside>

        <section className="expenses-dashboard__main" aria-label="Expense activity">
          <div className="expense-action-grid" aria-label="Expense actions">
            {can("cash_in") ? <button className="cash-btn cash-in" type="button" onClick={openCashIn}><span className="cash-btn__icon"><ClassicExpenseIcon name="arrow-down-left" size={19}/></span><span className="cash-btn__copy"><strong>Cash in</strong></span></button> : null}
            {can("cash_out") ? <button className="cash-btn cash-out" type="button" onClick={openCashOut}><span className="cash-btn__icon"><ClassicExpenseIcon name="arrow-up-right" size={19}/></span><span className="cash-btn__copy"><strong>Cash out</strong></span></button> : null}
          </div>

          <section className="expenses-activity-card">
            <div className="expenses-activity-head"><div><h2>Expense details</h2></div><button className="view-all-chip" type="button" onClick={() => setModal("all")}><span>View all</span><ClassicExpenseIcon name="external-link" size={13}/></button></div>
            <div className="expenses-overview" aria-label="Expenses overview controls"><div className="expenses-filters" role="tablist">{[["recent","Recent"],["cash-in","Cash in"],["cash-out","Cash out"]].map(([key,label]) => <button className={`expenses-filter${filter === key ? " is-active" : ""}`} aria-selected={filter === key} type="button" onClick={() => setFilter(key)} key={key}>{label}</button>)}</div></div>
            <div className="expenses-content expenses-content--tickets">{filteredGroups.length ? filteredGroups.map((group) => <ExpenseTicket group={group} onScreenshots={can("screenshot") ? setScreenshotTransaction : null} canViewOrderReceipts={canViewOrderReceipts} compact key={group.key}/>) : <div className="expenses-empty">Sorry, No data available</div>}</div>
          </section>
        </section>
      </div>

      {modal === "all" ? <AllExpensesSheet items={items} lastSettledAt={lastSettledAt} onClose={() => setModal("")} onScreenshots={can("screenshot") ? setScreenshotTransaction : null} onExport={can("export") ? () => setModal("export") : null} canViewOrderReceipts={canViewOrderReceipts} /> : null}
      {(modal && modal !== "all") || screenshotTransaction ? (
        <ExpensesDialogs
          modal={modal}
          account={account}
          items={items}
          cashInPeople={cashInPeople}
          destinationPeople={destinationPeople}
          fundsTypes={fundsTypes}
          ownCarRate={ownCarRate}
          orderOptions={expenseOrderOptions}
          screenshotTransaction={screenshotTransaction}
          onClose={() => setModal("")}
          onSaved={refresh}
          notify={notify}
          onCloseScreenshot={() => setScreenshotTransaction(null)}
        />
      ) : null}
    </>
  );
}

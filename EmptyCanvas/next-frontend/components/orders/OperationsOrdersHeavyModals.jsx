"use client";
import { operationsPickupQuantity, orderHandoffState, canStartOperationsReceipt, HANDOFF_LABELS } from "../../lib/order-handoff-policy.mjs";

import { operationsHasOutstandingQuantity, operationsMatchesTab, operationsEffectiveApprovalStage, operationsApprovalRowMatches, operationsPickupRowMatches, operationsShowFullyOutstandingQuantity } from "../../lib/operations-remaining-status.mjs";
import { operationsDeliveredTransferQuantity } from "../../lib/operations-delivered-transfer.mjs";
import { canCancelPostReceiptComponent, isCancelledRequestComponent } from "../../lib/operations-component-removal.mjs";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import layout from "./OperationsOrderLayout.module.css";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { orderDetailsProgressStage } from "../../lib/order-fulfillment-progress.mjs";
import OrderProgressTrack from "./OrderProgressTrack";
import ClassicOrderIcon from "./ClassicOrderIcon";
import OrderPriorityBadge from "./OrderPriorityBadge";
import { orderCreatedDate, orderDeliveryDate, orderPriority } from "./order-summary-meta.mjs";
import { withSingleOrderSourceAttribution } from "../../lib/order-kit-attribution.mjs";
import { confirmDelete as confirmDeleteAction } from "../../lib/client-confirm";
import { DeleteConfirmDialog, DeleteVerificationDialog } from "../shared/SystemDeleteDialogs";
import { groupOrderItems, OrderSortButton } from "./OrderGrouping";
import ProgressiveOrderGroups from "./ProgressiveOrderGroups";
import OrderComponentSearch, { matchesOrderComponentSearch } from "./OrderComponentSearch";
import { MaintenanceComponentCards } from "./MaintenanceComponentCards";
import OrderCreatorTransferField from "./OrderCreatorTransferField";
import { OrderQuantityFooter, OrderQuantityRow, OrderQuantitySearch, OrderQuantitySummary } from "./OrderQuantityFormParts";
import OrderHistoryTimeline, { HistoryIcon } from "./OrderHistoryTimeline";

const OrderDownloadModal = dynamic(() => import("./OrderDownloadModal"), { ssr: false });

import { OrderApprovalSignatureCards } from "./OrderApprovalSignatures";

const OPERATIONS_EXPORT_COLUMNS = [
  ["idCode", "ID Code"],
  ["component", "Component"],
  ["qty", "Quantity"],
  ["receivedQty", "Received Qty"],
  ["remainingQty", "Remaining Qty"],
  ["deliveredQty", "Delivered Qty"],
  ["unit", "Unit Cost"],
  ["total", "Total Cost"],
];

function text(value) {
  return String(value ?? "").trim();
}

function lower(value) {
  return text(value).toLowerCase();
}

function finite(value, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function roundQty(value) {
  return Math.round(finite(value) * 1e6) / 1e6;
}

function dateValue(value) {
  const date = new Date(value || 0);
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

function formatDate(value) {
  const date = dateValue(value);
  if (!date.getTime()) return "—";
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(date);
}

function formatMoney(value) {
  return new Intl.NumberFormat("en-EG", {
    style: "currency",
    currency: "EGP",
    maximumFractionDigits: 2,
  }).format(finite(value));
}

function formatQuantity(value) {
  const number = roundQty(value);
  return Number.isInteger(number) ? String(number) : String(number);
}

function orderTypeKey(value) {
  return lower(value).replace(/[^a-z0-9]/g, "");
}

function isMaintenance(value) {
  return orderTypeKey(value) === "requestmaintenance";
}

function statusIndex(value) {
  const status = lower(value).replace(/[_-]+/g, " ");
  if (/(archive|archived)/.test(status)) return 5;
  if (/(arrived|delivered|received)/.test(status)) return 4;
  if (/(shipped|shipping|on the way|delivering|prepared)/.test(status)) return 3;
  if (/(in progress|inprogress|progress|approved)/.test(status)) return 2;
  return 1;
}

function approvalKey(value) {
  const state = lower(value).replace(/[_.-]+/g, " ");
  if (state.includes("reject")) return "rejected";
  if (state.includes("approv")) return "approved";
  return "not-started";
}

function itemRejectedReason(item) {
  return text(item?.rejectedReason ?? item?.rejected_reason);
}

function itemDecision(item) {
  const operations = approvalKey(item?.operationsApproval ?? item?.operations_approval);
  const supervisor = approvalKey(item?.svApproval ?? item?.sv_approval);
  if (operations === "rejected" || supervisor === "rejected" || itemRejectedReason(item)) return "rejected";
  if (operations === "approved" || supervisor === "approved" || statusIndex(item?.status) === 2) return "approved";
  return "not-started";
}

function requestedQuantity(item) {
  const value = item?.quantityRequested ?? item?.quantity_requested ?? item?.quantity;
  return roundQty(value);
}

function supervisorEditedQuantity(item) {
  return item?.quantityEditedBySupervisor ?? item?.quantity_edited_by_supervisor ?? item?.quantityProgress ?? item?.quantity_progress;
}

function baseQuantity(item) {
  const edited = supervisorEditedQuantity(item);
  if (edited !== null && edited !== undefined && edited !== "") return roundQty(edited);
  // The requested-orders API also exposes `quantity` as the effective quantity,
  // so keep it as the legacy fallback when the original field is unavailable.
  const original = item?.quantityRequested ?? item?.quantity_requested;
  if (original !== null && original !== undefined && original !== "") return roundQty(original);
  return roundQty(item?.quantity);
}

function receivedQuantity(item) {
  const value = item?.quantityReceived ?? item?.quantity_received_by_operations;
  if (value === null || value === undefined || value === "") return 0;
  return roundQty(value);
}

function remainingQuantity(item) {
  const base = baseQuantity(item);
  const received = receivedQuantity(item);
  const storedRaw = item?.quantityRemaining ?? item?.quantity_remaining;
  const stored = storedRaw === null || storedRaw === undefined || storedRaw === "" ? null : roundQty(storedRaw);
  const edited = Boolean(item?.quantityReceivedEdited ?? item?.quantity_received_edited);
  if (stored !== null) {
    if (!edited && Math.abs(base) > 1e-9 && Math.abs(received) < 1e-9 && Math.abs(stored) < 1e-9) return base;
    return stored;
  }
  return roundQty(base - received);
}

function deliveredQuantity(item) {
  const explicit = item?.deliveredQty ?? item?.quantityDelivered ?? item?.quantity_delivered;
  if (explicit !== null && explicit !== undefined && explicit !== "") return roundQty(explicit);
  return /(arrived|delivered|received)/i.test(text(item?.status)) ? receivedQuantity(item) : 0;
}

function effectiveQuantity(item) {
  return baseQuantity(item);
}

function itemTotal(item) {
  return Math.abs(effectiveQuantity(item)) * Math.abs(finite(item?.unitPrice ?? item?.unit_price ?? item?.price));
}

function splitNames(value) {
  if (Array.isArray(value)) return value.map(text).filter(Boolean);
  return text(value).split(/[,\n]+/).map((item) => item.trim()).filter(Boolean);
}

function normalizeSpareEntries(item = {}) {
  const entries = [];
  const seen = new Set();
  const add = (entry = {}) => {
    const id = text(entry?.id ?? entry?.productId ?? entry?.sparePartId);
    let name = text(entry?.name ?? entry?.label ?? entry?.component ?? entry?.sparePartName);
    let qty = Number(entry?.qty ?? entry?.quantity ?? 1);
    if (!Number.isFinite(qty) || qty <= 0) qty = 1;
    qty = Math.max(1, Math.round(qty));
    const qtyMatch = name.match(/(?:\s*[x×]\s*|\s*\(\s*qty\s*:?\s*)(\d+(?:\.\d+)?)\s*\)?\s*$/i);
    if (qtyMatch) {
      const parsed = Number(qtyMatch[1]);
      if (Number.isFinite(parsed) && parsed > 0) qty = Math.max(1, Math.round(parsed));
      name = name.slice(0, qtyMatch.index).trim();
    }
    const key = `${id || lower(name)}|${qty}`;
    if ((!id && !name) || seen.has(key)) return;
    seen.add(key);
    entries.push({ id, name, qty });
  };

  if (Array.isArray(item?.sparePartsReplacedEntries)) item.sparePartsReplacedEntries.forEach(add);
  if (!entries.length) {
    const ids = splitNames(item?.sparePartsReplacedIds?.length ? item.sparePartsReplacedIds : item?.sparePartsReplacedId);
    const names = splitNames(item?.sparePartsReplacedNames?.length ? item.sparePartsReplacedNames : item?.sparePartsReplacedName);
    if (ids.length) ids.forEach((id, index) => add({ id, name: names[index] || "" }));
    else names.forEach((name) => add({ name }));
  }
  return entries;
}

function maintenanceIssueText(item = {}) {
  return text(item?.maintenanceVisitIssue || (item?.issueDescription ?? item?.reason)) || "—";
}

function visibleIssueDescription(item = {}) {
  const value = text(item?.issueDescription);
  if (/^created from proposal:/i.test(value)) return "";
  return value;
}

function groupKey(item, index) {
  const number = Number(item?.orderIdNumber);
  if (Number.isFinite(number)) return `order:${number}`;
  const direct = text(item?.orderId);
  if (direct && direct !== `ORD-${text(item?.id)}`) return `order:${direct}`;
  const date = text(item?.createdTime).slice(0, 16);
  const owner = lower(item?.createdByName ?? item?.teamMemberId);
  const reason = lower(item?.reason);
  const fallback = `${date}|${owner}|${reason}`;
  return fallback.replace(/\|/g, "") ? fallback : `row:${text(item?.id) || index}`;
}

function orderIdLabel(items) {
  const explicit = [...new Set(items.map((item) => text(item?.orderId)).filter(Boolean))];
  if (explicit.length === 1) return explicit[0];
  const numbers = [...new Set(items.map((item) => Number(item?.orderIdNumber)).filter(Number.isFinite))].sort((a, b) => a - b);
  if (numbers.length === 1) return `ORD-${numbers[0]}`;
  if (numbers.length > 1) return `ORD-${numbers[0]} : ORD-${numbers[numbers.length - 1]}`;
  if (explicit.length > 1) return `${explicit[0]} : ${explicit[explicit.length - 1]}`;
  return "Order";
}

function receiptEntriesFromItem(item) {
  const entries = [];
  const direct = Array.isArray(item?.orderReceiptEntries) ? item.orderReceiptEntries : [];
  direct.forEach((entry) => {
    const url = text(entry?.url ?? entry?.rawUrl ?? entry?.raw);
    const name = text(entry?.name ?? entry?.filename) || "Receipt photo";
    if (url) entries.push({ name, url });
  });
  const urls = Array.isArray(item?.orderReceiptUrls) ? item.orderReceiptUrls : [item?.orderReceiptUrl];
  const names = Array.isArray(item?.orderReceiptNames) ? item.orderReceiptNames : [item?.orderReceiptName];
  urls.filter(Boolean).forEach((url, index) => entries.push({ name: text(names[index]) || `Receipt photo ${index + 1}`, url: text(url) }));
  return entries;
}

function buildGroups(rows) {
  const sorted = [...(Array.isArray(rows) ? rows : [])].sort((a, b) => dateValue(b?.createdTime) - dateValue(a?.createdTime));
  const map = new Map();

  sorted.forEach((item, index) => {
    const key = groupKey(item, index);
    if (!map.has(key)) {
      map.set(key, {
        key,
        items: [],
        latestCreated: item?.createdTime,
        orderType: item?.orderType,
        orderTypeColor: item?.orderTypeColor,
        createdByName: item?.createdByName,
        createdById: item?.createdById ?? item?.teamMemberId,
      });
    }
    const group = map.get(key);
    group.items.push(item);
    if (dateValue(item?.createdTime) > dateValue(group.latestCreated)) group.latestCreated = item?.createdTime;
    if (!group.orderType && item?.orderType) group.orderType = item.orderType;
    if (!group.orderTypeColor && item?.orderTypeColor) group.orderTypeColor = item.orderTypeColor;
    if (!group.createdByName && item?.createdByName) group.createdByName = item.createdByName;
    if (!group.createdById && (item?.createdById ?? item?.teamMemberId)) group.createdById = item?.createdById ?? item?.teamMemberId;
  });

  return [...map.values()].map((group) => {
    const reasons = group.items.map((item) => text(item?.reason)).filter(Boolean);
    const counts = reasons.reduce((acc, reason) => acc.set(reason, (acc.get(reason) || 0) + 1), new Map());
    const reason = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "No reason";
    const summaryItem = group.items.find((item) => item?._summaryCard);
    const rawStage = summaryItem ? (Number(summaryItem._groupStage) || statusIndex(summaryItem.status)) : Math.max(...group.items.map((item) => statusIndex(item?.status)), 1);
    const decisions = group.items.map(itemDecision);
    const hasApproved = summaryItem ? Boolean(summaryItem._groupHasApproved) : decisions.includes("approved");
    const hasRejected = summaryItem ? Boolean(summaryItem._groupHasRejected) : decisions.includes("rejected");
    const stage = operationsEffectiveApprovalStage(rawStage, hasApproved, hasRejected);
    const withdrawalClosed = group.items.some(item => item.withdrawalReturn && item.handoffState === "withdrawal_closed");
    const hasRemaining = !withdrawalClosed && (summaryItem ? Boolean(summaryItem._groupHasRemaining) : group.items.some((item) => Math.abs(remainingQuantity(item)) > 1e-9));
    const hasReceived = summaryItem ? Boolean(summaryItem._groupHasReceived) : group.items.some((item) => Math.abs(receivedQuantity(item)) > 1e-9);
    const hasShipping = group.items.some((item) => statusIndex(item?.status) === 3 && Math.abs(receivedQuantity(item)) > 1e-9);
    const receiptEntries = [];
    const receiptSeen = new Set();
    group.items.flatMap(receiptEntriesFromItem).forEach((entry) => {
      const key = `${entry.url}|${entry.name}`;
      if (!receiptSeen.has(key)) {
        receiptSeen.add(key);
        receiptEntries.push(entry);
      }
    });
    const rejectedReasons = [...new Set(group.items.map(itemRejectedReason).filter(Boolean))];
    const operationsNames = [...new Set(group.items.map((item) => text(item?.operationsByName)).filter(Boolean))];
    const receiptNumbers = [...new Set(group.items.flatMap((item) => text(item?.receiptNumber).split(/[\n,]+/)).map((item) => item.trim()).filter(Boolean))];

    let state = "under-supervision";
    if (stage >= 5) state = "archive";
    else if (operationsHasOutstandingQuantity({ stage, hasRemaining, maintenance: isMaintenance(group.orderType) })) state = "remaining";
    else if (stage >= 4) state = "delivered";
    else if (stage >= 3) state = hasRemaining && !isMaintenance(group.orderType) ? "remaining" : "received";
    else if (hasRejected) state = "rejected";
    else if (hasApproved) state = "approved";

    return {
      ...group,
      reason,
      stage,
      state,
      hasApproved,
      hasRejected,
      hasRemaining,
      hasReceived,
      hasShipping,
      orderIdLabel: orderIdLabel(group.items),
      orderIds: [...new Set(group.items.flatMap((item) => Array.isArray(item?.orderIds) && item.orderIds.length ? item.orderIds : [item?.id]).map(text).filter(Boolean))],
      total: group.items.reduce((sum, item) => sum + itemTotal(item), 0),
      receivedTotal: group.items.reduce((sum, item) => sum + Math.abs(receivedQuantity(item)) * Math.abs(finite(item?.unitPrice)), 0),
      remainingTotal: group.items.reduce((sum, item) => sum + Math.abs(remainingQuantity(item)) * Math.abs(finite(item?.unitPrice)), 0),
      rejectedReason: rejectedReasons.join("\n"),
      operationsByName: operationsNames.length === 1 ? operationsNames[0] : operationsNames.length ? "Multiple" : "",
      receiptNumber: receiptNumbers.join(", "),
      receiptEntries,
    };
  }).sort((a, b) => dateValue(b.latestCreated) - dateValue(a.latestCreated));
}

function groupMatchesTab(group, tab) {
  const maintenance = isMaintenance(group.orderType);
  if (tab === "pickup") {
    const hasPickupRows = itemsForOperationsTab(group.items, tab).length > 0;
    return operationsMatchesTab({ ...group, maintenance, hasRemaining: hasPickupRows, hasPickupRows }, tab);
  }
  return operationsMatchesTab({ ...group, maintenance }, tab);
}


function groupsForTab(groups, orders, tab) {
  if (tab === "approved") {
    const scopedRows = groups.filter(group => groupMatchesTab(group, tab)).flatMap(group => group.items.filter(item => operationsApprovalRowMatches(statusIndex(item?.status), itemDecision(item), tab)));
    return buildGroups(scopedRows);
  }
  return groups.filter((group) => groupMatchesTab(group, tab));
}

function itemsForOperationsTab(items, tab) {
  const source = Array.isArray(items) ? items : [];
  if (tab === "pickup" || tab === "remaining") return source.filter(item => operationsPickupRowMatches({
    stage: statusIndex(item?.status), decision: itemDecision(item),
    remaining: operationsPickupQuantity(item,item?.quantityRemaining ?? remainingQuantity(item)),
  }));
  if (tab === "received") return source.filter((item) => statusIndex(item?.status) === 3 && (isMaintenance(item?.orderType) || Math.abs(receivedQuantity(item)) > 1e-9));
  if (tab === "delivered") return source.filter((item) => statusIndex(item?.status) === 4 && operationsDeliveredTransferQuantity(item) > 1e-9);
  return source;
}


function splitOrderDisplayQuantity(value, breakdown = []) {
  const sources = Array.isArray(breakdown) ? breakdown : [];
  const total = roundQty(value);
  if (!sources.length || Math.abs(total) < 1e-9) return sources.map(() => 0);
  if (sources.length === 1) return [total];

  const sign = total < 0 ? -1 : 1;
  const target = Math.max(0, Math.round(Math.abs(total)));
  const weights = sources.map((source) => Math.max(0, finite(source?.quantity)));
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  if (weightTotal <= 0) return sources.map((_, index) => index === 0 ? total : 0);

  const parts = weights.map((weight, index) => {
    const raw = (weight * target) / weightTotal;
    const base = Math.floor(raw);
    return { index, value: base, fraction: raw - base };
  });
  let remaining = target - parts.reduce((sum, part) => sum + part.value, 0);
  const ranked = parts.slice().sort((a, b) => (b.fraction - a.fraction) || (a.index - b.index));
  for (let i = 0; remaining > 0 && ranked.length; i = (i + 1) % ranked.length) {
    ranked[i].value += 1;
    remaining -= 1;
  }
  return parts.sort((a, b) => a.index - b.index).map((part) => sign * part.value);
}

function expandOrderItemsForDisplay(items = []) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    const breakdown = (Array.isArray(item?.sourceBreakdown) ? item.sourceBreakdown : [])
      .filter((source) => Math.abs(finite(source?.quantity)) > 1e-9);
    if (breakdown.length <= 1) {
      out.push(breakdown.length === 1 ? withSingleOrderSourceAttribution(item) : item);
      continue;
    }

    const requestedParts = splitOrderDisplayQuantity(requestedQuantity(item), breakdown);
    const baseParts = splitOrderDisplayQuantity(baseQuantity(item), breakdown);
    const receivedParts = splitOrderDisplayQuantity(receivedQuantity(item), breakdown);
    const remainingParts = splitOrderDisplayQuantity(remainingQuantity(item), breakdown);
    const itemId = text(item?.id) || "item";

    breakdown.forEach((source, sourceIndex) => {
      out.push({
        ...item,
        _displayKey: `${itemId}:${text(source?.kitId) || text(source?.kitTag) || sourceIndex}:${sourceIndex}`,
        _displaySourceIndex: sourceIndex,
        _displaySourceCount: breakdown.length,
        sourceBreakdown: [source],
        kitTag: text(source?.kitTag) || text(item?.kitTag) || "Unassigned kit",
        kitFolderName: text(source?.kitFolderName) || text(item?.kitFolderName) || "Unfiled Kits",
        quantity: baseParts[sourceIndex] ?? 0,
        quantityRequested: requestedParts[sourceIndex] ?? 0,
        quantityProgress: baseParts[sourceIndex] ?? 0,
        quantityEditedBySupervisor: baseParts[sourceIndex] ?? 0,
        quantityReceived: receivedParts[sourceIndex] ?? 0,
        quantityRemaining: remainingParts[sourceIndex] ?? 0,
      });
    });
  }
  return out;
}

function groupSearchText(group) {
  return [
    group.orderIdLabel,
    group.reason,
    group.createdByName,
    group.orderType,
    group.operationsByName,
    group.receiptNumber,
    group.rejectedReason,
    ...group.items.flatMap((item) => [item?.productName, item?.reason, item?.issueDescription, item?.actualIssueDescription, item?.repairAction, item?.resolutionMethod]),
  ].map(lower).join(" ");
}

function statusLabel(group) {
  if (group.stage >= 5) return "Archive";
  if (operationsHasOutstandingQuantity({ stage: group.stage, hasRemaining: group.hasRemaining, maintenance: isMaintenance(group.orderType) })) return "Remaining";
  if (group.stage >= 4) return "Delivered";
  if (group.stage >= 3) return group.hasRemaining && !isMaintenance(group.orderType) ? "Remaining" : "Shipping";
  if (group.hasRejected && group.hasApproved) return "Mixed review";
  if (group.hasRejected) return "Rejected";
  if (group.hasApproved) return "Approved";
  return "Under Supervision";
}

function statusClass(group) {
  if (group.stage >= 5) return "status-archive";
  if (operationsHasOutstandingQuantity({ stage: group.stage, hasRemaining: group.hasRemaining, maintenance: isMaintenance(group.orderType) })) return "status-remaining";
  if (group.stage >= 4) return "status-arrived";
  if (group.stage >= 3) return group.hasRemaining && !isMaintenance(group.orderType) ? "status-remaining" : "status-shipped";
  if (group.hasRejected && group.hasApproved) return "status-mixed";
  if (group.hasRejected) return "status-rejected";
  if (group.hasApproved) return "status-approved";
  return "status-under-supervision";
}

async function readJson(response) {
  return response.json().catch(() => ({}));
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    cache: "no-store",
    body: JSON.stringify(body || {}),
  });
  const data = await readJson(response);
  if (response.status === 401) {
    const message = text(data?.error) || "Unauthorized request.";
    if (/password/i.test(message)) throw new Error(message);
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    throw new Error("Your session has expired.");
  }
  if (!response.ok) {
    const syncDetail = Array.isArray(data?.stocktakingSyncErrors)
      ? text(data.stocktakingSyncErrors.find((item) => text(item?.message))?.message)
      : "";
    const baseMessage = text(data?.error) || "The operation could not be completed.";
    throw new Error(syncDetail ? `${baseMessage} ${syncDetail}` : baseMessage);
  }
  return data;
}


function displayedOperationsQuantity(item, tab) {
  const received = receivedQuantity(item);
  const receivedWasEdited = Boolean(item?.quantityReceivedEdited ?? item?.quantity_received_edited) || Math.abs(received) > 1e-9;
  if (tab === "pickup" || tab === "remaining") return operationsPickupQuantity(item,item?.quantityRemaining ?? remainingQuantity(item));
  if (tab === "delivered") return operationsDeliveredTransferQuantity(item);
  if ((tab === "received" || tab === "archive") && receivedWasEdited) return received;
  return baseQuantity(item);
}

function displayedOperationsTotal(item, tab) {
  return Math.abs(displayedOperationsQuantity(item, tab)) * Math.abs(finite(item?.unitPrice ?? item?.unit_price ?? item?.price));
}

// A read-only summary, never a second approval surface. Signature details are
// returned only when the existing certificate/permission checks verify them.
function OperationsApprovalSummary({ signatures }) {
  if (signatures.length) return <OrderApprovalSignatureCards signatures={signatures}/>;
  return <div className={layout.approvedCard} role="status">
    <span className={layout.approvedIcon} aria-hidden="true"><ClassicOrderIcon name="check" /></span>
    <div className={layout.approvedCopy}><strong>Approved</strong></div>
    <span className={layout.approvedLabel}>Approved</span>
  </div>;
}


export function PickupIssueReader({ item, onClose }) {
  const ref = useRef(null);
  const title = useId();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el?.open) el?.showModal();
    return () => { if (el?.open) el.close(); };
  }, []);
  return <dialog ref={ref} className="operations-pickup-issue-reader" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => { if (event.key === "Escape") {event.preventDefault();event.stopPropagation();onClose();} }}>
    <header><h2 id={title}>Component issue</h2><button type="button" aria-label="Close issue" onClick={onClose}><ClassicOrderIcon name="x"/></button></header>
    <strong dir="auto">{item.productName || "Component"}</strong>
    <div className="operations-pickup-issue-history">
      {item.operationsPickupIssues.map(issue => <div key={issue.id}>
        <p dir="auto">{issue.text}</p><small>{issue.actor} · {formatDate(issue.at)}</small>
      </div>)}
    </div>
  </dialog>;
}

function OrderModal({ group, approvalSignatures, orderDialog, tab, busy, onClose, onAction, onExport, orderOptions = [], editMode, onPatchEditItem, onUpsertEditAddition, onDeleteEditItem, onSelectEditCreator, onSaveEdit, onCancelEdit, editError, permissions = {} }) {
  const router = useRouter();
  const permitted = (key) => permissions[key] !== false;
  const returnRow = group.items.find(item => item.withdrawalReturn);
  const movedReturn = returnRow && group.stage >= 3;
  const returnReceiptLog = group.items.find(item => Array.isArray(item.withdrawalReceipts))?.withdrawalReceipts || [];
  const pickupReceipts = returnReceiptLog.filter(entry => entry.action === "pickup");
  const canEditMenu = permissions.edit === true && !movedReturn;
  const canDeleteMenu = permissions.delete === true && !movedReturn;
  const [moreOpen, setMoreOpen] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pickupIssue, setPickupIssue] = useState(null);
  const pickupPhotoBatches = group.items.flatMap(item => item.operationsPickupReceipts || []);
  const canHistory = permissions.history === true;
  const historyNumber = /^ORD-([1-9]\d{0,9})$/i.exec(text(group?.orderIdLabel))?.[1];
  const [sortMode, setSortMode] = useState("no-tag");
  const [componentSearch, setComponentSearch] = useState("");
  const [editItemState, setEditItemState] = useState(null);
  const moreRef = useRef(null);
  // Keep Edit mode on exactly the same grouping/sort the user was viewing
  // before opening the admin edit flow. The edit UI hides the Sort control,
  // so its grouping must not drift while the order switches into Edit mode.
  const editSortModeRef = useRef("no-tag");

  // History is rendered in its own portal. Keep the persistent order
  // dialog out of the accessibility tree while that nested dialog is open.
  useLayoutEffect(() => {
    if (!orderDialog) return undefined;
    if (historyOpen && canHistory) {
      orderDialog.setAttribute("aria-hidden", "true");
      orderDialog.removeAttribute("aria-modal");
    } else {
      orderDialog.removeAttribute("aria-hidden");
      orderDialog.setAttribute("aria-modal", "true");
    }
    return () => {
      orderDialog.removeAttribute("aria-hidden");
      orderDialog.setAttribute("aria-modal", "true");
    };
  }, [orderDialog, historyOpen, canHistory]);

  useEffect(() => {
    if (!group) return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      if (historyOpen && canHistory) { setHistoryOpen(false); return; }
      if (editItemState) {
        setEditItemState(null);
        return;
      }
      if (downloadOpen || moreOpen) {
        setDownloadOpen(false);
        setMoreOpen(false);
        return;
      }
      if (editMode) return;
      onClose();
    };
    const onPointerDown = (event) => {
      if (moreOpen && moreRef.current && !moreRef.current.contains(event.target)) setMoreOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [group, onClose, moreOpen, downloadOpen, historyOpen, canHistory, editMode, editItemState]);

  useEffect(() => {
    setMoreOpen(false);
    setDownloadOpen(false);
    setHistoryOpen(false);
    setPickupIssue(null);
    setSortMode("no-tag");
    editSortModeRef.current = "no-tag";
    setComponentSearch("");
    setEditItemState(null);
  }, [group?.key, tab]);

  const maintenance = isMaintenance(group.orderType);
  const archived = group.stage >= 5;
  const allApproved = group.items.length > 0 && group.items.every((item) => itemDecision(item) === "approved");
  const delivered = group.stage === 4;
  const shipping = group.stage === 3;

  const handoffState = group.hasApproved && (group.stage<=2 || tab==="pickup") ? orderHandoffState(group) : "";
  // Existing explicitly exempt legacy/proposal orders remain receivable in All,
  // but never qualify for the strict warehouse Pickup queue.
  const exemptReceipt = tab === "all" && group.stage === 2 && group.hasApproved &&
    ["legacy", "not_applicable"].includes(group.items?.find(item => item?.handoffState)?.handoffState);
  const canReceive = !maintenance && canStartOperationsReceipt(group) && (
    (tab === "pickup" && groupMatchesTab(group, "pickup") && group.items.some(item =>
      operationsPickupRowMatches({ stage: statusIndex(item?.status), decision: itemDecision(item), remaining: operationsPickupQuantity(item,item?.quantityRemaining ?? remainingQuantity(item)) })
      && (statusIndex(item?.status) < 4 || orderTypeKey(group.orderType) === "requestproducts"))) || exemptReceipt
  );
  const deliveryEligible = item => !item.completeBeforeDelivery || Math.abs(remainingQuantity(item))<=1e-9;
  const canDeliver = returnRow ? (tab === "received" || tab === "all") && returnRow.withdrawalCanClose : tab === "received" && (maintenance || orderTypeKey(group.orderType) !== "requestproducts"
    ? shipping && (maintenance || group.items.some(item=>statusIndex(item?.status)===3 && deliveryEligible(item)))
    : (shipping || group.hasShipping) && group.items.some((item) => statusIndex(item?.status) === 3 && Math.abs(receivedQuantity(item)) > 1e-9 && deliveryEligible(item)));
  const completedDelivery = tab === "delivered" && delivered && !group.hasRemaining;
  const canCreateDelivery = completedDelivery && orderTypeKey(group.orderType) === "withdrawproducts";
  const showDownload = !(maintenance && tab === "approved");
  const isEditing = Boolean(editMode && editMode.groupKey === group.key);
  const postReceiptAmendment = isEditing && editMode?.postReceiptAmendment === true;
  const fulfilledRequest = orderTypeKey(group.orderType) === "requestproducts" &&
    group.items.some(item => Math.abs(receivedQuantity(item)) > 1e-9 || [3,4].includes(statusIndex(item?.status)));
  const editItemsById = editMode?.itemsById || {};
  const editChanges = editMode?.changes || {};
  const editDeletions = editMode?.deletions || {};
  const creatorChanged = Boolean(text(editMode?.creatorMemberId)
    && text(editMode?.creatorMemberId) !== text(editMode?.creatorOriginalId));
  const isEditItemDeleted = (item) => {
    const id = text(item?.id);
    const displayKey = text(item?._displayKey) || id;
    return Boolean(
      (displayKey && editDeletions[displayKey])
      || (id && editDeletions[id] && editDeletions[id]?.sourceSpecific !== true)
    );
  };
  const applyEditDraft = (item) => {
    const id = text(item?.id);
    const displayKey = text(item?._displayKey) || id;
    const serverItem = editItemsById[id] || {};
    const patch = editChanges[displayKey] || editChanges[id] || {};
    if (!id || (!Object.keys(serverItem).length && !Object.keys(patch).length)) return item;

    // Proposal-generated orders can persist one database row for a component that
    // belongs to multiple kits. The normal order view expands that row into one
    // visible line per kit. In Edit mode those visible lines must keep their own
    // quantities instead of being replaced by the aggregate quantity returned by
    // edit/init for the shared database row.
    const splitDisplay = Number(item?._displaySourceCount || 0) > 1;
    const requestedQty = patch.requestedQty ?? (postReceiptAmendment && !splitDisplay ? (serverItem.quantity ?? serverItem.requestedQty ?? item?.quantityRequested) : (splitDisplay ? item?.quantityRequested : (serverItem.requestedQty ?? item?.quantityRequested)));
    const receivedQty = patch.receivedQty ?? (splitDisplay ? item?.quantityReceived : (serverItem.receivedQty ?? item?.quantityReceived));
    const remainingQty = patch.remainingQty ?? (splitDisplay ? item?.quantityRemaining : (serverItem.remainingQty ?? item?.quantityRemaining));
    const effectiveStatus = patch.status ?? serverItem.status ?? item?.status;
    const deliveredQty = patch.deliveredQty ?? (splitDisplay
      ? (/(arrived|delivered|received)/i.test(text(effectiveStatus)) ? roundQty(receivedQty) : 0)
      : (serverItem.deliveredQty ?? deliveredQuantity(item)));
    return {
      ...item,
      ...serverItem,
      ...patch,
      // The edit/init endpoint returns the raw persisted order row. The normal
      // Operations Orders view is already enriched with the proposal/kit
      // grouping metadata used by the Sort menu. Keep that presentation
      // identity from the currently displayed row so simply entering Edit mode
      // cannot move a component to another kit/product group. Explicit edits
      // still win through `patch`.
      _displayKey: item?._displayKey,
      _displaySourceIndex: item?._displaySourceIndex,
      _displaySourceCount: item?._displaySourceCount,
      productName: patch.productName ?? item?.productName ?? serverItem.productName,
      productUrl: patch.productUrl ?? item?.productUrl ?? serverItem.productUrl,
      unitPrice: patch.unitPrice ?? serverItem.unitPrice ?? item?.unitPrice,
      productTag: patch.productTag ?? item?.productTag ?? serverItem.productTag,
      productTags: patch.productTag
        ? [patch.productTag]
        : (Array.isArray(item?.productTags) ? item.productTags : serverItem.productTags),
      kitTag: patch.kitTag ?? item?.kitTag ?? serverItem.kitTag,
      kitFolderName: item?.kitFolderName ?? serverItem.kitFolderName,
      kitTags: Array.isArray(item?.kitTags) ? item.kitTags : serverItem.kitTags,
      kitMemberships: Array.isArray(item?.kitMemberships) ? item.kitMemberships : serverItem.kitMemberships,
      sourceKits: Array.isArray(item?.sourceKits) ? item.sourceKits : serverItem.sourceKits,
      sourceBreakdown: Array.isArray(item?.sourceBreakdown) ? item.sourceBreakdown : serverItem.sourceBreakdown,
      status: patch.status ?? serverItem.status ?? item?.status,
      // Keep both API-style aliases and the normalized display fields scoped to
      // this visible kit row. `serverItem` contains the aggregate values for the
      // shared database row, so leaving requestedQty/receivedQty/etc. untouched
      // makes the Edit component modal show the sum of all kit memberships.
      requestedQty,
      receivedQty,
      remainingQty,
      deliveredQty,
      quantityRequested: requestedQty,
      quantity: requestedQty,
      quantityProgress: null,
      quantityEditedBySupervisor: null,
      quantityReceived: receivedQty,
      quantityRemaining: remainingQty,
      quantityReceivedEdited: true,
    };
  };
  // Build the heavy proposal/kit expansion only when the order or edit draft
  // changes. Toggling a menu or download sheet must not re-expand 100+ rows.
  const effectiveSortMode = isEditing ? editSortModeRef.current : sortMode;
  const { tabItems, displayTabItems, groupedItems } = useMemo(() => {
    // Maintenance orders do not use stock receiving quantities. Keep their
    // complete logs visible in Received/Shipping instead of filtering to zero.
    const activeItems = fulfilledRequest ? group.items.filter(item=>!isCancelledRequestComponent(item)) : group.items;
    const baseTabItems = (maintenance || postReceiptAmendment ? activeItems : itemsForOperationsTab(activeItems, tab)).map(applyEditDraft);
  const editAdditions = isEditing
    ? (Array.isArray(editMode?.additions) ? editMode.additions : []).map((addition, index) => {
        const draftKey = text(addition?.draftKey) || `new-${index + 1}`;
        const requestedQty = roundQty(Number(addition?.requestedQty) || 0);
        const receivedQty = roundQty(Number(addition?.receivedQty) || 0);
        const remainingQty = roundQty(Number(addition?.remainingQty ?? (requestedQty - receivedQty)) || 0);
        const deliveredQty = roundQty(Number(addition?.deliveredQty) || 0);
        return {
          ...addition,
          id: `draft:${draftKey}`,
          _displayKey: `draft:${draftKey}`,
          _draftKey: draftKey,
          _isNew: true,
          quantityRequested: requestedQty,
          quantity: requestedQty,
          quantityProgress: requestedQty,
          quantityReceived: receivedQty,
          quantityRemaining: remainingQty,
          quantityReceivedEdited: true,
          deliveredQty,
          productTags: text(addition?.productTag) ? [text(addition.productTag)] : [],
          sourceKits: [],
          sourceBreakdown: [],
        };
      })
    : [];
  const tabItems = isEditing ? [...baseTabItems, ...editAdditions] : baseTabItems;
  const expandedItems = (postReceiptAmendment ? tabItems : expandOrderItemsForDisplay(tabItems)).map(applyEditDraft);
  const displayTabItems = (postReceiptAmendment ? expandedItems : itemsForOperationsTab(expandedItems, tab))
    .filter((item) => !isEditItemDeleted(item));
  const searchedDisplayItems = componentSearch.trim()
    ? displayTabItems.filter((item) => matchesOrderComponentSearch(item, componentSearch))
    : displayTabItems;
  const groupedItems = groupOrderItems(searchedDisplayItems, effectiveSortMode);
    return { tabItems, displayTabItems, groupedItems };
  }, [group.key, group.items, tab, editMode, isEditing, componentSearch, sortMode, maintenance, postReceiptAmendment, fulfilledRequest]);

  // Totals cover the complete tab, including unrendered and search-hidden
  // components, and reflect the same quantity/cost as each displayed row.
  const grandTotal = displayTabItems.reduce((sum, item) => sum + displayedOperationsTotal(item, tab), 0);

  const menuAction = (action) => {
    if (action === "edit") editSortModeRef.current = sortMode;
    setMoreOpen(false);
    onAction(action, group);
  };

  const exportActionGroup = {
    ...group,
    items: tabItems,
    orderIds: tabItems.map((item) => text(item?.id)).filter(Boolean),
  };
  const exportAction = (options) => onExport({ ...options, sortMode }, exportActionGroup, tab);
  const combinedOrderChoices = [
    {
      key: text(group?.key),
      label: text(group?.orderIdLabel) || "Order",
      userName: text(group?.createdByName) || "—",
      orderIds: exportActionGroup.orderIds,
      orderType: text(group?.orderType),
    },
    ...(Array.isArray(orderOptions) ? orderOptions : []).filter((option) => text(option?.key) !== text(group?.key)),
  ].filter((option, index, all) =>
    option?.key
    && Array.isArray(option?.orderIds)
    && option.orderIds.length
    && orderTypeKey(option?.orderType) === orderTypeKey(group?.orderType)
    && all.findIndex((candidate) => text(candidate?.key) === text(option?.key)) === index
  );
  // The Delivered tab is a quantity slice of the order.  Transfer only the
  // persisted arrived component IDs, not the still-shipping rows in the group.
  const deliveredActionItems = tab === "delivered"
    ? tabItems.filter((item) => statusIndex(item?.status) === 4 && operationsDeliveredTransferQuantity(item) > 1e-9)
    : [];
  const deliveredActionGroup = {
    ...group,
    items: deliveredActionItems,
    orderIds: [...new Set(deliveredActionItems.map((item) => text(item?.id)).filter(Boolean))],
  };
  const canTransferDelivered = tab === "delivered" && delivered && deliveredActionGroup.orderIds.length > 0;
  const canSendToStock = canTransferDelivered && orderTypeKey(group.orderType) === "requestproducts";
  const canCreateWithdrawal = canTransferDelivered && orderTypeKey(group.orderType) === "requestproducts";
  const outstandingItems = tab === "pickup" || exemptReceipt ? itemsForOperationsTab(group.items, "pickup") : [];
  // An initial receipt marks approved rows Shipped (even with zero received).
  // Later Request Products receipts use the atomic linked-batch RPC, preserving
  // any earlier deliveries and Stocktaking links. For legacy mixed-stage
  // groups, advance still-approved rows first; never send them to that RPC.
  const initialPickupItems = outstandingItems.filter(item => statusIndex(item?.status) < 3);
  const managedPickup = outstandingItems.some(item=>item.managedPreparation);
  const pickupActionItems = managedPickup ? outstandingItems : initialPickupItems.length ? initialPickupItems
    : outstandingItems.filter(item => statusIndex(item?.status) === 3 || orderTypeKey(group.orderType) === "requestproducts");
  const returnActionGroup = returnRow ? { ...group, actionScope: "withdrawal-return",
    withdrawalNumber: String(returnRow.orderIdNumber), withdrawalRevision: returnRow.withdrawalRevision } : null;
  const receiveActionGroup = returnActionGroup && tab === "pickup" ? { ...returnActionGroup, items: pickupActionItems }
    : (tab === "pickup" || exemptReceipt) ? {
    ...group,
    actionScope: managedPickup ? "prepared-receipt" : group.stage >= 3 && initialPickupItems.length === 0 && orderTypeKey(group.orderType) === "requestproducts"
      ? "remaining-batch" : undefined,
    items: pickupActionItems,
    orderIds: [...new Set(pickupActionItems.map(item => text(item?.id)).filter(Boolean))],
  } : group;
  const shippingActionItems = tab === "received"
    ? tabItems.filter((item) => statusIndex(item?.status) === 3 && (maintenance || Math.abs(receivedQuantity(item)) > 1e-9) && deliveryEligible(item))
    : [];
  const shippingActionGroup = {
    ...group,
    items: shippingActionItems,
    orderIds: [...new Set(shippingActionItems.map((item) => text(item?.id)).filter(Boolean))],
  };

  const renderItem = (item, index) => {
    const base = baseQuantity(item);
    const received = receivedQuantity(item);
    const remaining = remainingQuantity(item);
    const stage = statusIndex(item?.status);
    const safeUrl = text(item?.productUrl ?? item?.product_url);
    const itemId = text(item?.id);
    const itemName = text(item?.productName) || "Product";
    const receivedWasEdited = Boolean(item?.quantityReceivedEdited ?? item?.quantity_received_edited) || Math.abs(received) > 1e-9;
    const visibleQty = displayedOperationsQuantity(item, tab);
    const partialRemainingInAll = tab === "all"
      && stage >= 3 && stage < 5
      && !maintenance
      && Math.abs(received) > 1e-9
      && Math.abs(remaining) > 1e-9
      && Math.abs(remaining) < Math.abs(base) - 1e-9;
    const fullyOutstandingInAll = operationsShowFullyOutstandingQuantity({
      tab,
      group: { stage: group.stage, hasRemaining: group.hasRemaining, hasReceived: group.hasReceived, maintenance },
      stage,
      decision: itemDecision(item),
      base,
      received,
      delivered: Math.abs(deliveredQuantity(item)) || operationsDeliveredTransferQuantity(item),
      remaining,
    });
    // Delivered remains an actual-quantity view, not a balance view.
    const showReceivedDiff = tab === "archive" && receivedWasEdited && Math.abs(received - base) > 1e-9;
    const qtyMarkup = partialRemainingInAll || fullyOutstandingInAll
      ? <span className="sv-qty-diff"><span className="sv-qty-old">{formatQuantity(base)}</span><strong className="sv-qty-new">{formatQuantity(remaining)}</strong></span>
      : showReceivedDiff
        ? <span className="sv-qty-diff"><span className="sv-qty-old">{formatQuantity(base)}</span><strong className="sv-qty-new">{formatQuantity(received)}</strong></span>
        : <strong>{formatQuantity(visibleQty)}</strong>;
    const displayTotal = displayedOperationsTotal(item, tab);
    // Component cards show quantities and cost only.
    const openEditor = () => {
      if (!isEditing || !itemId) return;
      if (item?._isNew) {
        setEditItemState({
          mode: "add",
          draftKey: text(item?._draftKey),
          item,
          defaultStatus: text(item?.status),
          postReceiptAmendment,
          defaultReason: text(item?.reason || group?.reason),
          version: Date.now(),
        });
        return;
      }
      setEditItemState({ mode: "edit", item: applyEditDraft(item), postReceiptAmendment, version: Date.now() });
    };
    return <div
      className={`co-item next-operations-order-item ${maintenance ? layout.maintenanceItem : ""} ${isEditing ? "next-operations-editable-item" : ""}`}
      key={text(item?._displayKey) || itemId || index}
      role={isEditing ? "button" : undefined}
      tabIndex={isEditing ? 0 : undefined}
      onClick={openEditor}
      onKeyDown={isEditing ? (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openEditor(); } } : undefined}
      aria-label={isEditing ? `Edit ${itemName}` : undefined}
    >
      <div className="co-item-left">
        <div className="co-item-title">
          <div className="co-item-name">{itemName}</div>
          {/^https?:\/\//i.test(safeUrl) ? <a className="co-item-link" href={safeUrl} target="_blank" rel="noopener noreferrer" title="Open link" aria-label={`Open link for ${itemName}`} onClick={(event) => event.stopPropagation()}><ClassicOrderIcon name="external-link" /></a> : null}
          {!isEditing && item.operationsPickupIssues?.length ? <button type="button" className="co-item-link operations-pickup-issue-button"
            data-has-issue="true" aria-label={`View pickup issues for ${itemName}`} title="View pickup issues"
            onClick={event => {event.stopPropagation();setPickupIssue(item);}}><ClassicOrderIcon name="clipboard"/></button> : null}
        </div>
        {!maintenance ? <div className="co-item-sub">Unit: {formatMoney(item?.unitPrice ?? item?.unit_price ?? item?.price)} · Total: {formatMoney(displayTotal)}</div> : null}
        {item.withdrawalReturn && !isEditing ? <div className="co-item-sub">Warehouse received: {item.withdrawalWarehouseQty} · In transit: {item.withdrawalTransitQty}</div> : null}
        {!maintenance && visibleIssueDescription(item) ? <div className="co-item-issue-desc">{visibleIssueDescription(item)}</div> : null}
        {text(item?.actualIssueDescription) ? <div className="co-item-issue-desc"><b>Actual issue:</b> {text(item.actualIssueDescription)}</div> : null}
        {text(item?.repairAction) ? <div className="co-item-issue-desc"><b>Repair:</b> {text(item.repairAction)}</div> : null}
      </div>
      {!maintenance ? <div className={layout.quantity}><span>{tab === "pickup" || tab === "remaining" ? "QTY REMAINING" : "QTY"}</span>{qtyMarkup}</div> : null}
    </div>;
  };

  const workflowActions = !isEditing && ((canReceive && permitted("ship") && permitted("upload_receipt")) || (canDeliver && permitted("receive")) || (canSendToStock && permitted("send_to_stock")) || (canCreateWithdrawal && permitted("withdrawal")) || (canCreateDelivery && permitted("delivery")) || (maintenance && tab === "approved" && group.stage === 2 && !archived && permitted("maintenance_log"))) ? (
          <div className="co-modal-actions ro-actions order-detail-workflow-actions">
            {canReceive && permitted("ship") && permitted("upload_receipt") ? <button type="button" className="ro-action-btn ro-action-btn--dark" onClick={() => onAction("receive", receiveActionGroup)} disabled={busy}><ClassicOrderIcon name="truck" />Received by operations</button> : null}
            {maintenance && tab === "approved" && group.stage === 2 && !archived ? <button type="button" className="ro-action-btn ro-action-btn--dark" onClick={() => onAction("technical-visit", group)} disabled={busy}><ClassicOrderIcon name="tool" />Request Technical Visit</button> : null}
            {maintenance && tab === "approved" && group.stage === 2 && !archived && permitted("maintenance_log") ? <button type="button" className="ro-action-btn ro-action-btn--light" onClick={() => onAction("maintenance-log", group)} disabled={busy}><ClassicOrderIcon name="clipboard" />Log Maintenance</button> : null}
            {canDeliver && permitted("receive") && permitted("upload_receipt") && (!maintenance || permitted("maintenance_arrive")) ? <button type="button" className="ro-action-btn ro-action-btn--dark" onClick={() => onAction(maintenance ? "maintenance-deliver" : "deliver", maintenance ? group : returnActionGroup || shippingActionGroup)} disabled={busy}><ClassicOrderIcon name="check-circle" />{returnRow ? "Delivered to Warehouse" : "Mark as Delivered"}</button> : null}
            {canSendToStock && permitted("send_to_stock") ? <button type="button" className="ro-action-btn ro-action-btn--dark" onClick={() => onAction("send-to-stock", deliveredActionGroup)} disabled={busy}><ClassicOrderIcon name="package" />Send to Stock</button> : null}
            {canCreateWithdrawal && permitted("withdrawal") ? <button type="button" className="ro-action-btn ro-action-btn--dark" onClick={() => onAction("withdrawal", deliveredActionGroup)} disabled={busy}><ClassicOrderIcon name="repeat" />Create Withdrawal</button> : null}
            {canCreateDelivery && permitted("delivery") ? <button type="button" className="ro-action-btn ro-action-btn--dark" onClick={() => onAction("delivery", group)} disabled={busy}><ClassicOrderIcon name="package" />Create Delivery</button> : null}
          </div>) : null;
  return (
    <>
        {!isEditing && (canEditMenu || canDeleteMenu) ? <div className="co-modal-more" ref={moreRef}>
          <button type="button" className="co-modal-more-btn" aria-label="Order actions" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen((value) => !value)}>
            <span className="co-modal-more-dots" aria-hidden="true">⋮</span>
          </button>
          {moreOpen ? <div className="co-modal-more-panel" role="menu" aria-label="Order actions">
            {!archived && canEditMenu ? <button type="button" className="co-modal-more-item" role="menuitem" onClick={() => menuAction("edit")}><ClassicOrderIcon name="edit-2" /><span>Edit</span></button> : null}
            {!archived && canEditMenu ? <button type="button" className="co-modal-more-item" role="menuitem" onClick={() => menuAction("archive")}><ClassicOrderIcon name="archive" /><span>Archive</span></button> : null}
            {archived && canEditMenu ? <button type="button" className="co-modal-more-item" role="menuitem" onClick={() => menuAction("unarchive")}><ClassicOrderIcon name="rotate-ccw" /><span>UnArchive</span></button> : null}
            {canDeleteMenu ? <button type="button" className="co-modal-more-item co-modal-more-item--danger" role="menuitem" onClick={() => menuAction("delete")}><ClassicOrderIcon name="trash-2" /><span>Delete</span></button> : null}
          </div> : null}
        </div> : null}

        <div className="co-modal-scroll-region">
          {isEditing ? <div className="next-operations-edit-mode-badge"><ClassicOrderIcon name="edit-2" /><span>Edit mode</span></div> : null}
          {!isEditing ? <div className={layout.toolbar}>
            <OrderComponentSearch key={`${group.key}:${tab}`} value={componentSearch} onChange={setComponentSearch} disabled={busy} collapseOnToggle />
            {showDownload && permitted("export") ? <button type="button" className="ro-action-btn ro-action-btn--light" aria-label="Download" title="Download" onClick={() => setDownloadOpen(true)} disabled={busy}><ClassicOrderIcon name="download" /></button> : null}
            {canHistory && historyNumber ? <button type="button" className="ro-action-btn ro-action-btn--light" aria-label="Order history" title="History" aria-haspopup="dialog" onClick={() => setHistoryOpen(true)} disabled={busy}><HistoryIcon /></button> : null}
            {!maintenance ? <OrderSortButton value={sortMode} onChange={setSortMode} allowNoTag /> : null}
          </div> : null}
        <div className="next-operations-order-modal-summary" aria-label="Order summary">
          <div><span>Created Date</span><strong>{formatDate(orderCreatedDate(group))}</strong></div>
          <div><span>Delivery Date</span><strong>{formatDate(orderDeliveryDate(group))}</strong></div>
          <div><span>Components</span><strong>{maintenance && !isEditing ? tabItems.length : displayTabItems.length}</strong></div>
          <div><span>Priority</span><OrderPriorityBadge value={orderPriority(group)} /></div>
        </div>
        <OrderProgressTrack stage={orderDetailsProgressStage(group, group.stage)} />
        <div className="co-modal-body">
          {pickupReceipts.length ? <div className="co-modal-meta">
            <div className="co-meta-row"><strong>Pickup receipts from owner</strong></div>
            {pickupReceipts.map((entry, batch) => <div className="co-meta-row" key={batch}>
              <span>{entry.actor} · {formatDate(entry.at)}</span>
              <span>{(entry.photos || []).filter(file => /^https?:\/\//i.test(file.url || "")).map((file, index) =>
                <a className="next-operations-receipt-meta__link" key={index} href={file.url} target="_blank" rel="noopener noreferrer">
                  <ClassicOrderIcon name="image"/>{file.name}
                </a>)}</span>
            </div>)}
          </div> : null}
          {pickupPhotoBatches.length ? <div className="co-modal-meta">
            <div className="co-meta-row"><strong>Operations pickup receipt photos</strong></div>
            {pickupPhotoBatches.map(entry => <div className="co-meta-row" key={entry.id}>
              <span>{entry.actor} · {formatDate(entry.at)}</span>
              <span className="next-operations-receipt-meta__links">{entry.photos.filter(file => /^https?:\/\//i.test(file.url)).map((file, index) =>
                <a className="next-operations-receipt-meta__link" key={index} href={file.url} target="_blank" rel="noopener noreferrer">
                  <ClassicOrderIcon name="file-text"/><span>{file.name || `Photo ${index + 1}`}</span>
                </a>)}</span>
            </div>)}
          </div> : null}
          {(group.receiptNumber || group.operationsByName || group.receiptEntries.length || group.rejectedReason) ? <div className="co-modal-meta">
            {group.receiptNumber ? <div className="co-meta-row"><span>Store Receipt Number</span><strong>{group.receiptNumber}</strong></div> : null}
            {(group.operationsByName || group.receiptEntries.length) ? (
              <div className="next-operations-meta-pair">
                {group.operationsByName ? <div className="co-meta-row"><span>Received by</span><strong>{group.operationsByName}</strong></div> : null}
                {group.receiptEntries.length ? (
                  <div className="co-meta-row next-operations-receipt-meta">
                    <span>{returnRow ? "Warehouse receipt photos" : "Receipt photos"}</span>
                    <strong className="next-operations-receipt-meta__links">
                      {group.receiptEntries.map((entry, index) => (
                        <a
                          className="next-operations-receipt-meta__link"
                          href={entry.url}
                          target="_blank"
                          rel="noreferrer"
                          title={entry.name}
                          key={`${entry.url}-${index}`}
                        >
                          <ClassicOrderIcon name="image" />
                          <span>{entry.name || `Photo ${index + 1}`}</span>
                        </a>
                      ))}
                    </strong>
                  </div>
                ) : null}
              </div>
            ) : null}
            {group.rejectedReason ? <div className="co-meta-row co-meta-row--reason co-meta-row--reject-reason"><span>Rejected reason</span><strong>{group.rejectedReason}</strong></div> : null}
          </div> : null}

          {isEditing ? <>
            <div className="co-modal-actions ro-actions ro-actions--right order-modal-search-actions next-operations-edit-actions order-detail-toolkit">
              <OrderComponentSearch key={`${group.key}:${tab}:edit`} value={componentSearch} onChange={setComponentSearch} disabled={busy} collapseOnToggle />
              <button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancelEdit} disabled={busy}>Cancel</button>
              <button type="button" className="ro-action-btn ro-action-btn--dark" onClick={() => onSaveEdit(editChanges)} disabled={busy || (!creatorChanged && !Object.keys(editChanges).length && !(Array.isArray(editMode?.additions) && editMode.additions.length) && !Object.keys(editDeletions).length)}>{busy ? "Saving…" : "Save changes"}</button>
            </div>
            {editError ? <div role="alert" className="next-operations-edit-mode-note"><ClassicOrderIcon name="info" /><span>{editError}</span></div> : null}
            <OrderCreatorTransferField
              members={editMode?.teamMembers || []}
              originalId={editMode?.creatorOriginalId || ""}
              originalName={editMode?.creatorOriginalName || group?.createdByName || ""}
              selectedId={editMode?.creatorMemberId || ""}
              onChange={onSelectEditCreator}
              disabled={busy || postReceiptAmendment}
            />
            <div className="next-operations-edit-mode-note"><ClassicOrderIcon name="info" /><span>{postReceiptAmendment ? "Edit quantities, add components, or remove unreceived components. Amendments go to Orders Review then Accounts; existing receipts remain unchanged." : "Tap any component to edit its product, status and quantities."}</span></div>
          </> : null}

          {!maintenance ? <div className={layout.reason} dir="ltr"><span>Reason</span><strong dir="auto">{group.reason}</strong></div> : null}

          <div className={`${layout.componentsFrame} ${componentSearch.trim() ? layout.filtered : ""}`} aria-label="Order components">
          {maintenance && !isEditing ? <div className="next-maintenance-parity next-maintenance-details-embed">
            <MaintenanceComponentCards items={tabItems} query={componentSearch} onClearSearch={() => setComponentSearch("")} />
          </div> : <ProgressiveOrderGroups
            groups={groupedItems}
            mode={effectiveSortMode}
            query={componentSearch}
            sourceCount={displayTabItems.length}
            onClearSearch={() => setComponentSearch("")}
            resetKey={JSON.stringify([group?.key, tab, effectiveSortMode, componentSearch])}
            renderItem={renderItem}
          />}
          </div>
          {!maintenance ? <div className={layout.grandTotal} aria-label="Grand total for all components in this view"><span>Grand Total</span><strong>{formatMoney(grandTotal)}</strong></div> : null}
          {!isEditing && !archived && (approvalSignatures.length > 0 || allApproved) ? <OperationsApprovalSummary signatures={approvalSignatures} /> : null}
          {tab==="received" && !isEditing && group.items.some(item=>item.completeBeforeDelivery && Math.abs(remainingQuantity(item))>1e-9 && statusIndex(item?.status)===3) ? <div role="status" style={{padding:"10px 12px",borderRadius:12,background:"#FFF0D8",color:"#9A3412",fontSize:12}}>Finish receiving each incomplete component before delivering it. Complete components can be delivered separately.</div>:null}
          {!maintenance && handoffState && !isEditing ? <div role="status" style={{ borderRadius:14, padding:"13px 16px", margin:"8px 0", fontWeight:700, background:handoffState === "ready" ? "#D1FAE5" : "#FFF0D8", color:handoffState === "ready" ? "#065F46" : "#9A3412" }}>{HANDOFF_LABELS[handoffState] || "Handoff pending"}</div> : null}
          {workflowActions}
          {isEditing ? (
            <div className="next-operations-edit-footer">
              <button
                type="button"
                className="next-operations-add-component-btn"
                onClick={() => {
                  const defaultStatus = postReceiptAmendment ? "In Progress" : text(displayTabItems.find((item) => !item?._isNew)?.status)
                    || text(group?.items?.[0]?.status)
                    || (group.stage >= 4 ? "Arrived" : group.stage === 3 ? "Shipped" : "In Progress");
                  setEditItemState({
                    mode: "add",
                    draftKey: "",
                    item: null,
                    defaultStatus,
                    postReceiptAmendment,
                    defaultReason: text(group?.reason),
                    version: Date.now(),
                  });
                }}
                disabled={busy}
              >
                <span className="next-operations-add-component-btn__icon" aria-hidden="true">+</span>
                <span className="next-operations-add-component-btn__copy">
                  <strong>Add component</strong>
                  <small>Add a new component to this order</small>
                </span>
              </button>
            </div>
          ) : null}
        </div>
        </div>
        {pickupIssue ? <PickupIssueReader item={pickupIssue} onClose={() => setPickupIssue(null)}/> : null}
        {historyOpen && canHistory && historyNumber ? <OrderHistoryTimeline key={historyNumber} number={historyNumber} label={group.orderIdLabel} onClose={() => setHistoryOpen(false)} /> : null}
        <OrderDownloadModal
          open={downloadOpen}
          title={`Download ${group.orderIdLabel}`}
          columnOptions={!maintenance ? OPERATIONS_EXPORT_COLUMNS : null}
          defaultColumns={(tab === "received" || tab === "delivered") ? ["idCode", "component", "qty"] : null}
          defaultSignatureLabels={orderTypeKey(group.orderType) === "withdrawproducts" ? ["Received From", "Operations", "Storekeeper"] : ["Storekeeper", "Operations", "Delivered to"]}
          showSignatureOptions={!maintenance}
          showRepeatedComponentOptions={!maintenance}
          defaultRepeatedComponentMode="merge"
          showCombinedOrderOptions={!maintenance}
          showGrandTotalOption={!maintenance}
          orderOptions={combinedOrderChoices}
          currentOrderKey={text(group?.key)}
          onClose={() => setDownloadOpen(false)}
          onDownload={exportAction}
          onPurchaseRequisition={permitted("export") ? () => { const ids = [...new Set(exportActionGroup.orderIds)].filter((id) => /^\d+$/.test(id)); if (ids.length) router.push(`/operations-orders/purchase-requisition?ids=${encodeURIComponent(ids.join(","))}`); } : null}
        />
        <OperationsComponentEditModal
          state={editItemState}
          products={editMode?.products || []}
          statusOptions={editMode?.statusOptions || []}
          busy={busy}
          onCancel={() => setEditItemState(null)}
          onApply={(patch) => {
            if (patch?.isNew) onUpsertEditAddition(patch);
            else onPatchEditItem(patch);
            setEditItemState(null);
          }}
          onDelete={(deletion) => {
            onDeleteEditItem?.(deletion);
            setEditItemState(null);
          }}
        />
    </>
  );
}

function TechnicalVisitModal({ state, busy, error, onCancel, onSubmit }) {
  const group = state?.group;
  const [issues, setIssues] = useState({});

  useEffect(() => {
    if (!group) return;
    const initial = {};
    [...group.items]
      .sort((a, b) => text(a?.productName).localeCompare(text(b?.productName), undefined, { sensitivity: "base", numeric: true }))
      .forEach((item) => { initial[text(item?.id)] = maintenanceIssueText(item) === "—" ? "" : maintenanceIssueText(item); });
    setIssues(initial);
  }, [group]);

  useEffect(() => {
    if (!group) return undefined;
    const onKey = (event) => { if (event.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [group, busy, onCancel]);

  if (!group) return null;
  const items = [...group.items].sort((a, b) => text(a?.productName).localeCompare(text(b?.productName), undefined, { sensitivity: "base", numeric: true }));

  function submit(event) {
    event.preventDefault();
    const perItemIssues = items.map((item) => ({ orderId: text(item?.id), issueDescription: text(issues[text(item?.id)]) })).filter((entry) => entry.orderId);
    if (!perItemIssues.length || perItemIssues.some((entry) => !entry.issueDescription)) {
      onSubmit({ validationError: "Issue description is required for every component." });
      return;
    }
    const issueDescription = items.map((item, index) => `${text(item?.productName) || `Component ${index + 1}`}: ${text(issues[text(item?.id)])}`).join("\n");
    onSubmit({ issueDescription, perItemIssues });
  }

  return <div className="co-submodal-overlay is-open next-operations-tech-visit-overlay" aria-hidden="false" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
    <form className="co-submodal-dialog next-operations-tech-visit-dialog" role="dialog" aria-modal="true" onSubmit={submit}>
      <button type="button" className="co-submodal-close" onClick={onCancel} disabled={busy} aria-label="Close technical visit" />
      <div className="co-submodal-header next-operations-tech-visit-header"><div className="req-edit-icon"><ClassicOrderIcon name="tool" /></div><div><div className="co-submodal-title">Request Technical Visit</div><div className="co-submodal-sub">Review the issue description for every maintenance component before sending the request.</div></div></div>
      <div className="co-submodal-body next-operations-tech-visit-body">
        <div className="next-operations-tech-visit-list">{items.map((item, index) => { const id = text(item?.id); return <section className="next-operations-tech-visit-card" key={id || index}><div className="next-operations-tech-visit-card__head"><span>Component {index + 1}</span><strong>{text(item?.productName) || "Component"}</strong></div><label className="co-submodal-field"><span className="co-submodal-label">Issue Description</span><textarea className="co-submodal-textarea" rows={4} value={issues[id] ?? ""} onChange={(event) => setIssues((current) => ({ ...current, [id]: event.target.value }))} placeholder="Describe this component issue" disabled={busy} /></label></section>; })}</div>
        <div className="co-submodal-error" role="alert" aria-live="polite">{error}</div>
      </div>
      <div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button><button type="submit" className="ro-action-btn ro-action-btn--dark" disabled={busy}>{busy ? "Requesting…" : "Confirm"}</button></div>
    </form>
  </div>;
}

function MaintenanceModernSelect({ value, options, placeholder, searchable = false, onChange, disabled = false, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapRef = useRef(null);
  const selected = options.find((option) => text(option.value) === text(value));
  const selectedLabel = selected?.label || text(value) || placeholder;
  const visible = searchable && query.trim() ? options.filter((option) => lower(option.label).includes(lower(query))) : options;

  useEffect(() => {
    if (!open) return undefined;
    const outside = (event) => { if (!wrapRef.current?.contains(event.target)) setOpen(false); };
    const key = (event) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", key); };
  }, [open]);

  useEffect(() => { if (!open) setQuery(""); }, [open]);

  return (
    <div ref={wrapRef} className={`next-maintenance-modern-select ${open ? "is-open" : ""} ${disabled ? "is-disabled" : ""}`}>
      <button type="button" className="next-maintenance-modern-select__trigger" aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel || placeholder} disabled={disabled} onClick={() => setOpen((state) => !state)}><span>{selectedLabel}</span><ClassicOrderIcon name="chevron-down" /></button>
      {open ? <div className="next-maintenance-modern-select__menu" role="listbox" aria-label={ariaLabel || placeholder}>
        {searchable ? <div className="next-maintenance-modern-select__search"><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search components" autoFocus /></div> : null}
        <div className="next-maintenance-modern-select__options">
          <button type="button" role="option" aria-selected={!value} className={`next-maintenance-modern-select__option ${!value ? "is-selected" : ""}`} onClick={() => { onChange(""); setOpen(false); }}><span>{placeholder}</span>{!value ? <ClassicOrderIcon name="check" /> : null}</button>
          {visible.map((option) => <button type="button" role="option" aria-selected={text(value) === text(option.value)} className={`next-maintenance-modern-select__option ${text(value) === text(option.value) ? "is-selected" : ""}`} onClick={() => { onChange(option.value); setOpen(false); }} key={`${text(option.value)}-${text(option.label)}`}><span>{option.label}</span>{text(value) === text(option.value) ? <ClassicOrderIcon name="check" /> : null}</button>)}
          {searchable && query.trim() && !visible.length ? <div className="next-maintenance-modern-select__empty">No matching components</div> : null}
        </div>
      </div> : null}
    </div>
  );
}

function emptyLogForItem(item) {
  const existingSpares = normalizeSpareEntries(item);
  return {
    orderId: text(item?.id),
    productName: text(item?.productName) || "Component",
    issueDescription: maintenanceIssueText(item),
    serialNumber: text(item?.serialNumber),
    resolutionMethod: text(item?.resolutionMethod),
    actualIssueDescription: text(item?.actualIssueDescription),
    repairAction: text(item?.repairAction),
    spareParts: existingSpares.length ? existingSpares : [{ id: "", name: "", qty: 1 }],
  };
}

function OperationsMaintenanceLogModal({ group, options, busy, error, onCancel, onSubmit }) {
  const [logs, setLogs] = useState([]);

  useEffect(() => {
    setLogs(group ? [...group.items].sort((a, b) => text(a?.productName).localeCompare(text(b?.productName), undefined, { sensitivity: "base", numeric: true })).map(emptyLogForItem) : []);
  }, [group]);

  useEffect(() => {
    if (!group) return undefined;
    const onKey = (event) => { if (event.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [group, busy, onCancel]);

  if (!group) return null;
  const resolutionMethods = (Array.isArray(options?.resolutionMethods) ? options.resolutionMethods : []).map((option) => ({ value: text(option?.name ?? option?.value ?? option), label: text(option?.name ?? option?.label ?? option) })).filter((option) => option.value);
  const spareOptions = (Array.isArray(options?.spareParts) ? options.spareParts : []).map((option) => ({ value: text(option?.id ?? option?.value ?? option?.name), label: text(option?.name ?? option?.label ?? option?.value) })).filter((option) => option.value || option.label);

  function patchLog(index, patch) {
    setLogs((current) => current.map((entry, entryIndex) => entryIndex === index ? { ...entry, ...patch } : entry));
  }

  function patchSpare(logIndex, spareIndex, patch) {
    setLogs((current) => current.map((entry, entryIndex) => {
      if (entryIndex !== logIndex) return entry;
      const spareParts = entry.spareParts.map((part, partIndex) => partIndex === spareIndex ? { ...part, ...patch } : part);
      return { ...entry, spareParts };
    }));
  }

  function addSpare(logIndex) {
    setLogs((current) => current.map((entry, entryIndex) => entryIndex === logIndex ? { ...entry, spareParts: [...entry.spareParts, { id: "", name: "", qty: 1 }] } : entry));
  }

  function removeSpare(logIndex, spareIndex) {
    setLogs((current) => current.map((entry, entryIndex) => {
      if (entryIndex !== logIndex) return entry;
      const spareParts = entry.spareParts.filter((_, partIndex) => partIndex !== spareIndex);
      return { ...entry, spareParts: spareParts.length ? spareParts : [{ id: "", name: "", qty: 1 }] };
    }));
  }

  function submit(event) {
    event.preventDefault();
    const normalized = logs.map((entry) => {
      const spareParts = entry.spareParts.map((part) => {
        const id = text(part?.id);
        const selected = spareOptions.find((option) => text(option?.value) === id);
        const name = text(selected?.label ?? part?.name);
        const qtyValue = Number(part?.qty);
        const qty = Number.isFinite(qtyValue) && qtyValue > 0 ? Math.max(1, Math.round(qtyValue)) : 1;
        return { id, name, qty };
      }).filter((part) => part.id || part.name);
      return {
        orderId: entry.orderId,
        serialNumber: text(entry.serialNumber),
        resolutionMethod: text(entry.resolutionMethod),
        actualIssueDescription: text(entry.actualIssueDescription),
        repairAction: text(entry.repairAction),
        spareParts,
        sparePartIds: spareParts.map((part) => part.id).filter(Boolean),
        sparePartNames: spareParts.map((part) => part.name).filter(Boolean),
      };
    });
    onSubmit(normalized);
  }

  return (
    <div className="co-submodal-overlay is-open next-maintenance-log-overlay" aria-hidden="false" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
      <form className="co-submodal-dialog req-maintenance-log-dialog next-maintenance-log-dialog" role="dialog" aria-modal="true" onSubmit={submit}>
        <button type="button" className="co-submodal-close" onClick={onCancel} disabled={busy} aria-label="Close" />
        <div className="co-submodal-header next-maintenance-log-header"><div className="req-edit-icon"><ClassicOrderIcon name="clipboard" /></div><div><div className="co-submodal-title">Log Maintenance</div></div></div>
        <div className="co-submodal-body req-maintenance-log-body">
          <div className="req-maintenance-log-items">
            {logs.map((entry, logIndex) => <section className="req-maintenance-log-card next-maintenance-log-card" key={entry.orderId || logIndex}>
              <div className="req-maintenance-log-card__head"><div><div className="req-maintenance-log-card__label">Component {logIndex + 1}</div><div className="req-maintenance-log-card__title">{entry.productName}</div><div className="req-maintenance-log-card__issue"><span>Issue:</span> {entry.issueDescription}</div></div></div>
              <div className="req-maintenance-log-card__fields">
                <label className="co-submodal-field next-maintenance-serial-field"><span className="co-submodal-label">Serial Number</span><input className="co-submodal-input" type="text" value={entry.serialNumber} onChange={(event) => patchLog(logIndex, { serialNumber: event.target.value })} disabled={busy} placeholder="Enter equipment serial number" autoComplete="off" /></label>
                <label className="co-submodal-field"><span className="co-submodal-label">Resolution Method</span><MaintenanceModernSelect value={entry.resolutionMethod} options={resolutionMethods} placeholder="Select resolution method" onChange={(value) => patchLog(logIndex, { resolutionMethod: value })} disabled={busy} ariaLabel={`Resolution method for ${entry.productName}`} /></label>
                <label className="co-submodal-field"><span className="co-submodal-label">The Actual Issue Description</span><textarea className="co-submodal-textarea" dir="auto" value={entry.actualIssueDescription} onChange={(event) => patchLog(logIndex, { actualIssueDescription: event.target.value })} disabled={busy} rows={4} placeholder="Write the actual issue description" /></label>
                <label className="co-submodal-field"><span className="co-submodal-label">Repair Action</span><textarea className="co-submodal-textarea" dir="auto" value={entry.repairAction} onChange={(event) => patchLog(logIndex, { repairAction: event.target.value })} disabled={busy} rows={4} placeholder="Write the repair action" /></label>
                <div className="co-submodal-field req-maintenance-log-card__spares">
                  <div className="req-maintenance-spare-head"><span className="co-submodal-label">Spare parts replaced</span></div>
                  <div className="req-maintenance-spare-list">{entry.spareParts.map((part, spareIndex) => <div className="req-maintenance-spare-row next-maintenance-spare-row" key={`${logIndex}-${spareIndex}`}>
                    <div className="co-submodal-field req-maintenance-spare-row__part"><span className="co-submodal-label">Spare part</span><MaintenanceModernSelect value={part.id || part.name} options={spareOptions} placeholder="Select component" searchable onChange={(value) => { const selected = spareOptions.find((option) => option.value === value); patchSpare(logIndex, spareIndex, { id: selected ? value : "", name: selected?.label || value }); }} disabled={busy} ariaLabel={`Spare part ${spareIndex + 1} for ${entry.productName}`} /></div>
                    <label className="co-submodal-field req-maintenance-spare-row__qty"><span className="co-submodal-label">Qty</span><input className="co-submodal-input" type="number" min="1" step="1" inputMode="numeric" value={part.qty} onChange={(event) => patchSpare(logIndex, spareIndex, { qty: event.target.value })} disabled={busy} /></label>
                    <button type="button" className="req-maintenance-spare-row__remove" onClick={() => removeSpare(logIndex, spareIndex)} disabled={busy} aria-label={entry.spareParts.length <= 1 ? "Clear spare part" : "Remove spare part"}><span aria-hidden="true">×</span></button>
                  </div>)}</div>
                  <button type="button" className="req-maintenance-spare-add req-maintenance-spare-add--full" onClick={() => addSpare(logIndex)} disabled={busy}><span className="req-maintenance-spare-add__icon">+</span><span>Add spare part</span></button>
                </div>
              </div>
            </section>)}
          </div>
          <div className="co-submodal-error" role="alert" aria-live="polite">{error}</div>
        </div>
        <div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button><button type="submit" className="ro-action-btn ro-action-btn--dark" disabled={busy}>{busy ? "Saving…" : "Confirm"}</button></div>
      </form>
    </div>
  );
}


function OperationsMaintenanceDoneModal({ group, busy, error, onCancel, onSubmit }) {
  const [files, setFiles] = useState([]);
  const [receiptNumbers, setReceiptNumbers] = useState([""]);
  const inputRef = useRef(null);
  const requiresReceiptNumbers = Boolean(group?.items?.flatMap(normalizeSpareEntries).length);

  useEffect(() => {
    setFiles([]);
    setReceiptNumbers([""]);
  }, [group?.key]);

  useEffect(() => {
    if (!group) return undefined;
    const onKey = (event) => { if (event.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [group, busy, onCancel]);

  if (!group) return null;

  function submit(event) {
    event.preventDefault();
    onSubmit({ files, receiptNumbers });
  }

  function patchReceipt(index, value) {
    setReceiptNumbers((current) => current.map((entry, entryIndex) => entryIndex === index ? value : entry));
  }

  function removeReceipt(index) {
    setReceiptNumbers((current) => {
      const next = current.filter((_, entryIndex) => entryIndex !== index);
      return next.length ? next : [""];
    });
  }

  return (
    <div className="co-submodal-overlay is-open next-maintenance-receipt-overlay" aria-hidden="false" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
      <form className="co-submodal-dialog next-maintenance-receipt-dialog" role="dialog" aria-modal="true" onSubmit={submit}>
        <button type="button" className="co-submodal-close" onClick={onCancel} disabled={busy} aria-label="Close" />
        <div className="co-submodal-header"><div><div className="co-submodal-title">Upload Signed Maintenance Report</div><div className="co-submodal-sub">Please upload the maintenance report after it has been signed.</div></div></div>
        <div className="co-submodal-body">
          {requiresReceiptNumbers ? <div className="co-submodal-field next-maintenance-receipt-numbers"><span className="co-submodal-label">Store Receipt Number</span><div className="co-submodal-inputs next-maintenance-receipt-inputs">{receiptNumbers.map((value, index) => <div className="next-maintenance-receipt-input-row" key={index}><input className="co-submodal-input req-delivery-receipt-input" value={value} onChange={(event) => patchReceipt(index, event.target.value)} placeholder={index === 0 ? "e.g. 12345, 67890" : "Other receipt number"} disabled={busy} inputMode="numeric" aria-label={`Store Receipt Number ${index + 1}`} />{index > 0 ? <button type="button" className="next-maintenance-receipt-input-remove" onClick={() => removeReceipt(index)} disabled={busy} aria-label={`Remove Store Receipt Number ${index + 1}`}>×</button> : null}</div>)}</div><button type="button" className="ro-action-btn ro-action-btn--light co-submodal-add" onClick={() => setReceiptNumbers((current) => [...current, ""])} disabled={busy}>Add Other Receipt</button></div> : null}
          <div className="co-submodal-field"><span className="co-submodal-label">Signed maintenance report images</span><input ref={inputRef} className="co-upload-field__input" type="file" accept="image/*" multiple hidden onChange={(event) => setFiles(Array.from(event.target.files || []))} disabled={busy} /><button type="button" className="co-upload-field next-maintenance-upload-field" onClick={() => inputRef.current?.click()} disabled={busy}><span className="co-upload-field__icon"><ClassicOrderIcon name="upload-cloud" /></span><span className="co-upload-field__content"><span className="co-upload-field__title">{files.length ? `${files.length} image${files.length === 1 ? "" : "s"} selected` : "Choose images"}</span><span className="co-upload-field__meta">{files.length ? files.map((file) => file.name).join(" • ") : "PNG, JPG or WEBP"}</span></span></button></div>
          <div className="co-submodal-error" role="alert" aria-live="polite">{error}</div>
        </div>
        <div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button><button type="submit" className="ro-action-btn ro-action-btn--dark" disabled={busy || !files.length}>{busy ? "Uploading…" : "Confirm"}</button></div>
      </form>
    </div>
  );
}


function EditPasswordModal({ state, busy, error, onCancel, onSubmit }) {
  const [password, setPassword] = useState("");
  useEffect(() => setPassword(""), [state?.group?.key]);
  if (!state) return null;
  return <div className="co-submodal-overlay is-open" aria-hidden="false"><form className="co-submodal-dialog req-edit-dialog" role="dialog" aria-modal="true" onSubmit={(event) => { event.preventDefault(); onSubmit(password); }}><button type="button" className="co-submodal-close" onClick={onCancel} aria-label="Close"/><div className="co-submodal-header req-edit-header"><div className="req-edit-icon"><ClassicOrderIcon name="edit-2" /></div><div><div className="co-submodal-title">Edit operations order</div></div></div><div className="co-submodal-body"><label className="co-submodal-label">Admin password</label><input className="co-submodal-input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoFocus disabled={busy}/><div className="co-submodal-error" role="alert">{error}</div></div><div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button><button type="submit" className="ro-action-btn ro-action-btn--dark" disabled={busy || !password.trim()}>{busy ? "Checking…" : "Continue"}</button></div></form></div>;
}

function OperationsModernDropdown({
  label,
  value,
  options = [],
  onChange,
  placeholder = "Select option",
  searchable = false,
  searchPlaceholder = "Search…",
  disabled = false,
}) {
  const rootRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const normalizedOptions = (Array.isArray(options) ? options : [])
    .map((option) => typeof option === "string"
      ? { value: option, label: option, searchText: option }
      : {
          ...option,
          value: text(option?.value),
          label: text(option?.label),
          searchText: text(option?.searchText || `${option?.label || ""} ${option?.meta || ""}`),
        })
    .filter((option) => option.value);
  const selected = normalizedOptions.find((option) => String(option.value) === String(value || "")) || null;
  const normalizedQuery = lower(query);
  const visibleOptions = normalizedOptions.filter((option) => (
    !normalizedQuery || lower(option.searchText || option.label).includes(normalizedQuery)
  ));

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open, value]);

  return (
    <div className={`next-operations-modern-select ${open ? "is-open" : ""}`} ref={rootRef}>
      <span className="co-submodal-label">{label}</span>
      <button
        type="button"
        className="next-operations-modern-select__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <span className={selected ? "" : "is-placeholder"}>{selected?.label || placeholder}</span>
        <ClassicOrderIcon name="chevron-down" />
      </button>
      {open ? (
        <div className="next-operations-modern-select__menu">
          {searchable ? (
            <div className="next-operations-modern-select__search-wrap">
              <input
                className="next-operations-modern-select__search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={searchPlaceholder}
                autoFocus
              />
            </div>
          ) : null}
          <div className="next-operations-modern-select__options" role="listbox">
            {visibleOptions.length ? visibleOptions.map((option) => {
              const active = String(option.value) === String(value || "");
              return (
                <button
                  type="button"
                  className={`next-operations-modern-select__option ${active ? "is-selected" : ""}`}
                  role="option"
                  aria-selected={active}
                  key={option.value}
                  onClick={() => {
                    onChange(option.value);
                    setOpen(false);
                    setQuery("");
                  }}
                >
                  <span className="next-operations-modern-select__option-copy">
                    <strong>{option.label}</strong>
                    {option.meta ? <small>{option.meta}</small> : null}
                  </span>
                  {active ? <ClassicOrderIcon name="check" /> : null}
                </button>
              );
            }) : <div className="next-operations-modern-select__empty">No matching products.</div>}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function OperationsComponentEditModal({ state, products = [], statusOptions = [], busy, onCancel, onApply, onDelete }) {
  const isAddMode = state?.mode === "add";
  const amendment = state?.postReceiptAmendment === true;
  const item = state?.item || null;
  const isDraftAddition = isAddMode && item?._isNew && Boolean(text(state?.draftKey || item?._draftKey));
  const canDeleteItem = Boolean(item && (isDraftAddition || (!isAddMode && (!amendment || canCancelPostReceiptComponent(item)))));
  const [form, setForm] = useState(null);
  const [validationError, setValidationError] = useState("");
  const [customizeIdOpen, setCustomizeIdOpen] = useState(false);
  const customizeIdInputRef = useRef(null);

  useEffect(() => {
    if (!item && !isAddMode) {
      setForm(null);
      setValidationError("");
      setCustomizeIdOpen(false);
      return;
    }

    const source = item || {};
    const sourceSpecific = Number(source?._displaySourceCount || 0) > 1;
    const fallbackStatus = text(state?.defaultStatus) || "In Progress";
    const status = text(source?.status) || fallbackStatus;
    const requested = isAddMode && !item
      ? 1
      : Number(sourceSpecific
          ? (source?.quantityRequested ?? requestedQuantity(source))
          : (source?.requestedQty ?? source?.quantityRequested ?? requestedQuantity(source))) || 0;
    const received = isAddMode && !item
      ? (/(arrived|delivered|received)/i.test(status) ? requested : 0)
      : Number(sourceSpecific
          ? (source?.quantityReceived ?? receivedQuantity(source))
          : (source?.receivedQty ?? source?.quantityReceived ?? receivedQuantity(source))) || 0;
    const remaining = isAddMode && !item
      ? roundQty(requested - received)
      : Number(sourceSpecific
          ? (source?.quantityRemaining ?? remainingQuantity(source))
          : (source?.remainingQty ?? source?.quantityRemaining ?? remainingQuantity(source))) || 0;
    const delivered = isAddMode && !item
      ? (/(arrived|delivered|received)/i.test(status) ? received : 0)
      : Number(sourceSpecific
          ? (/(arrived|delivered|received)/i.test(status) ? received : 0)
          : (source?.deliveredQty ?? deliveredQuantity(source))) || 0;
    const matchedProduct = products.find((product) => String(product?.id || "") === String(source?.productId || ""))
      || products.find((product) => lower(product?.name) === lower(source?.productName));

    setForm({
      id: isAddMode ? "" : text(source?.id),
      draftKey: text(state?.draftKey || source?._draftKey),
      productId: text(matchedProduct?.id || source?.productId),
      productName: text(matchedProduct?.name || source?.productName),
      status,
      requestedQty: String(requested),
      receivedQty: String(received),
      remainingQty: String(remaining),
      deliveredQty: String(delivered),
      unitPrice: String(source?.unitPrice ?? source?.unit_price ?? source?.price ?? matchedProduct?.unitPrice ?? ""),
      productTag: text(source?.productTag ?? source?.product_tag) || text(matchedProduct?.tags?.[0]),
      kitTag: text(source?.kitTag ?? source?.kit_tag),
      reason: text(source?.reason) || text(state?.defaultReason),
      issueDescription: text(source?.issueDescription ?? source?.issue_description),
      productUrl: text(source?.productUrl ?? source?.product_url ?? matchedProduct?.url),
      productIdCode: text(source?.productIdCode ?? source?.idCode ?? matchedProduct?.displayId),
      customizeId: text(source?.customizeId ?? source?.customize_id),
    });
    setCustomizeIdOpen(Boolean(text(source?.customizeId ?? source?.customize_id)));
    setValidationError("");
  }, [item?.id, item?._draftKey, state?.version, state?.defaultStatus, state?.defaultReason, state?.draftKey, products, isAddMode]);

  if ((!item && !isAddMode) || !form) return null;

  const isFinalStatus = /^(arrived|delivered|received)$/i.test(form.status);
  const num = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const syncRequested = (value) => setForm((current) => {
    const requested = num(value);
    const received = num(current.receivedQty);
    return {
      ...current,
      requestedQty: value,
      remainingQty: String(roundQty(requested - received)),
      deliveredQty: /(arrived|delivered|received)/i.test(current.status) ? String(roundQty(received)) : "0",
    };
  });
  const syncReceived = (value) => setForm((current) => {
    const requested = num(current.requestedQty);
    const received = num(value);
    return {
      ...current,
      receivedQty: value,
      remainingQty: String(roundQty(requested - received)),
      deliveredQty: /(arrived|delivered|received)/i.test(current.status) ? String(roundQty(received)) : "0",
    };
  });
  const syncRemaining = (value) => setForm((current) => {
    const requested = num(current.requestedQty);
    const remaining = num(value);
    const received = roundQty(requested - remaining);
    return {
      ...current,
      remainingQty: value,
      receivedQty: String(received),
      deliveredQty: /(arrived|delivered|received)/i.test(current.status) ? String(received) : "0",
    };
  });
  const syncDelivered = (value) => setForm((current) => {
    if (!/(arrived|delivered|received)/i.test(current.status)) return current;
    const requested = num(current.requestedQty);
    const delivered = num(value);
    return {
      ...current,
      deliveredQty: value,
      receivedQty: String(delivered),
      remainingQty: String(roundQty(requested - delivered)),
    };
  });

  function selectProduct(productId) {
    const product = products.find((entry) => String(entry?.id || "") === String(productId || ""));
    if (!product) {
      setForm((current) => ({ ...current, productId }));
      return;
    }
    setForm((current) => ({
      ...current,
      productId: String(product.id),
      productName: text(product.name),
      productUrl: text(product.url),
      unitPrice: product.unitPrice === null || product.unitPrice === undefined ? "" : String(product.unitPrice),
      productTag: text(product?.tags?.[0]) || current.productTag,
      productIdCode: text(product?.displayId),
      customizeId: String(current?.productId || "") === String(product.id) ? current.customizeId : "",
    }));
    if (String(form?.productId || "") !== String(product.id)) setCustomizeIdOpen(false);
    setValidationError("");
  }

  function selectStatus(value) {
    setForm((current) => {
      const final = /(arrived|delivered|received)/i.test(value);
      const received = num(current.receivedQty);
      return { ...current, status: value, deliveredQty: final ? String(roundQty(received)) : "0" };
    });
    setValidationError("");
  }

  function submit(event) {
    event.preventDefault();
    const numericKeys = ["requestedQty", "receivedQty", "remainingQty", "deliveredQty"];
    if (amendment && (num(form.requestedQty) < num(form.receivedQty) || (isAddMode && num(form.requestedQty) <= 0))) {
      setValidationError("Requested quantity must cover received units. New components need a positive quantity.");
      return;
    }
    if (!form.productId && (!amendment || isAddMode)) {
      setValidationError("Please select a component.");
      return;
    }
    if (!form.status) {
      setValidationError("Please select a status.");
      return;
    }
    if (numericKeys.some((key) => form[key] === "" || !Number.isFinite(Number(form[key])))) {
      setValidationError("All quantity fields must contain valid numbers.");
      return;
    }
    setValidationError("");
    const source = Array.isArray(item?.sourceBreakdown) ? item.sourceBreakdown[0] : null;
    const sourceSpecific = !isAddMode && Number(item?._displaySourceCount || 0) > 1;
    onApply({
      isNew: isAddMode,
      draftKey: isAddMode ? (text(form.draftKey) || text(state?.draftKey)) : "",
      id: isAddMode ? "" : form.id,
      editKey: isAddMode ? "" : (text(item?._displayKey) || form.id),
      sourceSpecific,
      sourceIndex: !isAddMode && Number.isInteger(item?._displaySourceIndex) ? item._displaySourceIndex : null,
      sourceCount: !isAddMode && Number.isInteger(item?._displaySourceCount) ? item._displaySourceCount : null,
      sourceKitId: isAddMode ? "" : text(source?.kitId),
      sourceKitName: isAddMode ? text(form.kitTag) : text(source?.kitTag || form.kitTag),
      productId: form.productId,
      productName: form.productName,
      productUrl: form.productUrl,
      status: form.status,
      requestedQty: roundQty(Number(form.requestedQty)),
      receivedQty: roundQty(Number(form.receivedQty)),
      remainingQty: roundQty(Number(form.remainingQty)),
      deliveredQty: roundQty(Number(form.deliveredQty)),
      unitPrice: form.unitPrice === "" ? null : Number(form.unitPrice),
      productTag: form.productTag,
      kitTag: form.kitTag,
      reason: form.reason,
      issueDescription: form.issueDescription,
      customizeId: text(form.customizeId) || null,
    });
  }

  async function deleteComponent() {
    if (!canDeleteItem || busy) return;
    const confirmed = await confirmDeleteAction({
      title: "Delete component?",
      itemType: "component",
      itemName: text(form?.productName) || "this component",
      message: isDraftAddition ? "Remove this unsaved component from your draft?" : amendment
        ? `“${text(form?.productName) || "This component"}” will be cancelled after Orders Review and Accounts approve the amendment. Prepared or received quantities cannot be removed.`
        : `“${text(form?.productName) || "This component"}” will be removed from this order when you save the order changes.`,
      cancelLabel: "No, keep it.",
      confirmLabel: "Yes, Delete!",
    });
    if (!confirmed) return;
    if (isDraftAddition) {
      onDelete?.({isNew:true,draftKey:text(state?.draftKey || item?._draftKey)});
      return;
    }

    const source = Array.isArray(item?.sourceBreakdown) ? item.sourceBreakdown[0] : null;
    const sourceSpecific = Number(item?._displaySourceCount || 0) > 1;
    onDelete?.({
      id: text(item?.id),
      editKey: text(item?._displayKey) || text(item?.id),
      sourceSpecific,
      sourceIndex: Number.isInteger(item?._displaySourceIndex) ? item._displaySourceIndex : null,
      sourceCount: Number.isInteger(item?._displaySourceCount) ? item._displaySourceCount : null,
      sourceKitId: text(source?.kitId),
      sourceKitName: text(source?.kitTag || source?.kitName || item?.kitTag),
      productName: text(form?.productName || item?.productName),
    });
  }

  const statuses = Array.from(new Set([...(statusOptions || []), form.status].map(text).filter(Boolean)));
  const productOptions = (Array.isArray(products) ? products : []).map((product) => ({
    value: String(product?.id || ""),
    label: text(product?.name) || "Unnamed product",
    meta: text(product?.displayId),
    searchText: `${product?.displayId || ""} ${product?.name || ""}`,
  }));
  const statusDropdownOptions = statuses.map((status) => ({ value: status, label: status, searchText: status }));

  return (
    <div className="co-submodal-overlay is-open next-operations-component-edit-overlay" aria-hidden="false">
      <form className="co-submodal-dialog next-operations-component-edit-dialog" role="dialog" aria-modal="true" onSubmit={submit}>
        <button type="button" className="co-submodal-close" onClick={onCancel} disabled={busy} aria-label={isAddMode ? "Close component creator" : "Close component editor"} />
        <div className="co-submodal-header req-edit-header next-operations-component-edit-header">
          <div className="req-edit-icon"><ClassicOrderIcon name="edit-2" /></div>
          <div><div className="co-submodal-title">{isAddMode ? "Add component" : "Edit component"}</div></div>
        </div>
        <div className="co-submodal-body next-operations-component-edit-body">
          <div className="next-operations-edit-grid next-operations-edit-grid--primary">
            <OperationsModernDropdown
              label="Component"
              value={form.productId}
              options={productOptions}
              onChange={selectProduct}
              placeholder="Select component"
              searchable
              searchPlaceholder="Search by component name or ID code…"
              disabled={busy || (amendment && !isAddMode)}
            />
            <OperationsModernDropdown
              label="Status"
              value={form.status}
              options={statusDropdownOptions}
              onChange={selectStatus}
              placeholder="Select status"
              disabled={busy || amendment}
            />
          </div>

          <div className="next-operations-custom-id-row">
            <label className="co-submodal-field next-operations-edit-field next-operations-custom-id-display">
              <span className="co-submodal-label">ID</span>
              <input
                className="co-submodal-input"
                value={text(form.productIdCode)}
                placeholder="No ID"
                readOnly
                aria-label="Component ID"
              />
            </label>
            <button
              type="button"
              className={`next-operations-customize-id-btn ${customizeIdOpen ? "is-active" : ""}`}
              onClick={() => {
                setCustomizeIdOpen((current) => {
                  const next = !current;
                  if (!current) window.setTimeout(() => customizeIdInputRef.current?.focus(), 20);
                  return next;
                });
              }}
              disabled={busy || amendment}
            >
              <ClassicOrderIcon name="edit-2" />
              <span>Customize ID</span>
            </button>
            {customizeIdOpen ? (
              <label className="co-submodal-field next-operations-edit-field next-operations-custom-id-input">
                <span className="co-submodal-label">Customized ID</span>
                <input
                  ref={customizeIdInputRef}
                  className="co-submodal-input"
                  type="text"
                  value={form.customizeId}
                  onChange={(event) => setForm((current) => ({ ...current, customizeId: event.target.value }))}
                  placeholder={text(form.productIdCode) ? `Original ID: ${text(form.productIdCode)}` : "Enter a temporary ID"}
                  disabled={busy}
                />
                <span className="next-operations-edit-hint">Saved only for this order component and its Stocktaking row.</span>
              </label>
            ) : null}
          </div>

          <div className="next-operations-edit-section">
            <div className="next-operations-edit-section__title">Quantities</div>
            <div className="next-operations-edit-qty-grid">
              <label className="co-submodal-field next-operations-edit-field"><span className="co-submodal-label">Requested Qty</span><input className="co-submodal-input" type="number" step="any" value={form.requestedQty} onChange={(event) => syncRequested(event.target.value)} disabled={busy || (amendment && !isAddMode && isFinalStatus)} /></label>
              <label className="co-submodal-field next-operations-edit-field"><span className="co-submodal-label">Received Qty</span><input className="co-submodal-input" type="number" step="any" value={form.receivedQty} onChange={(event) => syncReceived(event.target.value)} disabled={busy || amendment} /></label>
              <label className="co-submodal-field next-operations-edit-field"><span className="co-submodal-label">Remaining Qty</span><input className="co-submodal-input" type="number" step="any" value={form.remainingQty} onChange={(event) => syncRemaining(event.target.value)} disabled={busy || amendment} /></label>
              <label className="co-submodal-field next-operations-edit-field"><span className="co-submodal-label">Delivered Qty</span><input className="co-submodal-input" type="number" step="any" value={form.deliveredQty} onChange={(event) => syncDelivered(event.target.value)} disabled={busy || amendment || !isFinalStatus} /><span className="next-operations-edit-hint">Available when status is Arrived/Delivered.</span></label>
            </div>
          </div>

          <div className="next-operations-edit-grid">
            <label className="co-submodal-field next-operations-edit-field"><span className="co-submodal-label">Product tag</span><input className="co-submodal-input" value={form.productTag} onChange={(event) => setForm((current) => ({ ...current, productTag: event.target.value }))} disabled={busy || amendment} /></label>
            <label className="co-submodal-field next-operations-edit-field"><span className="co-submodal-label">Kit tag</span><input className="co-submodal-input" value={form.kitTag} onChange={(event) => setForm((current) => ({ ...current, kitTag: event.target.value }))} disabled={busy || amendment} /></label>
          </div>
          <label className="co-submodal-field next-operations-edit-field next-operations-edit-field--wide"><span className="co-submodal-label">Reason</span><input className="co-submodal-input" value={form.reason} onChange={(event) => setForm((current) => ({ ...current, reason: event.target.value }))} disabled={busy || amendment} /></label>
          <label className="co-submodal-field next-operations-edit-field next-operations-edit-field--wide"><span className="co-submodal-label">Issue description</span><textarea className="co-submodal-textarea" rows={3} value={form.issueDescription} onChange={(event) => setForm((current) => ({ ...current, issueDescription: event.target.value }))} disabled={busy || amendment} /></label>
          {validationError ? <div className="co-submodal-error next-operations-component-edit-error" role="alert">{validationError}</div> : null}
        </div>
        <div className="co-submodal-actions next-operations-component-edit-actions">
          {(!isAddMode || isDraftAddition) ? <button type="button" className="ro-action-btn next-operations-component-delete-btn" onClick={deleteComponent} disabled={busy || !canDeleteItem} title={!canDeleteItem ? "Received, shipping or delivered components cannot be removed." : "Delete component"}><ClassicOrderIcon name="trash-2" /><span>Delete</span></button> : null}
          <button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="ro-action-btn ro-action-btn--dark" disabled={busy || ((!amendment || isAddMode) && !form.productId) || !form.status || (amendment && !isAddMode && isFinalStatus)}>{busy ? "Saving…" : isAddMode ? "Add component" : "Save component"}</button>
        </div>
      </form>
    </div>
  );
}

function ArchiveModal({ state, busy, error, onCancel, onSubmit }) {
  const [password, setPassword] = useState("");
  useEffect(() => setPassword(""), [state?.group?.key]);
  if (!state) return null;
  return <div className="co-submodal-overlay is-open" aria-hidden="false"><form className="co-submodal-dialog req-edit-dialog" role="dialog" aria-modal="true" onSubmit={(event) => { event.preventDefault(); onSubmit(password); }}><button type="button" className="co-submodal-close" onClick={onCancel} aria-label="Close"/><div className="co-submodal-header req-edit-header"><div className="req-edit-icon"><ClassicOrderIcon name="archive" /></div><div><div className="co-submodal-title">Archive operations order</div><div className="co-submodal-sub">Enter the Operations Orders admin password to move this order to Archive.</div></div></div><div className="co-submodal-body"><label className="co-submodal-label">Admin password</label><input className="co-submodal-input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoFocus disabled={busy}/><div className="co-submodal-error" role="alert">{error}</div></div><div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button><button type="submit" className="ro-action-btn ro-action-btn--dark" disabled={busy || !password.trim()}>{busy ? "Archiving…" : "Archive"}</button></div></form></div>;
}

function DeletePasswordModal({ state, busy, error, onCancel, onSubmit }) {
  const [password, setPassword] = useState("");
  useEffect(() => setPassword(""), [state?.group?.key]);
  if (!state) return null;
  return <DeleteVerificationDialog
    title={`Delete ${state.group?.orderIdLabel || "order"}`}
    password={password}
    onPasswordChange={setPassword}
    busy={busy}
    error={error}
    onCancel={onCancel}
    onSubmit={onSubmit}
  />;
}

function DeleteConfirmationModal({ state, busy, error, onCancel, onConfirm }) {
  if (!state) return null;
  const count = state.group?.orderIds?.length || 1;
  return <DeleteConfirmDialog
    title={`Delete ${state.group?.orderIdLabel || "order"}?`}
    message={`You are about to permanently delete this order and all ${count} saved component${count === 1 ? "" : "s"}. This cannot be undone.`}
    busy={busy}
    error={error}
    onCancel={onCancel}
    onConfirm={onConfirm}
  />;
}

export function ReceiveModal({ state, busy, error, onCancel, onSubmit, orderDialog }) {
  const group = state?.group;
  const returnPickup = group?.actionScope === "withdrawal-return";
  const [pickupPhotos, setPickupPhotos] = useState([]);
  const [step, setStep] = useState("quantities");
  const [componentIssues, setComponentIssues] = useState({});
  const [activeIssue, setActiveIssue] = useState(null);
  const [issueDraft, setIssueDraft] = useState("");
  const [photoError, setPhotoError] = useState("");
  const requestId = useRef(null);
  const stepHeading = useRef(null);
  const previousStep = useRef("quantities");
  const [quantities, setQuantities] = useState({});
  const [searchQuery, setSearchQuery] = useState("");
  const [legacyLinkConfirmed, setLegacyLinkConfirmed] = useState(false);
  const overlay = useRef(null);
  const close = useRef(null);
  const titleId = useId();
  const isOpen = Boolean(group);
  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    const el = overlay.current;
    const viewport = window.visualViewport;
    const update = () => {
      const height = Math.min(window.innerHeight, viewport?.height ?? window.innerHeight);
      el?.style.setProperty("--operations-visible-height", `${Math.floor(height)}px`);
      el?.style.setProperty("--operations-visible-top", `${Math.floor(Math.max(0, viewport?.offsetTop ?? 0))}px`);
    };
    update();
    window.addEventListener("resize", update);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, [isOpen]);
  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    const active = document.activeElement;
    const attributes = ["inert", "aria-hidden", "aria-modal"].map(name => [name, orderDialog?.getAttribute(name)]);
    close.current?.focus({preventScroll:true});
    orderDialog?.setAttribute("inert", "");
    orderDialog?.setAttribute("aria-hidden", "true");
    orderDialog?.removeAttribute("aria-modal");
    return () => {
      for (const [name, value] of attributes) {
        if (value == null) orderDialog?.removeAttribute(name);
        else orderDialog?.setAttribute(name, value);
      }
      if (active instanceof HTMLElement && active.isConnected) active.focus({preventScroll:true});
    };
  }, [isOpen, orderDialog]);
  useLayoutEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    if (step !== "quantities") stepHeading.current?.focus({preventScroll:true});
    else close.current?.focus({preventScroll:true});
  }, [step]);
  const closeStep = () => {
    if (busy) return;
    if (step === "quantities") return onCancel();
    setStep("quantities");
    setPhotoError("");
  };
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeStep();
      } else if (event.key === "Tab") {
        const controls = [...(overlay.current?.querySelectorAll("button:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href]") || [])]
          .filter(control => control.getClientRects().length);
        const current = controls.indexOf(document.activeElement);
        if (controls.length && (current < 0 || (event.shiftKey && current === 0) || (!event.shiftKey && current === controls.length - 1))) {
          event.preventDefault();
          controls[event.shiftKey ? controls.length - 1 : 0].focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, busy, onCancel, step]);
  useEffect(() => {
    if (!group) return;
    // Receive-now values must always start empty. The order quantity is shown
    // separately as read-only so confirming the modal can never receive the
    // whole outstanding quantity by accident.
    setQuantities({});
    setStep("quantities");
    setComponentIssues({});
    setActiveIssue(null);
    setIssueDraft("");
    setPhotoError("");
    requestId.current = null;
    setSearchQuery("");
    setLegacyLinkConfirmed(false);
    setPickupPhotos([]);
  }, [group]);
  if (!group) return null;
  const searchNeedle = lower(searchQuery);
  const visibleItems = group.items.filter((item) => {
    if (!searchNeedle) return true;
    return [
      item?.productName,
      item?.idCode,
      item?.displayId,
      item?.productTag,
      item?.kitTag,
      item?.reason,
    ].map(lower).some((value) => value.includes(searchNeedle));
  });
  const receivableItems = group.items.filter((item) => Math.abs(operationsPickupQuantity(item,remainingQuantity(item))) > 1e-9);
  const isLegacyLinkedCandidate = (item) => (
    group?.actionScope === "remaining-batch"
    && /(arrived|delivered|received)/i.test(text(item?.status))
    && Math.abs(receivedQuantity(item)) <= 1e-9
    && Math.abs(operationsPickupQuantity(item,remainingQuantity(item))) > 1e-9
  );
  const selectedLegacyCandidates = receivableItems.filter((item) => {
    const id = text(item?.id);
    const amount = Math.max(0, finite(quantities[id]));
    return isLegacyLinkedCandidate(item) && amount > 1e-9;
  });
  const needsLegacyReview = selectedLegacyCandidates.length > 0;
  const hasReceiveQuantity = receivableItems.some((item) => {
    const id = text(item?.id);
    const maxNow = Math.abs(operationsPickupQuantity(item,remainingQuantity(item)));
    return Math.min(maxNow, Math.max(0, finite(quantities[id]))) > 1e-9;
  });
  const allReceiveQuantitiesSelected = receivableItems.length > 0 && receivableItems.every((item) => {
    const id = text(item?.id);
    const maxNow = Math.abs(operationsPickupQuantity(item,remainingQuantity(item)));
    return Math.min(maxNow, Math.max(0, finite(quantities[id]))) >= maxNow - 1e-9;
  });
  const setItemReceiveAll = (item, checked) => {
    const id = text(item?.id);
    const maxNow = Math.abs(operationsPickupQuantity(item,remainingQuantity(item)));
    if (!id || maxNow <= 1e-9) return;
    setQuantities((current) => ({ ...current, [id]: checked ? formatQuantity(maxNow) : "" }));
  };
  const setAllReceiveQuantities = (checked) => {
    setQuantities((current) => {
      const next = { ...current };
      group.items.forEach((item) => {
        const id = text(item?.id);
        const maxNow = Math.abs(operationsPickupQuantity(item,remainingQuantity(item)));
        if (!id || maxNow <= 1e-9) return;
        next[id] = checked ? formatQuantity(maxNow) : "";
      });
      return next;
    });
  };
  const selectedCount = receivableItems.filter(item => Math.max(0, finite(quantities[text(item?.id)])) > 1e-9).length;
  const invalidQuantity = group.items.some(item => {
    const raw = quantities[text(item?.id)];
    if (raw == null || raw === "") return false;
    const max = Math.abs(operationsPickupQuantity(item, remainingQuantity(item)));
    const value = Number(raw);
    return !Number.isFinite(value) || value < 0 || value > max;
  });
  const confirmDisabled = !hasReceiveQuantity || invalidQuantity || (needsLegacyReview && !legacyLinkConfirmed);
  const withdraw = orderTypeKey(group.orderType) === "withdrawproducts";
  const [icon, accent, accentDark] = withdraw ? ["log-out", "#ef4444", "#b91c1c"] : ["shopping-cart", "#22c55e", "#15803d"];

  const saveWithPhotos = (files) => {
    if (busy || confirmDisabled) return;
    setPickupPhotos(files);
    if (!files.length || files.length > 5 || files.some(file => !/^(image\/(jpeg|png|webp))$/i.test(file.type))) {
      setPhotoError("Choose one to five JPG, PNG or WEBP receipt photos.");
      setPickupPhotos([]);
      return;
    }
    setPhotoError("");
    if (!requestId.current) requestId.current = crypto.randomUUID();
    onSubmit({requestId:requestId.current, quantities, files, componentIssues,
      legacyLinkConfirmed:needsLegacyReview && legacyLinkConfirmed});
  };

  return createPortal(<div className="next-classic-orders-parity next-classic-operations-parity handoff-detail-portal operations-receive-portal">
    <div ref={overlay} className={`co-modal-overlay is-open ${layout.operationsOverlay} handoff-detail-overlay`}
      onMouseDown={event => { if (event.currentTarget === event.target) closeStep(); }}>
      <section className={`co-modal-dialog next-operations-order-modal ${layout.redesign} handoff-detail-dialog operations-receive-sheet ${step !== "quantities" ? "operations-receive-sheet--small" : ""}`}
        role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy || undefined}>
        <span className="co-modal-type-badge" style={{"--co-order-type-accent":accent,"--co-order-type-accent-dark":accentDark}} aria-hidden="true"><ClassicOrderIcon name={icon}/></span>
        <button ref={close} type="button" className={layout.operationsClose} aria-label={step === "quantities" ? "Close receipt" : "Back to quantities"} onClick={closeStep} disabled={busy}><ClassicOrderIcon name="x"/></button>
        <div className="co-modal-header"><div className="co-modal-head-left"><div className="co-modal-status" id={titleId}>{group.orderIdLabel || "Order"}<span className="oh-receive-sr"> Receive components</span></div></div></div>
        {step === "quantities" ? <form className="oh-preparation-form oh-receive-form" onSubmit={event => {
          event.preventDefault();
          if (!busy && !confirmDisabled) {setPhotoError("");setPickupPhotos([]);setStep("photos");}
        }}>
          <div className="oh-preparation-scroll">
            <OrderQuantitySearch value={searchQuery} onChange={setSearchQuery} disabled={busy}/>
            <OrderQuantitySummary selected={selectedCount} total={receivableItems.length} checked={allReceiveQuantitiesSelected}
              disabled={busy || !receivableItems.length} label="Receive all" onChange={setAllReceiveQuantities}/>
            <div className="oh-preparation-list">{visibleItems.length ? visibleItems.map(item => {
              const id = text(item?.id);
              const name = text(item?.productName) || "Component";
              const remaining = remainingQuantity(item);
              const maxNow = Math.abs(operationsPickupQuantity(item, remaining));
              const receiveNow = Math.min(maxNow, Math.max(0, finite(quantities[id])));
              const receiveAllSelected = maxNow > 1e-9 && receiveNow >= maxNow - 1e-9;
              return <OrderQuantityRow key={id} name={name} url={item?.productUrl ?? item?.product_url}
                code={text(item?.idCode || item?.displayId)} selected={receiveNow > 1e-9}
                adjacentAction={!withdraw ? <button type="button" className="oh-preparation-link operations-pickup-issue-button"
                  aria-label={`Edit issue for ${name}`} title="Component issue" data-has-issue={Boolean(componentIssues[id] || item.operationsPickupIssues?.length)}
                  disabled={busy} onClick={() => {setActiveIssue({id,name,history:item.operationsPickupIssues || []});
                    setIssueDraft(componentIssues[id] || "");setStep("issue");}}>
                  <ClassicOrderIcon name="clipboard"/>
                </button> : null}
                checked={receiveAllSelected} disabled={busy || maxNow <= 1e-9}
                checkboxLabel={`Receive full available quantity for ${name}`} onToggle={checked => setItemReceiveAll(item, checked)}
                limit={maxNow} limitLabel="Available" limitDisplay={formatQuantity(maxNow)}
                inputLabel="Received" inputAriaLabel={`Quantity received now for ${name}`} value={quantities[id] ?? ""}
                invalid={Number(quantities[id]) > maxNow || Number(quantities[id]) < 0}
                onValueChange={value => setQuantities(current => ({...current,[id]:value}))}/>;
            }) : <p>No components match your search.</p>}</div>
            {invalidQuantity ? <p className="oh-error" role="alert">Enter a quantity within the available balance.</p> : null}
            {needsLegacyReview ? (
              <label className="oh-receive-legacy">
                <input type="checkbox" checked={legacyLinkConfirmed} disabled={busy} onChange={event => setLegacyLinkConfirmed(event.target.checked)}
                  aria-label="Confirm review of historical Stocktaking links and physically outstanding receipt"/>
                <span>
                  <strong>Verify historical Stocktaking link</strong>
                  <span>Legacy component ID{selectedLegacyCandidates.length === 1 ? "" : "s"} {selectedLegacyCandidates.map(item => text(item?.id)).join(", ")}:
                    Confirm the remaining quantity was not delivered before. A historical stock record may have a zero balance because it was consumed. Only the new receipt will be placed into a separate batch, with no changes to the original stock link.</span>
                  <strong>{legacyLinkConfirmed ? "Confirmed: quantity not previously delivered" : "I confirm this quantity was not previously delivered."}</strong>
                </span>
              </label>
            ) : null}
          </div>
          <OrderQuantityFooter error={error} busy={busy} disabled={confirmDisabled} onCancel={onCancel}
            submitLabel="Confirm receipt" busyLabel="Receiving…"/>
        </form> : step === "photos" ? <div className="oh-preparation-form oh-receive-form">
          <div className="oh-preparation-scroll">
            <h2 className="oh-pickup-step-heading" ref={stepHeading} tabIndex={-1}>{returnPickup ? "Pickup receipt from the owner" : "Pickup receipt photos"}</h2>
            <label className="oh-receive-upload">
              <input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy}
                aria-label="Choose receipt photos" onChange={event => {
                  const files = Array.from(event.target.files || []);
                  event.target.value = "";
                  if (files.length) saveWithPhotos(files);
                }}/>
              <ClassicOrderIcon name="upload-cloud"/>
              <span><strong>{busy ? "Uploading and confirming…" : "Choose receipt photos"}</strong>
                <small>{pickupPhotos.length ? pickupPhotos.map(file => file.name).join(" · ") : "1–5 photos · JPG, PNG or WEBP"}</small></span>
            </label>
            <p className="oh-pickup-step-hint">Selecting photos uploads them and confirms this receipt.</p>
          </div>
          <footer className="oh-action-footer oh-preparation-actions">
            {photoError || error ? <p className="oh-error" role="alert">{photoError || error}</p> : null}
            <div><button className="oh-cancel" type="button" onClick={closeStep} disabled={busy}>Back</button>
              {pickupPhotos.length && !busy && error ? <button className="oh-primary" type="button" onClick={() => saveWithPhotos(pickupPhotos)}>Retry upload</button> : null}</div>
          </footer>
        </div> : <form className="oh-preparation-form oh-receive-form" onSubmit={event => {
          event.preventDefault();
          if (!activeIssue) return;
          const next = issueDraft.trim();
          setComponentIssues(current => {
            const updated = {...current};
            if (next) updated[activeIssue.id] = next; else delete updated[activeIssue.id];
            return updated;
          });
          closeStep();
        }}>
          <div className="oh-preparation-scroll">
            <h2 className="oh-pickup-step-heading" ref={stepHeading} tabIndex={-1}>Component issue</h2>
            <strong dir="auto">{activeIssue?.name}</strong>
            <label className="oh-receive-field"><span>Issue description</span>
              <textarea rows={4} maxLength={1000} dir="auto" value={issueDraft}
                onChange={event => setIssueDraft(event.target.value)} className="co-submodal-input"/></label>
            <p className="oh-pickup-step-hint">This issue will be saved with the confirmed receipt.</p>
            {activeIssue?.history?.length ? <div className="operations-pickup-issue-history">
              <strong>Previous issues</strong>{activeIssue.history.map(issue => <div key={issue.id}>
                <p dir="auto">{issue.text}</p><small>{issue.actor} · {formatDate(issue.at)}</small>
              </div>)}
            </div> : null}
          </div>
          <OrderQuantityFooter busy={false} disabled={false} onCancel={closeStep} submitLabel="Save issue"/>
        </form>}
      </section>
    </div>
  </div>, document.body);
}

function ConfirmModal({ state, busy, error, onCancel, onSubmit }) {
  const [receiptPhotos, setReceiptPhotos] = useState([]);
  const [restoreZeroedRows, setRestoreZeroedRows] = useState(false);
  const receiptPhotosInputRef = useRef(null);
  useEffect(() => { setReceiptPhotos([]); setRestoreZeroedRows(false); }, [state?.action, state?.group?.key]);
  if (!state) return null;
  const configs = { archive: ["Archive operations order", "Move this order and all of its components to Archive?", "Archive", "archive"], approve: ["Approve operations order", "Every component in this order will be approved by Operations.", "Approve", "check-circle"], deliver: ["Mark order delivered", "Upload the receipt photos to mark the order Delivered and automatically send its received quantities to Stocktaking. Send to Stock remains available for manual reconciliation.", "Mark delivered", "check-circle"], unarchive: ["Restore archived order", "The order will return to the active workflow.", "UnArchive", "rotate-ccw"], withdrawal: ["Create withdrawal order", "A new withdrawal order will be created from delivered quantities.", "Create Withdrawal", "log-out"], delivery: ["Create delivery order", "A new delivery order will be created from delivered quantities.", "Create Delivery", "package"], "send-to-stock": ["Send to Stock?", `Add the delivered components of ${text(state?.group?.orderIdLabel) || "this order"} to the requester's Stocktaking folder? Components already added will not be duplicated.`, "Confirm & Send", "package"] };
  const returnDelivery = state.action === "deliver" && state.group?.actionScope === "withdrawal-return";
  const config = returnDelivery ? ["Delivered to Warehouse", "Upload the signed Warehouse receipt to close this Withdrawal. No further Stocktaking deduction will be made.", "Confirm delivery", "check-circle"] : configs[state.action] || ["Confirm action", "Continue with this operation?", "Continue", "check-circle"];
  const isDeliver = state.action === "deliver";
  return <div className="co-submodal-overlay is-open" aria-hidden="false"><form className="co-submodal-dialog" role="dialog" aria-modal="true" onSubmit={(event) => { event.preventDefault(); onSubmit(isDeliver ? { files: receiptPhotos } : state.action === "send-to-stock" ? { restoreZeroedRows } : {}); }}><button type="button" className="co-submodal-close" onClick={onCancel} aria-label="Close"/><div className="co-submodal-header req-edit-header"><div className="req-edit-icon"><ClassicOrderIcon name={config[3]} /></div><div><div className="co-submodal-title">{config[0]}</div><div className="co-submodal-sub">{config[1]}</div></div></div><div className="co-submodal-body">{isDeliver ? <div className="co-submodal-field"><span className="co-submodal-label">{returnDelivery ? "Warehouse receipt photos" : "Receipt photos"} <em>Required</em></span><input ref={receiptPhotosInputRef} className="co-upload-field__input" type="file" accept="image/*" multiple hidden required onChange={(event) => setReceiptPhotos(Array.from(event.target.files || []))} disabled={busy} /><button type="button" className="co-upload-field next-maintenance-upload-field" onClick={() => receiptPhotosInputRef.current?.click()} disabled={busy}><span className="co-upload-field__icon"><ClassicOrderIcon name="upload-cloud" /></span><span className="co-upload-field__content"><span className="co-upload-field__title">{receiptPhotos.length ? `${receiptPhotos.length} photo${receiptPhotos.length === 1 ? "" : "s"} selected` : "Choose receipt photos"}</span><span className="co-upload-field__meta">{receiptPhotos.length ? receiptPhotos.map((file) => file.name).join(" • ") : "PNG, JPG or WEBP"}</span></span></button></div> : null}{state.action === "send-to-stock" ? <label className="next-operations-stock-restore-option"><input type="checkbox" checked={restoreZeroedRows} onChange={(event) => setRestoreZeroedRows(event.target.checked)} disabled={busy}/><span><strong>Restore zero-quantity entries</strong><small>Only select this if this Stocktaking folder was deleted or cleared before. It will restore previously linked rows that are currently zero, and may also restore quantities that were consumed normally.</small></span></label> : null}<div className="co-submodal-error" role="alert">{error}</div></div><div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button><button type="submit" className="ro-action-btn ro-action-btn--dark" disabled={busy || (isDeliver && !receiptPhotos.length) || (returnDelivery && receiptPhotos.length > 5)}>{busy ? (isDeliver ? "Uploading…" : "Working…") : config[2]}</button></div></form></div>;
}


export default function OperationsOrdersHeavyModals({
  selected,
  approvalSignatures = [],
  orderDialog,
  tab,
  busy,
  onCloseOrder,
  onAction,
  onExport,
  orderOptions,
  editMode,
  onPatchEditItem,
  onUpsertEditAddition,
  onDeleteEditItem,
  onSelectEditCreator,
  onSaveEdit,
  onCancelEdit,
  permissions = {},
  actionState,
  actionError,
  maintenanceOptions,
  onCancelAction,
  onSubmitAction,
  deleteConfirm,
  deleteError,
  onCancelDelete,
  onConfirmDelete,
}) {
  if (!selected && !actionState) return null;
  return (
    <>
      {selected && orderDialog ? createPortal(<OrderModal
        group={selected}
        approvalSignatures={approvalSignatures}
        orderDialog={orderDialog}
        tab={tab}
        busy={busy}
        onClose={onCloseOrder}
        onAction={onAction}
        onExport={onExport}
        orderOptions={orderOptions}
        editMode={editMode}
        onPatchEditItem={onPatchEditItem}
        onUpsertEditAddition={onUpsertEditAddition}
        onDeleteEditItem={onDeleteEditItem}
        onSelectEditCreator={onSelectEditCreator}
        onSaveEdit={onSaveEdit}
        onCancelEdit={onCancelEdit}
        editError={actionError}
        permissions={permissions}
      />, orderDialog) : null}
      <DeleteConfirmationModal state={deleteConfirm} busy={busy} error={deleteError} onCancel={onCancelDelete} onConfirm={onConfirmDelete} />
      <ReceiveModal state={actionState?.action === "receive" ? actionState : null} orderDialog={orderDialog} busy={busy} error={actionError} onCancel={onCancelAction} onSubmit={onSubmitAction} />
      <TechnicalVisitModal state={actionState?.action === "technical-visit" ? actionState : null} busy={busy} error={actionError} onCancel={onCancelAction} onSubmit={onSubmitAction} />
      <OperationsMaintenanceLogModal group={actionState?.action === "maintenance-log" ? actionState.group : null} options={maintenanceOptions || {}} busy={busy} error={actionError} onCancel={onCancelAction} onSubmit={onSubmitAction} />
      <OperationsMaintenanceDoneModal group={actionState?.action === "maintenance-deliver" ? actionState.group : null} busy={busy} error={actionError} onCancel={onCancelAction} onSubmit={onSubmitAction} />
      <ConfirmModal state={["approve", "deliver", "archive", "unarchive", "withdrawal", "delivery", "send-to-stock"].includes(actionState?.action) ? actionState : null} busy={busy} error={actionError} onCancel={onCancelAction} onSubmit={onSubmitAction} />
    </>
  );
}

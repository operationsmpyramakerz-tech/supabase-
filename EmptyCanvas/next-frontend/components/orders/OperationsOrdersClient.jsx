"use client";
import { operationsPickupQuantity, orderHandoffState, HANDOFF_LABELS } from "../../lib/order-handoff-policy.mjs";

import { operationsArrivedItemVisible, operationsHasOutstandingQuantity, operationsMatchesTab, operationsEffectiveApprovalStage, operationsApprovalRowMatches, operationsTabForType, operationsPickupRowMatches } from "../../lib/operations-remaining-status.mjs";
import { orderCardAllows } from "../../lib/order-data-scope.mjs";
import { cancellationAmendmentLine } from "../../lib/operations-component-removal.mjs";
import { isPartiallyDeliveredOrder } from "../../lib/order-partial-delivery.mjs";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ClassicOrderIcon from "./ClassicOrderIcon";
import UnifiedOrderCreatorPopover, { creatorPopoverPlacement } from "./UnifiedOrderCreatorPopover";

import { withSingleOrderSourceAttribution } from "../../lib/order-kit-attribution.mjs";
import { useOrderApprovalSignatures } from "./OrderApprovalSignatures";
import { isProductFulfillment } from "../../lib/order-fulfillment-progress.mjs";
import { createOrderDetailsLoader } from "./orderDetailsLoader";
import { cancelOrderOpenTimer, loadOrderAndModalWithMetrics, markOrderOpenStarted, reportOrderVisibleAfterPaint, warmOrderModalOnIdle } from "./orderOpeningPerformance";
import OperationsOrderSheet from "./OperationsOrderSheet";
import OrdersPerformancePanel from "./OrdersPerformancePanel";
import OrderTypeBadge from "./OrderTypeBadge";
import OrdersEmptyState, { sortOrderGroups } from "./OrdersEmptyState";
import ConnectedOrderStatusTabs from "./ConnectedOrderStatusTabs";
import OperationsTabMotion from "./OperationsTabMotion";
import OrdersListLoading from "./OrdersListLoading";
import ActionLoadingModal, { useActionLoading } from "../ActionLoadingModal";
import { loadTeamMemberPublicProfile } from "../../lib/team-member-public-client";

const loadOperationsOrdersHeavyModals = () => import("./OperationsOrdersHeavyModals");


// Direct route handlers live under the configured /next basePath. Keep the
// explicit prefix so client requests stay inside the standalone Next deployment.
const DIRECT_API_BASE = "/next/api";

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

const STATUS_TABS = [
  { key: "all", label: "All", icon: "layers" },
  { key: "pickup", label: "Pickup", icon: "package" },
  { key: "received", label: "Shipping", icon: "truck" },
  { key: "delivered", label: "Delivered", icon: "check-circle" },
  { key: "archive", label: "Archive", icon: "archive" },
];

const STATUS_COLORS = {
  "under-supervision": { bg: "#FFEDD5", fg: "#9A3412", bd: "#FED7AA" },
  approved: { bg: "#D1FAE5", fg: "#065F46", bd: "#A7F3D0" },
  rejected: { bg: "#FEE2E2", fg: "#B91C1C", bd: "#FECACA" },
  remaining: { bg: "#FEF3C7", fg: "#92400E", bd: "#FDE68A" },
  received: { bg: "#DBEAFE", fg: "#1D4ED8", bd: "#BFDBFE" },
  shipped: { bg: "#DBEAFE", fg: "#1D4ED8", bd: "#BFDBFE" },
  delivered: { bg: "#D1FAE5", fg: "#065F46", bd: "#A7F3D0" },
  arrived: { bg: "#D1FAE5", fg: "#065F46", bd: "#A7F3D0" },
  archive: { bg: "#EDE9FE", fg: "#6D28D9", bd: "#DDD6FE" },
  mixed: { bg: "#F3F4F6", fg: "#374151", bd: "#D1D5DB" },
};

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
  return text(item?.issueDescription ?? item?.reason) || "—";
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
  if (tab === "delivered") return source.filter((item) => operationsArrivedItemVisible({
    stage: statusIndex(item?.status),
    received: receivedQuantity(item),
    delivered: deliveredQuantity(item),
    remaining: remainingQuantity(item),
  }));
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

function itemStatus(item) {
  const stage = statusIndex(item?.status);
  if (stage >= 5) return { label: "Archive", className: "status-archive" };
  if (stage >= 4) return { label: "Delivered", className: "status-arrived" };
  if (stage >= 3) return { label: "Shipping", className: "status-shipped" };
  const decision = itemDecision(item);
  if (decision === "rejected") return { label: "Rejected", className: "status-rejected" };
  if (decision === "approved") return { label: "Approved", className: "status-approved" };
  return { label: "Under Supervision", className: "status-under-supervision" };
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

function useClassicHeaderSearch(query, setQuery, placeholder) {
  useEffect(() => {
    const input = document.querySelector(".classic-app-shell .main-header .searchbar input");
    if (!input) return undefined;
    const previousPlaceholder = input.getAttribute("placeholder") || "Search";
    const previousLabel = input.getAttribute("aria-label") || "Search";
    input.placeholder = placeholder;
    input.setAttribute("aria-label", placeholder.replace(/\.{3}$/, ""));
    input.value = query;
    const listener = (event) => setQuery(String(event.target?.value || ""));
    input.addEventListener("input", listener);
    return () => {
      input.removeEventListener("input", listener);
      input.placeholder = previousPlaceholder;
      input.setAttribute("aria-label", previousLabel);
    };
  }, [placeholder, setQuery]);

  useEffect(() => {
    const input = document.querySelector(".classic-app-shell .main-header .searchbar input");
    if (input && input.value !== query) input.value = query;
  }, [query]);
}

function statusVars(group) {
  if (group.hasRejected && group.hasApproved && group.stage <= 2) return STATUS_COLORS.mixed;
  return STATUS_COLORS[group.state] || STATUS_COLORS["under-supervision"];
}

function StatusPill({ group, tab = "", className = "co-status-btn" }) {
  if (tab === "pickup") {
    const colors = STATUS_COLORS.approved;
    return <span className={className} style={{ "--tag-bg": colors.bg, "--tag-fg": colors.fg, "--tag-border": colors.bd }}>Ready for Pickup</span>;
  }
  const handoff = group.hasApproved && group.stage <= 2 ? orderHandoffState(group) : "";
  if (handoff) {
    const colors = handoff === "ready" || handoff === "collected" ? STATUS_COLORS.approved : handoff === "preparing" ? STATUS_COLORS.received : STATUS_COLORS["under-supervision"];
    return <span className={className} style={{ "--tag-bg": colors.bg, "--tag-fg": colors.fg, "--tag-border": colors.bd }}>{HANDOFF_LABELS[handoff] || "Handoff pending"}</span>;
  }
  const forceShipping = (tab === "received" && (group.stage === 3 || group.hasShipping)) ||
     (group.stage === 3 && group.items.some(item => item.withdrawalReturn));
  const partialDelivered = (tab === "all" || tab === "delivered") && isPartiallyDeliveredOrder({
    stage: group.stage,
    hasRemaining: group.hasRemaining,
    hasReceived: group.hasReceived,
    maintenance: isMaintenance(group.orderType),
  });
  const vars = forceShipping ? STATUS_COLORS.received : partialDelivered ? STATUS_COLORS.remaining : statusVars(group);
  const label = forceShipping ? "Shipping" : partialDelivered ? "Partially Delivered" : statusLabel(group);
  return <span className={className} style={{ "--tag-bg": vars.bg, "--tag-fg": vars.fg, "--tag-border": vars.bd }}>{label}</span>;
}

function MixedStatusPill() {
  return <span className="co-status-btn sv-mixed-approval-pill" aria-label="Approved and Rejected"><span className="sv-mixed-approval-pill__part sv-mixed-approval-pill__part--approved">Approved</span><span className="sv-mixed-approval-pill__part sv-mixed-approval-pill__part--rejected">Rejected</span></span>;
}

function writeOperationsEditTransfer(data, group) {
  try {
    const products = Array.isArray(data?.products) ? data.products : [];
    if (!products.length) return "";
    const orderType = text(data?.orderType || group?.orderType);
    const reason = text(data?.reason || group?.reason);
    const priorityLevel = text(data?.priorityLevel) || "Normal";
    const requestedDeliveryDate = text(data?.requestedDeliveryDate);
    const patched = products.map((item) => ({ ...item, reason: text(item?.reason) || reason }));
    const editKey = `ops-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const payload = JSON.stringify({ products: patched, orderType, reason, priorityLevel, requestedDeliveryDate, editToken: text(data?.editToken), source: "operations-orders-next", ts: Date.now() });
    const typeKey = orderTypeKey(orderType) || "default";
    const keys = [
      `shopping_cart:edit_payload:v2:${editKey}`,
      `shopping_cart:edit_fallback:v1:${typeKey}`,
      "shopping_cart:edit_fallback:v1:default",
    ];
    for (const storage of [window.sessionStorage, window.localStorage]) {
      try {
        keys.forEach((key) => storage.setItem(key, payload));
        storage.setItem("shopping_cart:edit_pending:v2", JSON.stringify({ key: editKey, orderType, reason, ts: Date.now() }));
        if (orderType) storage.setItem("shopping_cart:edit_target_type:v1", orderType);
      } catch {}
    }
    return editKey;
  } catch {
    return "";
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function OperationsOrderCard({ group, tab, onOpen, onCreator, onPrefetch, canOpen = true }) {
  return (
    <article className="co-card next-operations-order-card" role={canOpen ? "button" : undefined} tabIndex={canOpen ? 0 : undefined} aria-label={canOpen ? `Open ${group.orderIdLabel}` : group.orderIdLabel} onPointerEnter={(event) => { if (canOpen && (event.pointerType === "mouse" || event.pointerType === "pen")) onPrefetch(group, true); }} onPointerLeave={() => { if (canOpen) onPrefetch(null, true); }} onFocus={(event) => { if (canOpen && event.target === event.currentTarget) onPrefetch(group); }} onClick={() => { if (canOpen) onOpen(group); }} onKeyDown={(event) => { if (canOpen && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onOpen(group); } }}>
      <div className="co-top">
        <div className="co-main">
          <OrderTypeBadge type={group.orderType} color={group.orderTypeColor} />
          <div className="orders-workspace-order-info">
            <div className="co-title">{group.orderIdLabel}</div>
            <div className="orders-workspace-user" title={group.createdByName || "Unknown user"}>{group.createdByName || "Unknown user"}</div>
          </div>
        </div>
        <div className="next-operations-card-head-actions">
          <div className="next-operations-card-status">
            {group.stage === 2 && group.hasApproved && group.hasRejected && !orderHandoffState(group) ? <MixedStatusPill /> : <StatusPill group={group} tab={tab} />}
          </div>
          <button type="button" className="co-creator-btn next-operations-creator-btn" aria-label={`Created by ${group.createdByName || "user"}`} title={`Created by ${group.createdByName || "user"}`} onClick={(event) => { event.preventDefault(); event.stopPropagation(); onCreator?.(event.currentTarget, group); }}>
            <span className="next-operations-creator-icon"><ClassicOrderIcon name="user" /></span>
          </button>
        </div>
      </div>
    </article>
  );
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Could not read ${file.name || "image"}.`)); };
    image.src = url;
  });
}

async function fileToOptimizedDataUrl(file) {
  if (!file?.type?.startsWith("image/")) throw new Error("Signed reports must be image files.");
  const image = await loadImage(file);
  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  const maxSide = 1600;
  let scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
  let quality = 0.78;
  let dataUrl = "";

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: false });
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    dataUrl = canvas.toDataURL("image/jpeg", quality);
    if (dataUrl.length <= 900_000) break;
    scale *= 0.86;
    quality = Math.max(0.58, quality - 0.05);
  }

  return dataUrl;
}


export default function OperationsOrdersClient({ initialOrders = [], initialPageInfo = null, bootstrapWarnings = [], permissions = {}, scopePolicy = null, orderType }) {
  const [orders, setOrders] = useState(Array.isArray(initialOrders) ? initialOrders : []);
  const [pageInfo, setPageInfo] = useState(initialPageInfo || { hasMore: false, nextCursor: null, limit: 36 });
  const [listLoading, setListLoading] = useState(false);
  const [tab, setTab] = useState("all");
  const type = orderType;
  const statusTabs = isMaintenance(type) ? STATUS_TABS.map(item => item.key === "pickup" ? { key: "approved", label: "Approved", icon: "check-circle" } : item) : STATUS_TABS;
  const tabPanelRef = useRef(null);
  const previousTabRef = useRef(tab);
  useLayoutEffect(() => {
    const previousTab = previousTabRef.current;
    previousTabRef.current = tab;
    const panel = tabPanelRef.current;
    if (!panel || previousTab === tab) return;
    const previousIndex = statusTabs.findIndex(item => item.key === previousTab);
    const nextIndex = statusTabs.findIndex(item => item.key === tab);
    if (previousIndex < 0 || nextIndex < 0) return;
    // The keyed list is the only surface that moves. No waiting for animation
    // before loading data, no second copy of a list, and no modal remount.
    panel.dataset.operationsTabMotion = nextIndex > previousIndex ? "forward" : "backward";
  }, [tab, statusTabs]);

  function changeTab(value) {
    if (!statusTabs.some(item => item.key === value) || value === tab) return;
    listAbortRef.current?.abort();
    ++listRequestRef.current;
    initialFilterKeyRef.current = "";
    setListLoading(true);
    setPageInfo(current => ({ ...current, hasMore: false, nextCursor: null }));
    setTab(value);
  }
  const [query, setQuery] = useState("");
  const sortMode = "latest";
  const [selected, setSelected] = useState(null);
  const [actionState, setActionState] = useState(null);
  const [actionError, setActionError] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleteError, setDeleteError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [editMode, setEditMode] = useState(null);
  const [creatorState, setCreatorState] = useState(null);
  const [maintenanceOptions, setMaintenanceOptions] = useState(null);
  const creatorProfileCache = useRef(new Map());
  // Scoped to this screen; invalidate after every list refresh or mutation.
  const detailsLoaderRef = useRef(null);
  if (!detailsLoaderRef.current) detailsLoaderRef.current = createOrderDetailsLoader({
    endpoint: `${DIRECT_API_BASE}/orders/requested/details-direct`,
    buildGroups,
  });
  const [openingGroup, setOpeningGroup] = useState(null);
  const [HeavyModals, setHeavyModals] = useState(null);
  const [orderDialog, setOrderDialog] = useState(null);
  const openRequestRef = useRef(0);
  const signatureGroup = selected || openingGroup;
  const { signatures, pending: signaturesPending } = useOrderApprovalSignatures({
    scope: "operations", orderLabel: signatureGroup?.orderIdLabel, orderIds: signatureGroup?.orderIds,
    enabled: Boolean(signatureGroup && signatureGroup.stage < 5 && permissions.export === true
      && orderCardAllows(scopePolicy, "export", signatureGroup)
      // Fulfillment decisions/status are not the Orders Review decision.
      // A completed review can still have a valid certificate after pickup,
      // technical work, or a later Operations rejection.
      && (selected ? selected.items.length > 0 && selected.items.every(item =>
          lower(item?.svApproval ?? item?.sv_approval) === "approved")
        : signatureGroup.hasApproved && !signatureGroup.hasRejected)),
    refreshKey: openRequestRef.current,
  });
  const visibleOrder = signaturesPending ? null : selected;
  useEffect(() => {
    if (!visibleOrder || !HeavyModals || !orderDialog) return undefined;
    return reportOrderVisibleAfterPaint("Operations");
  }, [visibleOrder, HeavyModals, orderDialog]);
  const listRequestRef = useRef(0);
  const listAbortRef = useRef(null);
  const initialFilterKeyRef = useRef(`all|${type}|`);
  const { actionLoading, startActionLoading, finishActionLoading } = useActionLoading();
  useEffect(() => () => {
    ++listRequestRef.current;
    listAbortRef.current?.abort();
    ++openRequestRef.current;
    detailsLoaderRef.current?.clear();
  }, []);

  // Warm the modal code after the list is interactive. Never request an
  // order's private details merely because its card was rendered or touched.
  useEffect(() => {
    if (listLoading || !orders.length) return undefined;
    return warmOrderModalOnIdle(loadOperationsOrdersHeavyModals);
  }, [listLoading, orders.length]);

  useClassicHeaderSearch(query, setQuery, "Search by reason or user...");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requestedTab = operationsTabForType(params.get("tab"), type);
    if (statusTabs.some((item) => item.key === requestedTab)) setTab(requestedTab);
    if (params.get("q")) setQuery(params.get("q"));
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (tab === "all") params.delete("tab"); else params.set("tab", tab);
    params.delete("type");
    params.delete("filterType");
    params.delete("orderTypeKey");
    if (!query.trim()) params.delete("q"); else params.set("q", query.trim());
    const search = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${search ? `?${search}` : ""}`);
  }, [tab, type, query]);

  useEffect(() => {
    const key = `${tab}|${type}|${query.trim()}`;
    if (key === initialFilterKeyRef.current) return undefined;
    initialFilterKeyRef.current = key;
    const timer = window.setTimeout(() => {
      fetchOrdersPage({ reset: true }).catch((error) => {
        setNotice(error?.message || "Failed to load Operations Orders.");
        window.setTimeout(() => setNotice(""), 4000);
      });
    }, query.trim() ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [tab, type, query]);

  useEffect(() => {
    const close = (event) => {
      if (!creatorState) return;
      if (event.target.closest?.(".creator-profile-popover") || event.target.closest?.(".co-creator-btn")) return;
      setCreatorState(null);
    };
    const key = (event) => { if (event.key === "Escape") setCreatorState(null); };
    const reposition = () => setCreatorState(null);
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [creatorState]);

  const workspaceOrders = useMemo(() => orders.filter(item => orderTypeKey(item?.orderType) === type), [orders, type]);
  const groups = useMemo(() => buildGroups(workspaceOrders), [workspaceOrders]);
  const tabGroups = useMemo(() => groupsForTab(groups, workspaceOrders, tab), [groups, workspaceOrders, tab]);

  const visibleGroups = useMemo(() => {
    const needle = lower(query);
    const serverFilteredQuery = Boolean(needle)
      && pageInfo?.serverFiltered === true
      && lower(pageInfo?.query) === needle;
    return tabGroups.filter((group) => {
      if (type !== "all" && (orderTypeKey(group.orderType) || "other") !== type) return false;
      return !needle || serverFilteredQuery || groupSearchText(group).includes(needle);
    });
  }, [tabGroups, type, query, pageInfo]);

  const sortedVisibleGroups = useMemo(() => sortOrderGroups(visibleGroups, sortMode), [visibleGroups, sortMode]);

  const downloadOrderOptions = useMemo(() => tabGroups.map((group) => {
    const scopedItems = itemsForOperationsTab(group?.items || [], tab);
    const scopedIds = scopedItems.flatMap((item) => Array.isArray(item?.orderIds) && item.orderIds.length ? item.orderIds : [item?.id]).map(text).filter(Boolean);
    return {
      key: text(group?.key),
      label: text(group?.orderIdLabel) || "Order",
      userName: text(group?.createdByName) || "—",
      orderIds: scopedIds.length ? [...new Set(scopedIds)] : (Array.isArray(group?.orderIds) ? group.orderIds.map(text).filter(Boolean) : []),
      orderType: text(group?.orderType),
    };
  }).filter((option) => option.key && option.orderIds.length), [tabGroups, tab]);

  async function fetchOrdersPage({ reset = true, fresh = false } = {}) {
    const requestId = ++listRequestRef.current;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    setListLoading(true);
    try {
      const params = new URLSearchParams({
        scope: "all-system",
        mode: "summary",
        paged: "1",
        tab,
        filterType: type,
        limit: String(pageInfo?.limit || 36),
      });
      if (query.trim()) params.set("q", query.trim());
      if (!reset && pageInfo?.nextCursor !== null && pageInfo?.nextCursor !== undefined) params.set("cursor", String(pageInfo.nextCursor));
      if (fresh) params.set("_fresh", "1");
      const response = await fetch(`${DIRECT_API_BASE}/orders/requested/paged-summary?${params.toString()}`, { credentials: "include", cache: "no-store", signal: controller.signal });
      if (response.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
        return;
      }
      const data = await readJson(response);
      if (!response.ok) throw new Error(data?.error || "Failed to load Operations Orders.");
      if (requestId !== listRequestRef.current) return;
      const items = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
      const nextPageInfo = !Array.isArray(data) && data?.pageInfo ? data.pageInfo : { hasMore: false, nextCursor: null, limit: pageInfo?.limit || 36 };
      setOrders((current) => {
        if (reset) return items;
        const map = new Map((Array.isArray(current) ? current : []).map((item) => [text(item?.id), item]));
        items.forEach((item) => map.set(text(item?.id), item));
        return [...map.values()];
      });
      setPageInfo(nextPageInfo);
      if (reset) {
        detailsLoaderRef.current.clear();
        ++openRequestRef.current;
        setOpeningGroup(null);
        setSelected(null);
        setEditMode(null);
      }
    } catch (error) {
      if (error?.name === "AbortError") return;
      throw error;
    } finally {
      if (listAbortRef.current === controller) listAbortRef.current = null;
      if (requestId === listRequestRef.current) setListLoading(false);
    }
  }

  async function refreshOrders() {
    return fetchOrdersPage({ reset: true, fresh: true });
  }

  async function openOrderDetails(group) {
    if (!group || permissions?.details === false || !orderCardAllows(scopePolicy, "details", group)) return;
    const attemptId = markOrderOpenStarted("Operations");
    const requestId = ++openRequestRef.current;
    // Open the permanent sheet immediately. Fetch the details and import the
    // content in parallel, then mount the resolved component (not a second
    // next/dynamic wrapper, which can suspend on its first render).
    setOpeningGroup(group);
    setSelected(null);
    try {
      let resolvedModals;
      const detail = await loadOrderAndModalWithMetrics({
        page: "Operations",
        attemptId,
        loadDetails: ({ attemptId: measuredAttempt }) => detailsLoaderRef.current.get(group, { attemptId: measuredAttempt, fresh: tab === "pickup" || isProductFulfillment(group.orderType) }),
        loadModal: async () => {
          const module = await loadOperationsOrdersHeavyModals();
          resolvedModals = module.default;
          return module;
        },
      });
      if (requestId !== openRequestRef.current) return;
      if (tab === "pickup" && !groupMatchesTab(detail, "pickup")) throw new Error("This order is no longer ready for pickup. Refresh the list.");
      if (typeof resolvedModals !== "function") throw new Error("Could not load order details.");
      // Set the actual, already-imported component before removing the loading
      // state. The sheet itself stays mounted; only its contents change.
      setHeavyModals(() => resolvedModals);
      setSelected(detail);
      setOpeningGroup(null);
    } catch (error) {
      if (requestId !== openRequestRef.current) return;
      cancelOrderOpenTimer("Operations");
      setOpeningGroup(null);
      if (error?.status === 401) { window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`; return; }
      setNotice(error?.message || "Failed to load order details.");
      window.setTimeout(() => setNotice(""), 4500);
    }
  }

  function closeOrderDetails() {
    cancelOrderOpenTimer("Operations");
    ++openRequestRef.current; // prevent a late response from reopening a closed dialog
    setOpeningGroup(null);
    setSelected(null);
    setEditMode(null);
    setDeleteConfirm(null);
  }

  function prefetchOrderDetails(group, hover = false) {
    if (permissions?.details === false || (group && !orderCardAllows(scopePolicy, "details", group))) return;
    if (!group) { detailsLoaderRef.current.cancelPrefetch(); return; }
    detailsLoaderRef.current.prefetch(group, { defer: hover });
  }

  // ADV_PERMISSIONS_OPS_V1: server-authenticated Edit with granular permissions.
  async function openAuthorizedOperationsEdit(group) {
    if (!group?.orderIds?.length || busy) return;
    setBusy(true);
    setActionError("");
    try {
      const data = await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, {
        action: "edit-init", orderIds: group.orderIds,
      });
      const items = Array.isArray(data?.items) ? data.items : [];
      const itemsById = Object.fromEntries(items.map((item) => [text(item?.id), item]).filter(([id]) => id));
      setEditMode({
        groupKey: group.key,
        postReceiptAmendment: data?.postReceiptAmendment === true,
        itemsById,
        products: Array.isArray(data?.products) ? data.products : [],
        statusOptions: Array.isArray(data?.statusOptions) ? data.statusOptions : ["In Progress", "Shipped", "Arrived"],
        changes: {},
        additions: [],
        deletions: {},
        creatorOriginalId: text(data?.orderCreator?.id),
        creatorOriginalName: text(data?.orderCreator?.name),
        creatorMemberId: text(data?.orderCreator?.id),
        teamMembers: Array.isArray(data?.teamMembers) ? data.teamMembers : [],
      });
      setActionState(null);
    } catch (error) {
      // Without a password modal errors must be visible on the page.
      setNotice(error?.message || "Could not open Operations order editing.");
      window.setTimeout(() => setNotice(""), 5000);
    } finally {
      setBusy(false);
    }
  }

  async function beginAction(action, group) {
    if (action === "reject") return;
    const permissionAction = action === "receive" ? "ship" : ({ "technical-visit": "ship", "send-to-stock": "send_to_stock", deliver: "receive",
      "maintenance-deliver": "receive", archive: "edit", unarchive: "edit", delete: "delete" })[action] || action;
    if (permissions?.[permissionAction] === false || !orderCardAllows(scopePolicy, permissionAction, group)) return;
    if ((["deliver", "maintenance-deliver", "receive"].includes(action))
      && (permissions?.upload_receipt === false || !orderCardAllows(scopePolicy, "upload_receipt", group))) return;
    setActionError("");
    setDeleteError("");
    // ADV_PERMISSIONS_OPS_V1: no password prompt. API enforces Edit and order scope.
    if (action === "edit") {
      await openAuthorizedOperationsEdit(group);
      return;
    }
    if (action === "delete") {
      setActionState(null);
      setDeleteConfirm({ group }); // keep destructive-action confirmation
      return;
    }
    if (action === "maintenance-log") {
      try {
        let options = maintenanceOptions;
        if (!options || !Array.isArray(options?.resolutionMethods) || !Array.isArray(options?.spareParts)) {
          const response = await fetch(`${DIRECT_API_BASE}/orders/maintenance/form-options`, { credentials: "include", cache: "no-store" });
          if (response.status === 401) {
            window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
            return;
          }
          const data = await readJson(response);
          if (!response.ok) throw new Error(data?.error || "Failed to load maintenance form options.");
          options = data || {};
          setMaintenanceOptions(options);
        }
        setActionState({ action, group });
      } catch (error) {
        setNotice(error?.message || "Failed to load maintenance form options.");
        window.setTimeout(() => setNotice(""), 4500);
      }
      return;
    }
    setActionState({ action, group });
  }

  async function completeAction(message, preferredTab = tab) {
    // The mutation is already committed before this helper runs. A temporary
    // list-refresh/network failure must never turn a successful save into a
    // visible action error (for example "fetch failed" after Receive Components).
    //
    // When the action moves to another tab, changing the tab triggers the
    // normal list-loading effect, so refreshing the old tab first is redundant.
    // When we stay on the same tab, refresh best-effort and keep the successful
    // mutation state even if that follow-up request fails.
    const nextTab = preferredTab || tab;
    setSelected(null);
    setActionState(null);
    setActionError("");
    if (nextTab !== tab) changeTab(nextTab);
    setNotice(message);
    window.setTimeout(() => setNotice(""), 3500);

    if (nextTab === tab) {
      try {
        await refreshOrders();
      } catch (refreshError) {
        console.warn("[operations-orders] Saved successfully; list refresh deferred:", refreshError?.message || refreshError);
      }
    }
  }

  function actionLoadingConfig(action, group) {
    const configs = {
      approve: { title: "Approving order", message: "Saving the Operations approval…" },
      receive: { title: "Receiving components", message: "Uploading the receipt and saving the quantities…" },
      "technical-visit": { title: "Saving technical visit", message: "Saving the technical visit details…" },
      "maintenance-log": { title: "Saving maintenance log", message: "Saving maintenance details…" },
      "maintenance-deliver": { title: "Marking maintenance delivered", message: "Uploading the signed maintenance report…" },
      deliver: { title: "Marking order delivered", message: "Uploading receipt photos and completing delivery…" },
      archive: { title: "Archiving order", message: "Moving the order to Archive…" },
      unarchive: { title: "Restoring order", message: "Restoring the order to the active workflow…" },
      delete: { title: "Deleting order", message: "Permanently deleting every component of this order…" },
      withdrawal: { title: "Creating withdrawal order", message: "Creating the withdrawal order…" },
      delivery: { title: "Creating delivery order", message: "Creating the delivery order…" },
      "send-to-stock": { title: "Sending products to Stock", message: "Adding delivered components to the requester's Stocktaking folder…" },
    };
    return configs[action] || null;
  }

  async function submitAction(payload) {
    if (!actionState) return;
    const { action, group } = actionState;
    if (action === "reject") return;
    if (action === "delete") {
      setActionState(null);
      setDeleteConfirm({ group });
      setDeleteError("");
      return;
    }
    const loadingConfig = action === "edit" ? null : actionLoadingConfig(action, group);
    let loadingStarted = false;
    let loadingSuccessMessage = "Completed successfully.";
    setBusy(true);
    setActionError("");
    if (loadingConfig) {
      startActionLoading(loadingConfig);
      loadingStarted = true;
    }
    try {
      if (action === "edit") {
        await openAuthorizedOperationsEdit(group);
        return;
      } else if (action === "approve") {
        await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, { action: "approval", ids: group.orderIds, decision: "Approved" });
        loadingSuccessMessage = "Order approved by operations.";
        await completeAction("Order approved by operations.", isMaintenance(type) ? "approved" : "all");
      } else if ((action === "receive" && group.actionScope === "withdrawal-return") ||
                 (action === "deliver" && group.actionScope === "withdrawal-return")) {
        const pickup = action === "receive";
        const files = Array.isArray(payload?.files) ? payload.files : [];
        if (!files.length || files.length > 5) throw new Error("Choose one to five photos of the correct handoff receipt.");
        const quantities = pickup ? Object.fromEntries(Object.entries(payload.quantities || {})
          .map(([id, qty]) => [id, Number(qty)]).filter(([,qty])=>Number.isFinite(qty) && qty > 0)) : {};
        if (pickup && !Object.keys(quantities).length) throw new Error("Enter the received quantity for at least one component.");
        const images = await Promise.all(files.map(file => fileToOptimizedDataUrl(file)));
        if (images.reduce((sum, image) => sum + image.length, 0) > 4_000_000)
          throw new Error("These photos are too large together. Use smaller images or fewer photos.");
        await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, {
          action: pickup ? "withdrawal-pickup" : "withdrawal-close",
          orderIds: group.orderIds, orderNumber: group.withdrawalNumber, withdrawalRevision: group.withdrawalRevision,
          quantities, orderReceiptDataUrls: images,
          orderReceiptFilenames: files.map(file => file.name),
        });
        loadingSuccessMessage = pickup ? "Pickup confirmed. Stocktaking debited; sent to Warehouse." : "Withdrawal marked delivered to Warehouse.";
        await completeAction(loadingSuccessMessage, pickup ? "received" : "delivered");
      } else if (action === "receive") {
        const quantities = {}, previousReceived = {};
        const preparedReceipt = group.actionScope === "prepared-receipt";
        const receiveAnotherBatch = preparedReceipt || group.actionScope === "remaining-batch";
        let hasReceiveQuantity = false;
        group.items.forEach((item) => {
          const id = text(item?.id);
          const receiveNow = Math.min(Math.abs(operationsPickupQuantity(item,remainingQuantity(item))), Math.max(0, finite(payload?.quantities?.[id])));
          previousReceived[id] = receivedQuantity(item);
          if (receiveNow > 1e-9) hasReceiveQuantity = true;
          if (receiveAnotherBatch) {
            quantities[id] = roundQty(receiveNow);
          } else {
            const base = baseQuantity(item);
            const sign = base < 0 ? -1 : 1;
            const absolute = Math.min(Math.abs(base), Math.abs(receivedQuantity(item)) + receiveNow);
            quantities[id] = roundQty(sign * absolute);
          }
        });
        if (!hasReceiveQuantity) throw new Error("Enter the quantity received for at least one component.");
        const files = Array.isArray(payload?.files) ? payload.files : [];
        if (!files.length || files.length > 5) throw new Error("Choose one to five receipt photos.");
        const images = await Promise.all(files.map(file => fileToOptimizedDataUrl(file)));
        if (images.reduce((sum, image) => sum + image.length, 0) > 4_000_000)
          throw new Error("These photos are too large together. Use smaller images or fewer photos.");
        await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, {
          action: "confirm-receipt", requestId: payload?.requestId,
          receiptMode: preparedReceipt ? "prepared" : receiveAnotherBatch ? "remaining" : "initial",
          orderIds: group.orderIds,
          quantities: receiveAnotherBatch ? Object.fromEntries(Object.entries(quantities).filter(([,qty]) => qty > 0)) : quantities,
          previousReceived: preparedReceipt ? {} : previousReceived,
          componentIssues: payload?.componentIssues || {},
          orderReceiptDataUrls: images, orderReceiptFilenames: files.map(file => file.name),
          legacyLinkConfirmed: payload?.legacyLinkConfirmed === true,
          ...(preparedReceipt ? {handoffRevision:group.items[0]?.handoffRevision} : {}),
        });
        loadingSuccessMessage = "Components were received by operations.";
        await completeAction("Components were received by operations.", "received");
      } else if (action === "technical-visit") {
        if (payload?.validationError) throw new Error(payload.validationError);
        const perItemIssues = Array.isArray(payload?.perItemIssues) ? payload.perItemIssues : [];
        if (!perItemIssues.length || perItemIssues.some((entry) => !text(entry?.issueDescription))) throw new Error("Issue description is required for every component.");
        await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, {
          action: "mark-shipped",
          orderIds: group.orderIds,
          receiptNumber: null,
          quantities: {},
          issueDescription: text(payload?.issueDescription) || null,
          perItemIssues,
        });
        loadingSuccessMessage = "Technical visit requested.";
        await completeAction("Technical visit requested.", "received");
      } else if (action === "maintenance-log") {
        const logs = Array.isArray(payload) ? payload : [];
        const logsWithDetails = logs.filter((entry) => text(entry?.serialNumber) || text(entry?.resolutionMethod) || text(entry?.actualIssueDescription) || text(entry?.repairAction) || (Array.isArray(entry?.spareParts) && entry.spareParts.length));
        if (!logsWithDetails.length) throw new Error("Please fill maintenance details for at least one component. Spare parts are optional.");
        await postJson(`${DIRECT_API_BASE}/orders/maintenance/mutations-direct`, {
          action: "log-maintenance",
          orderIds: group.orderIds,
          perItemLogs: logsWithDetails,
          moveToArrived: false,
          moveToShipping: true,
        });
        await refreshOrders();
        setActionState(null);
        setSelected(null);
        setTab("approved");
        loadingSuccessMessage = "Maintenance log saved.";
        setNotice("Maintenance log saved.");
        window.setTimeout(() => setNotice(""), 4000);
      } else if (action === "maintenance-deliver") {
        const files = Array.isArray(payload?.files) ? payload.files : [];
        if (!files.length) throw new Error("Please upload at least one signed report image.");
        const receiptNumbers = (Array.isArray(payload?.receiptNumbers) ? payload.receiptNumbers : [payload?.receiptNumbers]).flatMap((value) => text(value).split(/[\n,]+/)).map((value) => value.trim()).filter(Boolean);
        const requiresReceiptNumbers = group.items.flatMap(normalizeSpareEntries).length > 0;
        if (requiresReceiptNumbers && !receiptNumbers.length) throw new Error("Store receipt number is required.");
        if (receiptNumbers.some((value) => !/^\d+$/.test(value))) throw new Error("Please enter valid store receipt numbers.");
        const dataUrls = await Promise.all(files.map((file) => fileToOptimizedDataUrl(file)));
        await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, {
          action: "mark-arrived",
          orderIds: group.orderIds,
          orderReceiptDataUrls: dataUrls,
          orderReceiptFilenames: files.map((file, index) => text(file?.name) || `maintenance-report-${index + 1}.jpg`),
          receiptNumbers,
        });
        loadingSuccessMessage = "Maintenance order marked as delivered.";
        await completeAction("Maintenance order marked as delivered.", "delivered");
      } else if (action === "deliver") {
        const files = Array.isArray(payload?.files) ? payload.files : [];
        if (!files.length) throw new Error("Receipt photos are required.");
        const dataUrls = await Promise.all(files.map((file) => fileToOptimizedDataUrl(file)));
        const result = await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, {
          action: "mark-arrived",
          orderIds: group.orderIds,
          orderReceiptDataUrls: dataUrls,
          orderReceiptFilenames: files.map((file, index) => text(file?.name) || `receipt-photo-${index + 1}.jpg`),
        });
        const synced = Number(result?.stocktakingSyncedCount || 0);
        const alreadySynced = Number(result?.stocktakingSkippedCount || 0);
        loadingSuccessMessage = `Order marked as delivered. ${synced} component${synced === 1 ? "" : "s"} added to Stocktaking automatically${alreadySynced ? ` · ${alreadySynced} already synced` : ""}.`;
        await completeAction(loadingSuccessMessage, "delivered");
      } else if (action === "archive") {
        await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, { action: "archive", orderIds: group.orderIds });
        loadingSuccessMessage = "Order moved to Archive.";
        await completeAction("Order moved to Archive.", "archive");
      } else if (action === "unarchive") {
        await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, { action: "unarchive", orderIds: group.orderIds });
        loadingSuccessMessage = "Order restored from Archive.";
        await completeAction("Order restored from Archive.", isMaintenance(type) ? "approved" : "all");
      } else if (action === "send-to-stock") {
        const result = await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, {
          action: "send-to-stock", orderIds: group.orderIds,
          restoreZeroedRows: payload?.restoreZeroedRows === true,
        });
        const added = Number(result?.stocktakingSyncedCount || 0);
        const restored = Number(result?.stocktakingRestoredCount || 0);
        const already = Number(result?.stocktakingSkippedCount || 0);
        loadingSuccessMessage = added || restored
          ? `${added} new component${added === 1 ? "" : "s"} added${restored ? ` · ${restored} zeroed component${restored === 1 ? "" : "s"} restored` : ""}${already ? ` · ${already} already synced` : ""}.`
          : "All components are already in Stock with non-zero quantities. Nothing was duplicated.";
        await completeAction(loadingSuccessMessage, "delivered");
      } else if (action === "withdrawal") {
        await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, { action: "create-withdrawal", orderIds: group.orderIds });
        loadingSuccessMessage = "Withdrawal order created.";
        await completeAction("Withdrawal order created.", "all");
      } else if (action === "delivery") {
        await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, { action: "create-delivery", orderIds: group.orderIds });
        loadingSuccessMessage = "Delivery order created.";
        await completeAction("Delivery order created.", "all");
      }
      if (loadingStarted) await finishActionLoading("done", loadingSuccessMessage);
    } catch (error) {
      const message = error?.message || "The action could not be completed.";
      if (loadingStarted) await finishActionLoading("failed", message);
      setActionError(message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteOrder() {
    if (!deleteConfirm?.group || busy) return;
    const { group } = deleteConfirm;
    if (permissions?.delete === false || !orderCardAllows(scopePolicy, "delete", group)) {
      setDeleteError("Delete access is not allowed for this order.");
      return;
    }
    setBusy(true);
    setDeleteError("");
    startActionLoading(actionLoadingConfig("delete", group));
    try {
      await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, {
        action: "delete", orderIds: group.orderIds,
      });
      // Deletion committed: do not retry if the list refresh fails.
      setDeleteConfirm(null);
      detailsLoaderRef.current?.clear?.();
      await completeAction("Order deleted successfully.", tab);
      await finishActionLoading("done", "Order permanently deleted.");
    } catch (error) {
      const message = error?.message || "Could not delete the order.";
      setDeleteError(message);
      await finishActionLoading("failed", message);
    } finally {
      setBusy(false);
    }
  }

  function patchOperationsEditItem(patch) {
    const id = text(patch?.id);
    if (!id) return;
    const editKey = text(patch?.editKey) || id;
    setEditMode((current) => current ? {
      ...current,
      changes: {
        ...(current.changes || {}),
        [editKey]: { ...(current.changes?.[editKey] || {}), ...patch, id, editKey },
      },
    } : current);
  }

  function upsertOperationsEditAddition(patch) {
    if (!patch?.isNew) return;
    setEditMode((current) => {
      if (!current) return current;
      const existing = Array.isArray(current.additions) ? current.additions : [];
      const requestedKey = text(patch?.draftKey);
      const draftKey = requestedKey || (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `new-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      const cleanPatch = { ...patch, draftKey };
      delete cleanPatch.id;
      delete cleanPatch.editKey;
      const index = existing.findIndex((entry) => text(entry?.draftKey) === draftKey);
      const additions = index >= 0
        ? existing.map((entry, entryIndex) => entryIndex === index ? { ...entry, ...cleanPatch } : entry)
        : [...existing, cleanPatch];
      return { ...current, additions };
    });
  }

  function deleteOperationsEditItem(deletion) {
    if (deletion?.isNew && text(deletion?.draftKey)) {
      setEditMode(current => current ? {...current,additions:(current.additions || []).filter(entry=>text(entry?.draftKey)!==text(deletion.draftKey))} : current);
      return;
    }
    const id = text(deletion?.id);
    if (!id) return;
    const editKey = text(deletion?.editKey) || id;
    setEditMode((current) => {
      if (!current) return current;
      const sourceSpecific = deletion?.sourceSpecific === true;
      const changes = { ...(current.changes || {}) };

      Object.keys(changes).forEach((key) => {
        const entry = changes[key];
        if (sourceSpecific ? key === editKey : text(entry?.id) === id) delete changes[key];
      });

      return {
        ...current,
        changes,
        deletions: {
          ...(current.deletions || {}),
          [editKey]: { ...deletion, id, editKey, sourceSpecific },
        },
      };
    });
  }

  function selectOperationsEditCreator(memberId) {
    setEditMode((current) => current ? { ...current, creatorMemberId: text(memberId) } : current);
  }

  async function saveOperationsEdit(changes) {
    if (!editMode || !selected) return;
    const itemUpdates = Object.values(changes || {}).filter((entry) => entry && text(entry?.id)).map(entry => editMode.postReceiptAmendment
      ? { id: entry.id, requestedQty: entry.requestedQty,
          expectedRequestedQty: editMode.itemsById?.[entry.id]?.quantity ?? editMode.itemsById?.[entry.id]?.requestedQty }
      : entry);
    const itemAdds = (Array.isArray(editMode?.additions) ? editMode.additions : [])
      .map((entry) => {
        if (!entry || !text(entry?.productId)) return null;
        const clean = { ...entry };
        delete clean.isNew;
        delete clean.draftKey;
        delete clean.id;
        delete clean.editKey;
        return clean;
      })
      .filter(Boolean);
    let itemDeletes = Object.values(editMode?.deletions || {}).filter((entry) => entry && text(entry?.id));
    if (editMode.postReceiptAmendment && itemDeletes.length) {
      // The signed post-pickup amendment RPC already validates expected quantity
      // and the prepared/received floor atomically. Never send a hard DELETE.
      try {
        for (const deletion of itemDeletes) {
          itemUpdates.push(cancellationAmendmentLine(deletion, editMode.itemsById?.[deletion.id]));
        }
        itemDeletes=[];
      } catch (error) {
        setActionError(error.message);
        return;
      }
    }
    const selectedCreatorId = text(editMode.creatorMemberId);
    const creatorChanged = Boolean(selectedCreatorId && selectedCreatorId !== text(editMode.creatorOriginalId));
    if (!itemUpdates.length && !itemAdds.length && !itemDeletes.length && !creatorChanged) return;
    if (creatorChanged && (itemUpdates.length || itemAdds.length || itemDeletes.length)) {
      setActionError("Save the Order Creator change separately from component edits. Select the original creator to save your component edits first.");
      return;
    }
    setBusy(true);
    setActionError("");
    startActionLoading({ title: "Saving order changes", message: creatorChanged ? "Saving the new Order Creator…" : "Updating the selected Operations Orders components…" });
    try {
      const result = await postJson(`${DIRECT_API_BASE}/orders/operations/mutations-direct`, {
        action: "edit-save",
        orderIds: selected.orderIds,
        itemUpdates,
        itemAdds,
        itemDeletes,
        ...(creatorChanged ? {
          newCreatorId: selectedCreatorId,
          expectedCreatorId: text(editMode.creatorOriginalId),
          expectedCreatorName: text(editMode.creatorOriginalName),
        } : {}),
      });
      if (creatorChanged && text(result?.transferredCreator?.id) !== selectedCreatorId) {
        throw new Error("The transfer was not confirmed. Reopen the order to check its owner before retrying.");
      }
      await finishActionLoading("done", result?.amendmentQueued ? "Amendment sent to Orders Review." : creatorChanged ? "Order reassigned successfully." : "Operations order changes were saved.");
      // Save is committed at this point. Treat list refresh as best-effort so
      // a temporary network error cannot make the operator repeat the edit.
      setEditMode(null);
      setSelected(null);
      try {
        await refreshOrders();
      } catch (refreshError) {
        console.warn("[operations-orders] Edit saved; list refresh deferred:", refreshError?.message || refreshError);
      }
      setNotice(result?.amendmentQueued ? "Amendment sent to Orders Review under the same order number." : creatorChanged ? "Order Creator updated. The order now belongs to the selected user." : "Operations order changes saved.");
      window.setTimeout(() => setNotice(""), 3500);
    } catch (error) {
      const message = error?.message || "Failed to save Operations order changes.";
      await finishActionLoading("failed", message);
      setActionError(message);
    } finally {
      setBusy(false);
    }
  }

  function cancelOperationsEdit() {
    setEditMode(null);
    setActionError("");
  }

  async function exportOrder(options, group, selectedTab) {
    const kind = options?.kind === "excel" ? "excel" : "pdf";
    const requestedCombinedOrders = (Array.isArray(options?.combinedOrders) ? options.combinedOrders : [])
      .map((order) => ({
        key: text(order?.key),
        label: text(order?.label) || "Order",
        userName: text(order?.userName) || "—",
        orderIds: [...new Set((Array.isArray(order?.orderIds) ? order.orderIds : []).map(text).filter(Boolean))],
      }))
      .filter((order) => order.orderIds.length);
    const combinedOrders = requestedCombinedOrders.length > 1 ? requestedCombinedOrders : null;
    const exportOrderIds = combinedOrders
      ? [...new Set(combinedOrders.flatMap((order) => order.orderIds))]
      : group.orderIds;
    setBusy(true);
    setActionError("");
    try {
      const endpoint = `${DIRECT_API_BASE}/orders/export-direct`;
      const exportKind = kind === "excel" ? "excel" : (isMaintenance(group.orderType) ? "maintenance-pdf" : "pdf");
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          scope: "operations",
          kind: exportKind,
          orderIds: exportOrderIds,
          combinedOrders,
          tab: selectedTab,
          columns: options?.columns || [],
          showGrandTotal: options?.showGrandTotal === true,
          includeApprovalSignatures: options?.includeApprovalSignatures !== false,
          includeFooterSignatures: options?.includeFooterSignatures !== false,
          signatureLabels: options?.signatureLabels || null,
          instruction: options?.instruction || null,
          sortMode: options?.sortMode || "no-tag",
          repeatedComponentMode: combinedOrders ? "merge" : (options?.repeatedComponentMode || "merge"),
        }),
      });
      if (response.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
        return;
      }
      if (!response.ok) {
        const data = await readJson(response);
        throw new Error(data?.error || `Failed to export ${kind.toUpperCase()}.`);
      }
      const blob = await response.blob();
      const downloadBase = combinedOrders
        ? `combined-${combinedOrders.map((order) => order.label).join("-")}`
        : group.orderIdLabel;
      downloadBlob(blob, `${downloadBase.replace(/[^a-z0-9_-]+/gi, "-") || "operations-order"}.${kind === "excel" ? "xlsx" : "pdf"}`);
      setNotice(`${kind.toUpperCase()} downloaded.`);
      window.setTimeout(() => setNotice(""), 3000);
    } catch (error) {
      setNotice(error?.message || "Export failed.");
      window.setTimeout(() => setNotice(""), 4500);
      throw error;
    } finally {
      setBusy(false);
    }
  }

  async function openCreatorProfile(anchor, group) {
    const placement = creatorPopoverPlacement(anchor);
    const base = { placement, name: group.createdByName || "Creator", loading: true, profile: null, error: false };
    setCreatorState(base);
    const key = text(group.createdById || group.createdByName);
    if (!key) { setCreatorState({ ...base, loading: false, error: true }); return; }
    if (creatorProfileCache.current.has(key)) {
      setCreatorState({ ...base, loading: false, profile: creatorProfileCache.current.get(key), error: false });
      return;
    }
    try {
      const data = await loadTeamMemberPublicProfile(key);
      creatorProfileCache.current.set(key, data);
      setCreatorState({ ...base, loading: false, profile: data, error: false });
    } catch {
      setCreatorState({ ...base, loading: false, error: true });
    }
  }

  return (
    <section className="next-classic-orders-parity next-classic-operations-parity orders-workspace">
      <ActionLoadingModal state={actionLoading} />
      {bootstrapWarnings.length ? <div className="dashboard-notice"><strong>Partial data</strong><span>One resource was not available during the initial load.</span></div> : null}
      {notice ? <div className="orders-parity-success" role="status"><ClassicOrderIcon name="check-circle" />{notice}</div> : null}

      <OperationsTabMotion active={tab} tabs={statusTabs}>
        <ConnectedOrderStatusTabs tabs={statusTabs} active={tab} onChange={changeTab} label="Operations Orders status" />
      </OperationsTabMotion>

      <section className="operations-orders-list-surface" id="operations-orders-list">
        
        <div key={tab} ref={tabPanelRef} className="co-cards" id="requested-list">
          {visibleGroups.length ? sortedVisibleGroups.map((group) => <OperationsOrderCard group={group} canOpen={permissions?.details !== false && orderCardAllows(scopePolicy, "details", group)} tab={tab} onOpen={openOrderDetails} onPrefetch={prefetchOrderDetails} onCreator={openCreatorProfile} key={group.key} />) : listLoading ? <OrdersListLoading orderType={orderType} /> : <OrdersEmptyState filtered={tab !== "all" || !!query.trim()} context={"orders"} onReset={() => { changeTab("all"); setQuery(""); }} />}
        </div>
        {pageInfo?.hasMore ? <div style={{ display: "flex", justifyContent: "center", padding: "16px 0 4px" }}><button type="button" className="ro-action-btn ro-action-btn--light" disabled={listLoading} onClick={() => fetchOrdersPage({ reset: false }).catch((error) => { setNotice(error?.message || "Failed to load more orders."); window.setTimeout(() => setNotice(""), 4000); })}>{listLoading ? "Loading…" : "Load more orders"}</button></div> : null}
      </section>

      {(selected || openingGroup) ? (
        <OperationsOrderSheet
          group={selected || openingGroup}
          loading={!visibleOrder || !HeavyModals || !orderDialog}
          editing={Boolean(selected && editMode?.groupKey === selected.key)}
          dialogRef={setOrderDialog}
          onClose={closeOrderDetails}
        />
      ) : null}
      {HeavyModals && (visibleOrder || actionState || deleteConfirm) ? (
        <HeavyModals
          selected={orderDialog ? visibleOrder : null}
          approvalSignatures={signatures}
          orderDialog={orderDialog}
          tab={tab}
          busy={busy}
          onCloseOrder={closeOrderDetails}
          onAction={beginAction}
          onExport={exportOrder}
          permissions={selected ? Object.fromEntries(Object.entries(permissions || {}).map(([action, permitted]) =>
            [action, permitted && orderCardAllows(scopePolicy, action, selected)])) : permissions}
          orderOptions={downloadOrderOptions}
          editMode={editMode}
          onPatchEditItem={patchOperationsEditItem}
          onUpsertEditAddition={upsertOperationsEditAddition}
          onDeleteEditItem={deleteOperationsEditItem}
          onSelectEditCreator={selectOperationsEditCreator}
          onSaveEdit={saveOperationsEdit}
          onCancelEdit={cancelOperationsEdit}
          actionState={actionState}
          actionError={actionError}
          maintenanceOptions={maintenanceOptions}
          onCancelAction={() => setActionState(null)}
          onSubmitAction={submitAction}
          deleteConfirm={deleteConfirm}
          deleteError={deleteError}
          onCancelDelete={() => { if (!busy) { setDeleteConfirm(null); setDeleteError(""); } }}
          onConfirmDelete={confirmDeleteOrder}
        />
      ) : null}
      <UnifiedOrderCreatorPopover state={creatorState} onClose={() => setCreatorState(null)} />
      <OrdersPerformancePanel />
    </section>
  );
}

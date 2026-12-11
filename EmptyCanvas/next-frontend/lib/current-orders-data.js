import "server-only";
import { deleteAuthorizedOrder } from "./order-authorized-delete";
import { archiveWithHistory } from "./order-archive-history";
import { performAtomicOrderAction, useAtomicOrderActions } from "./order-atomic-actions";
import { performance } from "node:perf_hooks";

import { deleteByIds, isSupabaseConfigured, rpc, select, updateById, updateByIds } from "./supabase-rest";
import { invalidateLegacyOperationsCaches, serializeOperationsCompactSummaryRow } from "./operations-orders-data";
import { loadRawOrderRowsByIds, serializeOperationsOrderDetail } from "./order-details-data";
import { enrichMaintenanceDetailProducts } from "./maintenance-detail-enrichment";
import { loadFastRawOrderRows } from "./order-details-fast-path";
import { consumeOrderSummaryWindows, loadOrderRowsByNumbers, scanOrderNumberCandidates } from "./order-pagination";
import { applyOrderSearchPlan, canUseOrderSearchText, createOrderSearchPlan, noteOrderSearchTextError } from "./order-search-hotpath";
import { canUseOrderCandidateRpc, loadOrderCandidateNumbersRpc, noteOrderCandidateRpcError } from "./order-candidate-rpc";
import { measurePerformance, recordPerformanceSample } from "./performance-profiler";
import { orderActionAllowed } from "./current-shopping-action-permissions.mjs";
import { resolveOrderScope } from "./order-data-scope";
import { canViewMyOrderRow } from "./my-orders-owner-visibility.mjs";
import { isCompleteOrderSelection } from "./order-action-selection.mjs";
import { classifyCurrentOrder, normalizeCurrentOrderTab } from "./current-order-stage.mjs";
import { attachHandoffStates } from "./order-handoff-server";

const PAGE_LIMIT = 36;
const PAGE_MAX = 80;
const SUMMARY_BASE_SELECT = [
  "id",
  "reason",
  "order_number",
  "order_type",
  "notion_created_time",
  "unit_price",
  "quantity_requested",
  "quantity_progress",
  "quantity_edited_by_supervisor",
  "quantity_received_by_operations",
  "quantity_remaining",
  "status",
  // These maintenance-log columns are intentionally kept in the compact DB
  // projection because they affect the effective workflow status.
  "serial_number",
  "actual_issue_description",
  "repair_action",
  "resolution_method",
  "spare_parts_replaced",
  "operations_approval",
  "rejected_reason",
  "team_member_id",
  "team_member_name",
  "sv_approval",
];
const SUMMARY_SEARCH_SELECT = [...SUMMARY_BASE_SELECT, "product_name"].join(",");
const SUMMARY_SELECT = SUMMARY_BASE_SELECT.join(",");

function text(value) {
  if (value === null || typeof value === "undefined") return "";
  if (Array.isArray(value)) return value.map(text).find(Boolean) || "";
  if (typeof value === "object") return text(value.name || value.value || value.label || value.title || value.email || value.url);
  return String(value).replace(/\u00a0/g, " ").trim();
}

function norm(value) {
  return text(value).toLowerCase();
}

function num(value) {
  if (value === null || typeof value === "undefined") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const raw = text(value);
  if (!raw || /^null$/i.test(raw)) return null;
  const parsed = Number(raw.replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function tableName() {
  return text(process.env.SUPABASE_ORDERS_TABLE) || "orders";
}

function pageLimit(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return PAGE_LIMIT;
  return Math.max(10, Math.min(PAGE_MAX, Math.floor(parsed)));
}

function pageCursor(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function safeFilterText(value) {
  return String(value ?? "").trim().replace(/[,*%()]/g, " ").replace(/\s+/g, " ");
}

function orderTypeKey(value) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function orderTypeLabel(value) {
  const key = orderTypeKey(value);
  if (key === "requestproducts") return "Request Products";
  if (key === "withdrawproducts") return "Withdraw Products";
  if (key === "requestmaintenance") return "Request Maintenance";
  return "";
}

function accountUsername(account = {}) {
  return text(account?.username || account?.name);
}

function accountMemberId(account = {}) {
  return text(account?.teamMemberId || account?.userSupabaseId);
}

function statusIndex(value) {
  const status = norm(value).replace(/[_-]+/g, " ");
  if (/(archive|archived)/.test(status)) return 5;
  if (/(arrived|delivered|received)/.test(status)) return 4;
  if (/(shipped|shipping|on the way|delivering|prepared)/.test(status)) return 3;
  if (/(in progress|inprogress|progress)/.test(status)) return 2;
  return 1;
}

function fallbackStage(item) {
  if (!item?.withdrawalReturn || item.handoffState === "withdrawal_closed") return item?.handoffState || "unavailable";
  if (Number(item.withdrawalTransitQty) > 0) return "withdrawal_receiving";
  if (Number(item.warehouseReadyQty) > 0) return "withdrawal_pickup";
  return "withdrawal_received";
}

function groupSearchText(items = []) {
  return items.flatMap((item) => [
    item?.orderId,
    item?.orderIdNumber,
    item?.reason,
    item?.createdByName,
    item?.createdById,
    item?.orderType,
    item?.productName,
    item?._summarySearchText,
  ]).map((value) => norm(value)).join(" ");
}

const SEARCH_COLUMNS = ["reason", "team_member_name", "product_name", "order_type"];

function searchLogic(query = "") {
  return createOrderSearchPlan(query, SEARCH_COLUMNS);
}

function memberCandidateNames(account = {}) {
  // The candidate query is an optimization, NOT an authorization boundary.
  // Never use the first word (e.g. "Moon") to select other schools' orders.
  const name = safeFilterText(accountUsername(account));
  return name ? [name] : [];
}

function memberClauses(account = {}, resolved = null) {
  if (resolved?.scope === "all") return [];
  if (resolved?.scope === "own" || resolved?.scope === "team") {
    if (resolved.visibleIds.length > 60) return []; // Filter after read for large teams.
    return resolved.visibleIds.map(id => `team_member_id.eq.${id.replace(/[^0-9A-Za-z_-]/g, "")}`).filter(v => !v.endsWith("eq."));
  }
  const clauses = [];
  const memberId = String(accountMemberId(account) || "")
    .trim()
    .replace(/[^0-9A-Za-z_-]/g, "");
  if (memberId) clauses.push(`team_member_id.eq.${memberId}`);

  // Keep the legacy name branches for old rows that predate team_member_id.
  // Modern rows hit the exact indexed ID branch first, while compatibility is
  // preserved for historical data.
  const candidates = memberCandidateNames(account);
  if (!candidates.length) return clauses;
  return [
    ...clauses,
    ...candidates.map((value) => `team_member_name.ilike.${value}`),
    "team_member_name.is.null",
    "team_member_name.eq.",
  ];
}

function logicalParams({ account = {}, resolved = null, query = "", type = "all", searchMode = "fast" } = {}) {
  const params = {};
  const logicGroups = [];
  const member = memberClauses(account, resolved);
  if (member.length) logicGroups.push(member);

  applyOrderSearchPlan({ params, logicGroups, plan: searchLogic(query), mode: searchMode });

  const typeLabel = orderTypeLabel(type);
  if (typeLabel) params.order_type = `ilike.*${typeLabel.replace(/[*%]/g, "")}*`;

  if (logicGroups.length === 1) params.or = `(${logicGroups[0].join(",")})`;
  else if (logicGroups.length > 1) params.and = `(${logicGroups.map((clauses) => `or(${clauses.join(",")})`).join(",")})`;
  return params;
}

async function candidateNumbers({ cursor = null, scanGroups = 90, filters = {}, searchMode = "", rpcOptions = null, signal = null } = {}) {
  const suffix = searchMode ? `.search-${searchMode}` : "";
  if (rpcOptions && canUseOrderCandidateRpc()) {
    try {
      return await loadOrderCandidateNumbersRpc({
        ...rpcOptions,
        cursor,
        wanted: scanGroups,
        profileName: `orders.current${suffix}.candidates-rpc`,
        signal,
      });
    } catch (error) {
      if (signal?.aborted || error?.code === "REQUEST_ABORTED" || error?.name === "AbortError") throw error;
      noteOrderCandidateRpcError(error);
    }
  }
  return await scanOrderNumberCandidates({
    table: tableName(),
    cursor,
    wanted: scanGroups,
    minWanted: 20,
    maxWanted: 240,
    rowChunk: 1000,
    maxScannedRows: 12000,
    filters,
    queryProfileName: `orders.current${suffix}.candidates`,
    scanProfileName: `orders.current${suffix}.candidate-scan`,
    signal,
  });
}

async function rowsByNumbers(numbers = [], signal = null, includeLocalSearchFields = false) {
  return await loadOrderRowsByNumbers({
    table: tableName(),
    numbers,
    selectExpr: includeLocalSearchFields ? SUMMARY_SEARCH_SELECT : SUMMARY_SELECT,
    queryProfileName: "orders.current.summary",
    fallbackProfileName: "orders.current.summary-fallback",
    loadProfileName: "orders.current.summary-load",
    signal,
  });
}

function groupRows(rows = [], account = {}, includeLocalSearchFields = false, resolved = null) {
  const startedAt = performance.now();
  const groups = new Map();
  const blocked = new Set();
  for (const row of rows) {
    const number = Number(row?.order_number);
    if (!canViewMyOrderRow(row, account, resolved)) {
      // Never expose an order with a mixture of visible and foreign rows.
      if (Number.isFinite(number)) blocked.add(number);
      continue;
    }
    const item = serializeOperationsCompactSummaryRow(row, {
      includeSearchText: includeLocalSearchFields,
      includeCreatedById: true,
    });
    const orderNumber = Number(item?.orderIdNumber);
    if (!Number.isFinite(orderNumber)) continue;
    if (!groups.has(orderNumber)) groups.set(orderNumber, []);
    groups.get(orderNumber).push(item);
  }
  for (const number of blocked) groups.delete(number);
  recordPerformanceSample({
    category: "orders-summary",
    name: "orders.current.summary-transform",
    durationMs: performance.now() - startedAt,
    meta: { rows: rows.length, groups: groups.size, localSearch: includeLocalSearchFields },
  });
  return groups;
}

export async function loadCurrentOrdersPage({
  account = {},
  tab = "all",
  type = "all",
  query = "",
  cursor = null,
  limit = PAGE_LIMIT,
  signal = null,
} = {}) {
  if (!isSupabaseConfigured()) return null;
  const username = accountUsername(account);
  if (!username && !accountMemberId(account)) return null;
  const resolved = await resolveOrderScope(account, "orders.my.view");

  const safeLimit = pageLimit(limit);
  const outputGroups = [];
  let nextCursor = pageCursor(cursor);
  let hasMore = true;
  let loops = 0;
  let stageRpcMissing = false;
  const cleanTab = tab === "all" ? "all" : normalizeCurrentOrderTab(tab);

  while (outputGroups.length < safeLimit && hasMore && loops < 20) {
    loops += 1;
    const searchPlan = searchLogic(query);
    const hasTextSearch = Boolean(searchPlan?.clean && !Number.isFinite(searchPlan?.orderNumber));
    const fastSearch = hasTextSearch && canUseOrderSearchText();
    const filters = logicalParams({ account, resolved, query, type, searchMode: fastSearch ? "fast" : "legacy" });
    let candidates;
    let localSearchFallback = false;
    try {
      candidates = await candidateNumbers({
        cursor: nextCursor,
        scanGroups: Math.max(safeLimit * 2, 72),
        filters,
        searchMode: hasTextSearch ? (fastSearch ? "fast" : "legacy") : "",
        rpcOptions: !searchPlan && !resolved ? {
          context: "current",
          memberId: account?.teamMemberId || account?.userSupabaseId || "",
          memberNames: memberCandidateNames(account),
          orderType: orderTypeLabel(type),
        } : null,
        signal,
      });
    } catch (error) {
      if (signal?.aborted || error?.code === "REQUEST_ABORTED" || error?.name === "AbortError") throw error;
      if (fastSearch && noteOrderSearchTextError(error)) {
        try {
          candidates = await candidateNumbers({
            cursor: nextCursor,
            scanGroups: Math.max(safeLimit * 2, 72),
            filters: logicalParams({ account, resolved, query, type, searchMode: "legacy" }),
            searchMode: "legacy",
            signal,
          });
        } catch (fallbackError) {
          if (signal?.aborted || fallbackError?.code === "REQUEST_ABORTED" || fallbackError?.name === "AbortError") throw fallbackError;
          candidates = null;
        }
      }
      if (!candidates) {
        // Custom/older schemas may reject a projected filter column. Preserve the
        // direct paged read and apply creator/search/type rules after the query.
        localSearchFallback = hasTextSearch;
        candidates = await candidateNumbers({
          cursor: nextCursor,
          scanGroups: Math.max(safeLimit * 2, 72),
          filters: {},
          searchMode: hasTextSearch ? "local" : "",
          signal,
        });
      }
    }
    if (!candidates.numbers.length) {
      hasMore = false;
      break;
    }

    const cleanType = orderTypeKey(type);
    const directSearch = searchLogic(query);
    const needle = localSearchFallback && !Number.isFinite(directSearch?.orderNumber) ? norm(directSearch?.clean || query) : "";
    const windowResult = await consumeOrderSummaryWindows({
      numbers: candidates.numbers,
      remainingGroups: safeLimit - outputGroups.length,
      loadRows: (numbers, loadSignal) => rowsByNumbers(numbers, loadSignal, localSearchFallback),
      profileName: "orders.current.summary-window",
      signal,
      consumeRows: async ({ numbers, rows }) => {
        const groups = groupRows(rows, account, localSearchFallback, resolved);
        for (const [number, items] of groups) {
          if ((cleanType && cleanType !== "all" && orderTypeKey(items[0]?.orderType || "") !== cleanType)
            || (needle && !groupSearchText(items).includes(needle))) groups.delete(number);
        }
        // Resolve the workflow only after the complete order passed the same
        // ownership and search checks as the list. Batch per pagination window.
        const stages = new Map();
        if (cleanTab !== "rejected" && cleanTab !== "archive") {
          const numbersForStage = [...groups].filter(([, items]) =>
            ["requestproducts", "withdrawproducts"].includes(orderTypeKey(items[0]?.orderType))
            && !["rejected", "archive"].includes(classifyCurrentOrder(items).tab)
          ).map(([number]) => String(number)).filter(number => /^[1-9]\d{0,9}$/.test(number));
          if (numbersForStage.length) {
            if (!stageRpcMissing) {
              try {
                const data = await rpc("erp_current_order_stages_v1", { p_numbers: numbersForStage },
                  { profileName: "orders.current.stages", timeoutMs: 3000, signal });
                for (const number of numbersForStage) {
                  const snapshot = data?.[number];
                  if (typeof snapshot?.state === "string") stages.set(Number(number), {
                    state: snapshot.state,
                    ...(snapshot.procurement === "waiting" || snapshot.procurement === "incoming"
                      ? { procurement: snapshot.procurement } : {}),
                  });
                }
              } catch (error) {
                if (signal?.aborted || error?.code === "REQUEST_ABORTED" || error?.name === "AbortError") throw error;
                stageRpcMissing = true;
              }
            }
            const missing = numbersForStage.filter(number => !stages.has(Number(number)));
            if (missing.length) {
              const fallback = await attachHandoffStates(missing.flatMap(number => groups.get(Number(number))), { timeoutMs: 2500, signal });
              const fallbackByOrder = new Map();
              for (const item of fallback) {
                const q = fallbackByOrder.get(item.orderIdNumber) || [];
                q.push(fallbackStage(item)); fallbackByOrder.set(item.orderIdNumber, q);
              }
              for (const [number, states] of fallbackByOrder) stages.set(number, { state:
                ["withdrawal_closed", "withdrawal_receiving", "withdrawal_pickup", "withdrawal_received"].find(state => states.includes(state)) || states[0] });
            }
          }
        }
        let processedCandidates = 0;
        let matchedGroups = 0;

        for (const orderNumber of numbers) {
          processedCandidates += 1;
          nextCursor = orderNumber;
          const items = groups.get(orderNumber) || [];
          if (!items.length) continue;
          const snapshot = stages.get(orderNumber);
          const staged = snapshot ? [{ ...items[0], currentStageSnapshot: snapshot }, ...items.slice(1)] : items;
          if (cleanTab !== "all" && classifyCurrentOrder(staged).tab !== cleanTab) continue;
          outputGroups.push({ orderNumber, items: staged });
          matchedGroups += 1;
          if (outputGroups.length >= safeLimit) break;
        }

        return {
          processedCandidates,
          matchedGroups,
          done: outputGroups.length >= safeLimit,
        };
      },
    });

    hasMore = candidates.hasMore || windowResult.processedCandidates < candidates.numbers.length;
    if (outputGroups.length >= safeLimit || !hasMore) break;
  }

  const pageGroups = outputGroups.slice(0, safeLimit);
  return {
    items: pageGroups.flatMap((group) => group.items),
    pageInfo: {
      limit: safeLimit,
      serverFiltered: true,
      query: text(query),
      summaryFormat: "compact-v2",
      groupCount: pageGroups.length,
      hasMore: !!hasMore,
      nextCursor: hasMore && pageCursor(nextCursor) !== null ? pageCursor(nextCursor) : null,
    },
  };
}

export async function loadCurrentOrdersInitialPage({ account, limit = PAGE_LIMIT, type = "all", tab = "all", query = "" } = {}) {
  return await measurePerformance("page-data", "orders.current.initial", async () =>
    await loadCurrentOrdersPage({ account, tab, type, query, cursor: null, limit }),
  );
}

export async function loadCurrentOrderDetails({ account = {}, orderIds = [], timings = null } = {}) {
  if (!isSupabaseConfigured()) return null;
  const ids = [...new Set((Array.isArray(orderIds) ? orderIds : [])
    .map((id) => String(id || "").trim())
    .filter(Boolean))]
    .slice(0, 500);
  if (!ids.length) return [];

  const fastRows = await loadFastRawOrderRows(ids, { timings });
  const dbStartedAt = performance.now();
  const rows = fastRows || await loadRawOrderRowsByIds(ids);
  if (timings) {
    timings.db = fastRows ? timings.bundle : performance.now() - dbStartedAt;
    if (fastRows) timings.fastPath = 1;
  }
  const prepareStartedAt = performance.now();
  const resolved = await resolveOrderScope(account, "orders.my.view");
  const visible = (Array.isArray(rows) ? rows : []).filter((row) =>
    canViewMyOrderRow(row, account, resolved));

  const visibleIds = new Set(visible.map((row) => text(row?.id)).filter(Boolean));
  if (ids.some((id) => !visibleIds.has(id))) {
    const error = new Error("One or more order components are not available for this account.");
    error.status = 404;
    throw error;
  }

  const details = visible.map(serializeOperationsOrderDetail);
  // Maintenance reports use the same product / spare-part enrichment as
  // Maintenance Orders, after the My Orders ownership/scope check above.
  const maintenanceDetails = details.filter((item) => text(item?.orderType).toLowerCase().replace(/[^a-z0-9]/g, "") === "requestmaintenance");
  const enrichedMaintenance = maintenanceDetails.length ? await enrichMaintenanceDetailProducts(maintenanceDetails, { timings }) : [];
  const enrichedById = new Map(enrichedMaintenance.map((item) => [text(item?.id), item]));
  if (timings) timings.prepare = performance.now() - prepareStartedAt;
  return details.map((item) => enrichedById.get(text(item?.id)) || item);
}

export async function markCurrentOrderReceivedDirect({ account = {}, orderPageId = "" } = {}) {
  if (!orderActionAllowed(account, "orders.my.update_received")) throw directCurrentMutationError("Permission orders.my.update_received is not allowed.", 403);
  if (!isSupabaseConfigured()) return null;
  const id = text(orderPageId);
  if (!id) throw directCurrentMutationError("Missing orderPageId", 400);
  if (!/^\d+$/.test(id)) return null;

  const rows = await loadRawOrderRowsByIds([id]);
  if (!Array.isArray(rows) || !rows.length) throw directCurrentMutationError("Order not found", 404);

  const receiveScope = await resolveOrderScope(account, "orders.my.update_received");
  if (rows.some(row => !canViewMyOrderRow(row, account, receiveScope))) {
    throw directCurrentMutationError("Order is outside your permitted data scope.", 403);
  }
  // Without an explicit Own/Team/All scope, keep Current Orders ownership.
  await updateById(tableName(), id, { status: "Received" });
  await invalidateLegacyOperationsCaches(account).catch(() => {});
  return { success: true, status: "Received", source: "supabase-direct" };
}

function directCurrentMutationError(message, status = 500) {
  const error = new Error(message || "Current Orders action failed.");
  error.code = "DIRECT_CURRENT_ORDERS_MUTATION_FAILED";
  error.status = Number(status) || 500;
  return error;
}

function cleanCurrentActionIds(value = []) {
  const source = Array.isArray(value) ? value : [value];
  return [...new Set(source.map((id) => text(id)).filter(Boolean))];
}

export async function performCurrentOrdersProtectedAction({
  account = {},
  action = "",
  orderIds = [],
} = {}) {
  const cleanAction = text(action).toLowerCase().replace(/[_\s]+/g, "-");
  if (!["archive", "unarchive", "delete"].includes(cleanAction)) {
    throw directCurrentMutationError("Unsupported Current Orders action.", 400);
  }

  if (!orderActionAllowed(account, `orders.my.${cleanAction}`)) throw directCurrentMutationError(`Permission orders.my.${cleanAction} is not allowed.`, 403);

  const ids = cleanCurrentActionIds(orderIds);
  if (!ids.length || ids.length > 1000) throw directCurrentMutationError("Invalid order component count", 400);
  // Legacy Notion ids remain on the compatibility path until the final cleanup.
  if (!ids.every((id) => /^\d+$/.test(id)) || !isSupabaseConfigured()) return null;

  let rows;
  try {
    rows = await loadRawOrderRowsByIds(ids);
  } catch (error) {
    if (Number(error?.status) === 404) throw directCurrentMutationError("Orders not found", 404);
    throw error;
  }
  if (!Array.isArray(rows) || rows.length !== ids.length) throw directCurrentMutationError("Orders not found", 404);
  // All archive, restore and delete actions are order-wide. Reject caller
  // supplied subsets before performing ANY write, including on legacy grants.
  const numbers = [...new Set(rows.map(row => text(row?.order_number)))];
  if (numbers.length !== 1 || !/^\d+$/.test(numbers[0] || "")) {
    throw directCurrentMutationError("Order number could not be verified. Refresh the order.", 409);
  }
  const savedRows = await select(tableName(), {
    select: "id,order_number",
    order_number: `eq.${numbers[0]}`,
    limit: "1001",
  });
  if (!isCompleteOrderSelection(ids, rows, savedRows)) {
    throw directCurrentMutationError("Order components have changed. Refresh and select the complete order.", 409);
  }
  // The explicit action grant does not grant access to another user's data.
  const actionScope = await resolveOrderScope(account, `orders.my.${cleanAction}`);
  if (rows.some(row => !canViewMyOrderRow(row, account, actionScope))) {
    throw directCurrentMutationError("Order is outside your permitted data scope.", 403);
  }

  if (cleanAction === "archive" || cleanAction === "unarchive") {
    const allArchived = rows.every((row) => statusIndex(row?.status) === 5);
    const anyArchived = rows.some((row) => statusIndex(row?.status) === 5);
    if (cleanAction === "archive" && anyArchived) {
      throw directCurrentMutationError("This order is already archived, or its components have mixed archive states. Refresh the list.", 409);
    }
    if (cleanAction === "unarchive" && !allArchived) {
      throw directCurrentMutationError("Only fully archived orders can be restored. Refresh the list.", 409);
    }
    const status = cleanAction === "archive" ? "Archive" : "In progress";
    if (tableName() === "orders") {
      const atomic = useAtomicOrderActions();
      await archiveWithHistory({ account, rows, action: cleanAction, nextStatus: status, whole: true, atomic });
      await invalidateLegacyOperationsCaches(account).catch(() => {});
      return { success: true, status, statusColor: cleanAction === "archive" ? "purple" : "yellow",
        source: atomic ? "supabase-atomic" : "supabase-direct", historyRecorded: true };
    }
    if (useAtomicOrderActions()) {
      let atomic;
      try {
        atomic = await performAtomicOrderAction({
          action: cleanAction, ids, rows, orderNumber: numbers[0], tableName: tableName(),
        });
      } catch (error) {
        throw directCurrentMutationError(error?.message || "Atomic order action failed.", error?.status || 503);
      }
      await invalidateLegacyOperationsCaches(account).catch(() => {});
      return {
        success: true, status, statusColor: cleanAction === "archive" ? "purple" : "yellow",
        source: "supabase-atomic",
      };
    }
    const changed = await updateByIds(tableName(), ids, { status });
    if (!Array.isArray(changed) || changed.length !== ids.length) {
      throw directCurrentMutationError("Only part of this order was updated. Refresh the list and review its status.", 409);
    }
    await invalidateLegacyOperationsCaches(account).catch(() => {});
    return {
      success: true,
      status,
      statusColor: cleanAction === "archive" ? "purple" : "yellow",
      source: "supabase-direct",
    };
  }

  if (tableName() === "orders") {
    const atomic = useAtomicOrderActions();
    const result = await deleteAuthorizedOrder({ account, rows, permission: "orders.my.delete", atomic });
    await invalidateLegacyOperationsCaches(account).catch(() => {});
    return { success: true, deleted: result.affected, source: atomic ? "supabase-atomic" : "supabase-direct", historyRecorded: true };
  }

  if (useAtomicOrderActions()) {
    let atomic;
    try {
      atomic = await performAtomicOrderAction({
        action: cleanAction, ids, rows, orderNumber: numbers[0], tableName: tableName(),
      });
    } catch (error) {
      throw directCurrentMutationError(error?.message || "Atomic order action failed.", error?.status || 503);
    }
    await invalidateLegacyOperationsCaches(account).catch(() => {});
    return { success: true, deleted: atomic.affected, source: "supabase-atomic" };
  }

  const deleted = await deleteByIds(tableName(), ids);
  if (!Array.isArray(deleted) || deleted.length !== ids.length) {
    throw directCurrentMutationError("Deletion was not fully confirmed. Refresh the orders list.", 409);
  }
  await invalidateLegacyOperationsCaches(account).catch(() => {});
  return {
    success: true,
    deleted: Array.isArray(deleted) ? deleted.length : ids.length,
    source: "supabase-direct",
  };
}


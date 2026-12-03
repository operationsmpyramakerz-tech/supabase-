import "server-only";

import { rpc } from "./supabase-rest";

// The revision access RPC returns returned:true if ANY supplied component
// belongs to a currently returned order, even for a reviewer who is not the
// owner. It does not grant reviewer edit access. Probe a small group of
// representative row IDs together, splitting only positive batches. This
// avoids an N+1 request for ordinary lists and requires no new SQL migration.
export async function returnedReviewOrderNumbers({ account, groups, signal } = {}) {
  if (!groups?.size) return new Set();
  const member = String(account?.teamMemberId || account?.userSupabaseId || account?.userId || account?.id || "").trim();
  if (!member) throw new Error("The reviewer account is unavailable.");
  const entries = [];
  for (const [number, items] of groups) {
    const id = items.flatMap(item => [...(Array.isArray(item.orderIds) ? item.orderIds : []), item.id]).map(String).find(id => /^\d+$/.test(id));
    // A non-numeric legacy row cannot participate in the signed revision RPC.
    if (id) entries.push({ number, id });
  }
  if (!entries.length) return new Set();

  const returned = new Set();
  const queue = [];
  // The existing SQL accepts at most 500 IDs. Keep probes small and bound
  // parallel calls even if many orders are simultaneously returned.
  for (let i = 0; i < entries.length; i += 40) queue.push(entries.slice(i, i + 40));
  while (queue.length) {
    const batches = queue.splice(0, 4);
    const results = await Promise.all(batches.map(batch => rpc("erp_order_revision_access_v1", {
      p_actor: member,
      p_ids: batch.map(entry => entry.id),
    }, { signal, profileName: "orders.review.returned-filter" })));
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const state = results[i]?.returned;
      if (typeof state !== "boolean") throw new Error("The order revision status could not be verified.");
      if (!state) continue;
      if (batch.length === 1) {
        returned.add(batch[0].number);
      } else {
        const middle = Math.ceil(batch.length / 2);
        queue.push(batch.slice(0, middle), batch.slice(middle));
      }
    }
  }
  return returned;
}

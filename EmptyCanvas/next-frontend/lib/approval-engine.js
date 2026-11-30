import "server-only";
import { rpc } from "./supabase-rest";
import { approvalDetailsArgs, approvalQueueArgs } from "./approval-engine-policy.mjs";

// These are read-only helpers for trusted module adapters; enforce current
// module view permission before detail and before including any signature.
// Queue rows must also be filtered against current module view permission
// before displaying them. Writes belong in module-specific SQL transactions.
export async function loadApprovalDetails(input) {
  return rpc("erp_approval_get_v1", approvalDetailsArgs(input));
}

export async function loadApprovalQueue(input) {
  return rpc("erp_approval_list_v1", approvalQueueArgs(input));
}

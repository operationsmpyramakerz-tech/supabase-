import "server-only";
import { rpc } from "./supabase-rest";
import { hasExplicitApprovalPageAccess } from "./approval-page-access-policy.mjs";

// Only for the two opt-in workspaces. Normal page/session loads do not add a
// DB call. A live check here prevents a stale session permission cache from
// granting access after a user's switch was turned off.
export async function verifyApprovalPageAccess(account, pageKey) {
  if (!hasExplicitApprovalPageAccess(account, pageKey)) return false;
  const memberId = String(account?.teamMemberId || account?.userSupabaseId || "").trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(memberId)) return false;
  try {
    return await rpc("erp_approval_page_access_v1", {
      p_member_id: memberId, p_page_key: pageKey,
    }, { profileName: "approvals.explicit-page-access" }) === true;
  } catch {
    // Migration missing, denied or DB unavailable: do not disclose a page.
    return false;
  }
}

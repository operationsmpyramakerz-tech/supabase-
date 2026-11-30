// New approval workspaces are an explicit, per-account opt-in. Do not use
// allowedPages/aliases, role/admin shortcuts, or the profile feature alone:
// built-in admins have an expanded allowedPages list for unrelated pages.
import { featureAllowed } from "./feature-permissions-registry.js";

export const APPROVAL_CENTER_PAGE = "approvals-center";
export const APPROVAL_SETTINGS_PAGE = "approval-settings";
const paths = Object.freeze({
  [APPROVAL_CENTER_PAGE]: "/next/approvals",
  [APPROVAL_SETTINGS_PAGE]: "/next/approval-settings",
});

export function hasExplicitApprovalPageAccess(account, pageKey) {
  if (!Object.hasOwn(paths, pageKey)) return false;
  const rows = account?.pageAccess?.pages;
  return Array.isArray(rows) && rows.some(row =>
    row?.isEnabled === true && String(row.pageId ?? "").trim() !== "" &&
    row.pageKey === pageKey && row.routePath === paths[pageKey] &&
    ["view", "edit", "admin"].includes(row.accessLevel)
  );
}

export function canOpenApprovalsCenter(account) {
  return hasExplicitApprovalPageAccess(account, APPROVAL_CENTER_PAGE) &&
    featureAllowed(account, "account.view");
}

import "server-only";
import { rpc } from "./supabase-rest";
import { usersCenterDirectory } from "./users-center-data";
import { signatureMemberId } from "./signature-image-policy.mjs";
import { approvalSettingsDirectory, canManageSignatureSettings, validateApprovalSettingsDraft } from "./approval-settings-policy.mjs";

function assertManager(account) {
  if (!canManageSignatureSettings(account)) throw Object.assign(new Error("Signature settings access denied."),{status:403,publicApprovalSettingsError:true});
  return signatureMemberId(account);
}
function checkedSettingsResult(result) {
  if (result?.ok===true) return result;
  const problems={forbidden:[403,"Signature settings access denied."],revision_changed:[409,"This rule was changed by another user. Refresh before saving."],invalid_policy:[400,"Invalid approval rule."],unknown_action:[400,"Unknown approval action."]};
  const [status,message]=problems[result?.code]||[503,"Approval settings are unavailable."];
  throw Object.assign(new Error(message),{status,publicApprovalSettingsError:true});
}
export async function getApprovalSettings(account) {
  const actor=assertManager(account);
  // Database rechecks permission before any directory data is disclosed.
  const data=checkedSettingsResult(await rpc("erp_approval_settings_list_v1",{p_actor_member_id:actor}));
  const members=approvalSettingsDirectory(await usersCenterDirectory({fresh:true}));
  return { rules:data.rules,members };
}
export async function saveApprovalSettings(account,body) {
  const actor=assertManager(account);
  const name=String(account.name || account.username || "").trim().slice(0,160);
  if (!name) throw Object.assign(new Error("Account name is unavailable."),{status:403,publicApprovalSettingsError:true});
  const members=approvalSettingsDirectory(await usersCenterDirectory({fresh:true}));
  const draft=validateApprovalSettingsDraft(body,members);
  return checkedSettingsResult(await rpc("erp_approval_settings_save_v1",{
    p_actor_member_id:actor,p_actor_name:name,p_action_key:draft.actionKey,
    p_expected_revision:draft.expectedRevision,p_required:draft.requireSignature,p_mode:draft.mode,p_approvers:draft.approvers
  }));
}

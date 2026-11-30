import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../lib/products-auth";
import { APPROVAL_SETTINGS_PAGE } from "../../../lib/approval-page-access-policy.mjs";
import { verifyApprovalPageAccess } from "../../../lib/approval-page-access-server";
import { getApprovalSettings, saveApprovalSettings } from "../../../lib/approval-settings";
import { canManageSignatureSettings, readApprovalSettingsRequest } from "../../../lib/approval-settings-policy.mjs";

export const dynamic="force-dynamic";
export const revalidate=0;
export const runtime="nodejs";
const respond=(data,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff"}});
async function settingsAccount() {
  const gate=await getDirectAccountGate([]);
  if (!gate.ok || !gate.account) throw Object.assign(new Error("Authentication required."),{status:gate.status||503,publicApprovalSettingsError:true});
  if (!canManageSignatureSettings(gate.account) || !await verifyApprovalPageAccess(gate.account,APPROVAL_SETTINGS_PAGE)) throw Object.assign(new Error("Signature settings access denied."),{status:403,publicApprovalSettingsError:true});
  return gate.account;
}
function failedSettings(error) {
  const status=Number(error?.status);
  if(error?.publicApprovalSettingsError && [400,401,403,409,413,415,503].includes(status)) return respond({ok:false,error:error.message},status);
  return respond({ok:false,error:"Approval settings are unavailable. Check that the SQL update is installed and try again."},503);
}
export async function GET() {
  try {return respond({ok:true,...await getApprovalSettings(await settingsAccount())});} catch(error) {return failedSettings(error);}
}
export async function POST(request) {
  try {
    const account=await settingsAccount();
    const body=await readApprovalSettingsRequest(request);
    return respond(await saveApprovalSettings(account,body));
  } catch(error) {return failedSettings(error);}
}

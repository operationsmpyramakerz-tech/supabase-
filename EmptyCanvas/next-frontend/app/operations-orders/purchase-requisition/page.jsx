import { redirect } from "next/navigation";
import AppShell from "../../../components/AppShell";
import PurchaseRequisitionClient from "../../../components/orders/PurchaseRequisitionClient";
import { getLegacyAccountGate } from "../../../lib/products-auth";
import { featureGate } from "../../../lib/feature-permissions-server";
import { assertOrderIdsInScope } from "../../../lib/order-data-scope";
import { loadOperationsOrderDetails } from "../../../lib/operations-orders-data";
import { getProductsForOrderDetails } from "../../../lib/products-service";
import { prInitialForm, prClearLegacyAutofilledNumber, prSyncSavedWithLiveOrder, prVisibleItemsDiffer } from "../../../lib/purchase-requisition-data.mjs";
import { prStorageIdentityFromRows, readSavedPurchaseRequisition } from "../../../lib/purchase-requisition-storage";

import { prApprovalAccess, PR_APPROVAL_PATH } from "../../../lib/pr-approval-policy.mjs";
import { verifyPrApprovalAccess } from "../../../lib/pr-approval-service";

export const dynamic = "force-dynamic";
function ErrorState({message}){return <section className="pr-error-page" role="alert"><h2>Purchase Requisition</h2><p>{message}</p><a href="/next/operations-orders">Back to Operations Orders</a></section>;}
export default async function PurchaseRequisitionPage({searchParams}){
  const gate=featureGate(await getLegacyAccountGate(["Requested Orders","Operations Orders"]),"orders.operations.export");
  if(gate.status===401)redirect("/login?next=/next/operations-orders");
  if(!gate.ok)return <ErrorState message={gate.error||"Access denied"}/>;
  const params=await searchParams;
  const ids=[...new Set(String(params?.ids||"").split(",").map(s=>s.trim()).filter(s=>/^\d+$/.test(s)))];
  if(!ids.length||ids.length>1000)return <ErrorState message="Select one order from Operations Orders to prepare a purchase requisition."/>;
  let form;
  let savedAt = null;
  let updatedFromOrder = false;
  let loadError = "";
  let approvalNumber = null;
  try{
    await assertOrderIdsInScope(gate.account,"orders.operations.export",ids);
    const items=await loadOperationsOrderDetails(ids);
    if(!items?.length)throw new Error("Order components are not available.");
    const products = await getProductsForOrderDetails(items).catch((error) => {
      console.error("[purchase-requisition] Products lookup failed:", error?.message);
      return [];
    });
    form=prInitialForm(items,gate.account,products);
    // No extra database call or new UI for non-pilot users.
    if (prApprovalAccess(gate.account)) {
      try {
        const identity = prStorageIdentityFromRows(items);
        if (identity.orderNumbers.length === 1 && await verifyPrApprovalAccess(gate.account)) {
          approvalNumber = String(identity.orderNumbers[0]);
        }
      } catch { /* The legacy PR page must stay available. */ }
    }
    try {
      const saved = await readSavedPurchaseRequisition(prStorageIdentityFromRows(items));
      if (saved) {
        const savedForm = prClearLegacyAutofilledNumber(saved.form, form.workOrder);
        const currentForm = prSyncSavedWithLiveOrder(savedForm, form);
        updatedFromOrder = prVisibleItemsDiffer(savedForm, currentForm);
        form = currentForm;
        savedAt = saved.updatedAt;
      }
    } catch (err) {
      console.error("[purchase-requisition] Cannot load saved document:", err?.message);
      loadError = "Saved requisitions are unavailable. Apply PURCHASE_REQUISITION_SAVE_v255.sql to Supabase, then reload this page.";
    }
  }catch(error){return <ErrorState message={error?.message||"Could not read this order"}/>;}
  return <AppShell account={gate.account} title="Purchase Requisition" eyebrow="Operations Orders" activePath="/next/operations-orders" bodyClass="operations-orders-page purchase-requisition-page">
    {approvalNumber && <div style={{maxWidth:980,margin:"8px auto 12px",padding:"0 12px",textAlign:"right"}}>
      <a className="primary-button" href={PR_APPROVAL_PATH+"?number="+approvalNumber}>Electronic PR Approval →</a>
    </div>}
    <PurchaseRequisitionClient initialForm={form} orderIds={ids} initialSavedAt={savedAt} initialOrderSync={updatedFromOrder} initialLoadError={loadError}/>
  </AppShell>;
}

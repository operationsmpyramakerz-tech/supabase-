import { NextResponse } from "next/server";
import { procurementGate, procurementOrders } from "../../../../../lib/procurement-orders-server";
import { readReviewSignRequest } from "../../../../../lib/orders-review-sign-policy.mjs";
import { procurementCardState, procurementExportColumns, sortProcurementItems } from "../../../../../lib/procurement-status.mjs";
import { renderAccountsOrderExport } from "../../../../../lib/order-export-service";
import { exportDocumentOrigin } from "../../../../../lib/export-product-resource.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = {"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply = (error,status)=>NextResponse.json({error},{status,headers});
export async function POST(request) {
  try {
    const access = await procurementGate("export");
    const { account } = access;
    const {kind,referralId,state,revision,columns,sortMode,includeSignatures,includeFooterSignatures}=await readReviewSignRequest(request) || {};
    if (!["pdf","excel"].includes(kind) || !["not_started","purchased","delivered"].includes(state) ||
      !/^[1-9]\d{0,17}$/.test(String(referralId)) || !/^[a-f0-9]{32}$/.test(String(revision))) {
      return reply("Invalid export request.",400);
    }
    const snapshot = async () => {
      const current = (await procurementOrders(access,{tab:state,referralId})).orders[0];
      return current || (state === "delivered" ? (await procurementOrders(access,{tab:"archive",referralId})).orders[0] : null);
    };
    const order=await snapshot();
    if (!order || order.revision!==revision) return reply("The order changed. Reopen it before downloading.",409);
    const label=procurementCardState(order.state).label;
    const output=await renderAccountsOrderExport({account,
      order:{...order,type:"Request Products",created:order.sentAt,owner:order.requesterName,reason:label,
        items:sortProcurementItems(order.items,sortMode).map(item=>({...item,idCode:item.code}))},
      kind,columns:procurementExportColumns(columns),sortMode:"no-tag",
      includeApprovalSignatures:false,
      includeFooterSignatures:typeof includeFooterSignatures === "boolean" ? includeFooterSignatures : includeSignatures === true, signatureLabels:["Procurement","Warehouse"],
      showGrandTotal:false,hideFinancialSummary:true,procurementTitle:`Procurement Order · ${label}`,
      publicOrigin:exportDocumentOrigin(request,process.env.ERP_PUBLIC_APP_ORIGIN),
    });
    if ((await snapshot())?.revision!==revision) return reply("The order changed. Reopen it before downloading.",409);
    return new Response(new Uint8Array(output.buffer), {headers:{
      ...headers,"Content-Type":output.contentType,
      "Content-Disposition":`attachment; filename="ORD-${order.orderNumber}-${state}.${kind==="pdf" ? "pdf" : "xlsx"}"`,
    }});
  } catch (error) {
    const status=error?.details?.code==="42501" ? 403 : Number(error?.status);
    return [400,401,403,409,413,415].includes(status)
      ? reply(status===403 ? "Procurement Orders access required." : error.message,status)
      : reply("Procurement export is unavailable. Please try again.",503);
  }
}

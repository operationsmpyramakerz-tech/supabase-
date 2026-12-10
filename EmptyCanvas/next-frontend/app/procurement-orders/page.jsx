import { redirect } from "next/navigation";
import AppShell from "../../components/AppShell";
import ProcurementOrdersClient from "../../components/orders/ProcurementOrdersClient";
import { PROCUREMENT_TITLE, PROCUREMENT_PATH, procurementWorkspaceGate, procurementOrders } from "../../lib/procurement-orders-server";

export const dynamic = "force-dynamic";
export default async function Page({ searchParams }) {
  const params = await searchParams;
  const filter = params?.number;
  const warehouse = params?.warehouse === "1";
  const title = warehouse ? "Receive Purchases" : PROCUREMENT_TITLE;
  const number = /^[1-9]\d{0,9}$/.test(typeof filter === "string" ? filter : "") ? filter : null;
  try {
    const { account, actor } = await procurementWorkspaceGate(warehouse);
    let initial;
    try { initial = await procurementOrders(actor, { number, warehouse }); }
    catch (error) {
      if (error?.details?.code === "42501") throw Object.assign(error, { status: 403 });
      initial = { orders: [], cursor: null, tab: warehouse ? "purchased" : "not_started", error: "Procurement Orders is unavailable. Verify the database update is installed." };
    }
    return <AppShell account={account} title={title} eyebrow="Order fulfillment" activePath={warehouse ? "/next/warehouse-orders" : PROCUREMENT_PATH}
      bodyClass="order-modal-fit-screen operations-orders-page order-handoff-page"
      pageStyles={["/next/css/order-handoff-v1.css?v=warehouse-preparation-v13-shared-receipt", "/next/css/procurement-orders-v1.css?v=creator-full-footer"]}>
      <ProcurementOrdersClient key={`${warehouse ? "warehouse" : "procurement"}-${number || "all"}`} initial={initial} number={number} warehouse={warehouse}/>
    </AppShell>;
  } catch (error) {
    if (error?.status === 401) {
      const query = new URLSearchParams();
      if (warehouse) query.set("warehouse","1");
      if (number) query.set("number",number);
      redirect(`/login?next=${encodeURIComponent(PROCUREMENT_PATH + (query.size ? `?${query}` : ""))}`);
    }
    return <main className="standalone-state"><section className="state-card"><h1>{title}</h1>
      <p>{error?.status === 403 ? "Your account does not have access to this page." : "Unable to verify your access. Please retry."}</p>
      <a href="/next/home" className="primary-button">Return to Home</a></section></main>;
  }
}

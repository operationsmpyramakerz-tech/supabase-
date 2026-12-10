import { redirect } from "next/navigation";
import AppShell from "../../components/AppShell";
import ProcurementOrdersClient from "../../components/orders/ProcurementOrdersClient";
import { PROCUREMENT_TITLE, PROCUREMENT_PATH, procurementGate, procurementOrders } from "../../lib/procurement-orders-server";

export const dynamic = "force-dynamic";
export default async function Page({ searchParams }) {
  const filter = (await searchParams)?.number;
  const number = /^[1-9]\d{0,9}$/.test(typeof filter === "string" ? filter : "") ? filter : null;
  try {
    const { account, actor } = await procurementGate();
    let initial;
    try { initial = await procurementOrders(actor, { number }); }
    catch (error) {
      if (error?.details?.code === "42501") throw Object.assign(error, { status: 403 });
      initial = { orders: [], cursor: null, error: "Procurement Orders is unavailable. Verify the database update is installed." };
    }
    return <AppShell account={account} title={PROCUREMENT_TITLE} eyebrow="Order fulfillment" activePath={PROCUREMENT_PATH}
      bodyClass="order-modal-fit-screen operations-orders-page order-handoff-page"
      pageStyles={["/next/css/order-handoff-v1.css?v=warehouse-preparation-v13-shared-receipt", "/next/css/procurement-orders-v1.css?v=order-cards"]}>
      <ProcurementOrdersClient key={number || "all"} initial={initial} number={number}/>
    </AppShell>;
  } catch (error) {
    if (error?.status === 401) redirect(`/login?next=${encodeURIComponent(PROCUREMENT_PATH + (number ? `?number=${number}` : ""))}`);
    return <main className="standalone-state"><section className="state-card"><h1>{PROCUREMENT_TITLE}</h1>
      <p>{error?.status === 403 ? "Your account does not have access to this page." : "Unable to verify your access. Please retry."}</p>
      <a href="/next/home" className="primary-button">Return to Home</a></section></main>;
  }
}

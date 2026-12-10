import Link from "next/link";
import { redirect } from "next/navigation";
import AppShell from "../AppShell";
import { HANDOFF_PAGES, handoffGate, loadHandoffWorkspace, warehouseOrderPermissions } from "../../lib/order-handoff-server";
import OrderHandoffClient from "./OrderHandoffClient";
import { HANDOFF_WORKSPACE_TABS } from "../../lib/order-handoff-view.mjs";
export default async function OrderHandoffPage({ mode }) {
  const title = HANDOFF_PAGES[mode];
  try {
    const { account, actor } = await handoffGate(mode);
    let initial;
    try { initial = await loadHandoffWorkspace(account, actor, mode, { tab: HANDOFF_WORKSPACE_TABS[mode][0].key }); }
    catch { initial = { orders: [], canAct: false, error: "Order workflow is unavailable. Verify the database update is installed and your Page Access is enabled." }; }
    return <AppShell account={account} title={title} eyebrow="Order fulfillment" activePath={`/next/${mode}-orders`} bodyClass="order-modal-fit-screen operations-orders-page order-handoff-page" pageStyles={["/next/css/order-handoff-v1.css?v=warehouse-preparation-v13-shared-receipt", ...(mode === "warehouse" ? ["/next/css/procurement-orders-v1.css?v=creator-full-footer"] : [])]}>
      {mode === "warehouse" && warehouseOrderPermissions(account).mark_ready ?
        <div className="procurement-warehouse-entry">
          <Link href="/procurement-orders?warehouse=1">Receive Purchases</Link>
        </div> : null}
      <OrderHandoffClient key={mode} mode={mode} initial={initial} />
    </AppShell>;
  } catch (error) {
    if (error?.status === 401) redirect(`/login?next=/next/${mode}-orders`);
    return <main className="standalone-state"><section className="state-card"><h1>{title}</h1><p>{error?.status === 403 ? "Your account does not have access to this page." : "Unable to verify your access. Please retry."}</p><a className="primary-button" href="/next/home">Return to Home</a></section></main>;
  }
}

import { redirect } from "next/navigation";
import AppShell from "../AppShell";
import { HANDOFF_PAGES, handoffGate, loadHandoffWorkspace } from "../../lib/order-handoff-server";
import OrderAmendmentsQueue from "./OrderAmendmentsQueue";
import OrderHandoffClient from "./OrderHandoffClient";
import { HANDOFF_WORKSPACE_TABS } from "../../lib/order-handoff-view.mjs";
export default async function OrderHandoffPage({ mode, workspace = null, requestedTab }) {
  const title = workspace?.label || HANDOFF_PAGES[mode];
  const activePath = workspace?.route || `/next/${mode}-orders`;
  const tabGroup = workspace?.tabGroup || mode;
  const tabs = HANDOFF_WORKSPACE_TABS[tabGroup];
  const initialTab = tabs.find(tab => tab.key === requestedTab)?.key || tabs[0].key;
  try {
    const { account, actor } = await handoffGate(mode);
    let initial;
    try { initial = await loadHandoffWorkspace(account, actor, mode, { tab: initialTab }); }
    catch { initial = { orders: [], canAct: false, error: "Order workflow is unavailable. Verify the database update is installed and your Page Access is enabled." }; }
    return <AppShell account={account} title={title} eyebrow="Order fulfillment" activePath={activePath} bodyClass="order-modal-fit-screen operations-orders-page order-handoff-page" pageStyles={["/next/css/order-handoff-v1.css?v=warehouse-preparation-v14-withdrawal-receipt", ...(mode === "warehouse" ? ["/next/css/procurement-orders-v1.css?v=creator-full-footer"] : [])]}>
      {mode==="accounts" && <OrderAmendmentsQueue mode="accounts" />}
      <OrderHandoffClient key={`${activePath}:${initialTab}`} mode={mode} tabs={tabs} initialTab={initialTab} title={title} initial={initial} />
    </AppShell>;
  } catch (error) {
    if (error?.status === 401) {
      const destination = initialTab !== tabs[0].key ? `${activePath}?tab=${initialTab}` : activePath;
      redirect(`/login?next=${encodeURIComponent(destination)}`);
    }
    return <main className="standalone-state"><section className="state-card"><h1>{title}</h1><p>{error?.status === 403 ? "Your account does not have access to this page." : "Unable to verify your access. Please retry."}</p><a className="primary-button" href="/next/home">Return to Home</a></section></main>;
  }
}

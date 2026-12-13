import OrderHandoffPage from "../../../components/orders/OrderHandoffPage";
import { WAREHOUSE_ORDER_PAGES, warehouseInitialTab } from "../../../lib/warehouse-order-pages.mjs";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }) {
  const workspace = WAREHOUSE_ORDER_PAGES[0];
  const tab = warehouseInitialTab(workspace, (await searchParams)?.tab);
  return <OrderHandoffPage mode="warehouse" workspace={workspace} requestedTab={tab} />;
}

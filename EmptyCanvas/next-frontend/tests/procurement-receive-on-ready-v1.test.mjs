import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = file => readFileSync(new URL("../"+file,import.meta.url),"utf8");

test("Warehouse preparation is the only application receipt path",()=>{
 const warehouse=read("components/orders/OrderHandoffPage.jsx");
 const legacy=read("app/procurement-orders/page.jsx");
 const procurement=read("app/api/orders/procurement/route.js");
 const handoff=read("app/api/orders/handoff/route.js");
 const server=read("lib/order-handoff-server.js");
 assert.doesNotMatch(warehouse,/Receive Purchases/);
 assert.match(legacy,/warehouse === "1".*redirect\("\/warehouse-orders"\)/);
 assert.match(procurement,/body\?\.action === "receive".*409/);
 assert.match(handoff,/handoffGate\("warehouse", "view_details"\)/);
 assert.match(server,/rpc\("erp_order_handoff_prepare_with_procurement_v1"/);
 assert.match(read("components/orders/OrderHandoffClient.jsx"),/result\.procurementReceived \? "Selected quantities prepared/);
});

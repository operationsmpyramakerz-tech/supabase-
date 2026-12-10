import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {sortProcurementItems,procurementExportColumns} from "../lib/procurement-status.mjs";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
test("procurement sort is real and export never accepts price columns",()=>{
 const items=[{name:"Box 10",qty:5},{name:"Box 2",qty:1},{name:"Adapter",qty:6}];
 assert.deepEqual(sortProcurementItems(items,"name-asc").map(i=>i.name),["Adapter","Box 2","Box 10"]);
 assert.deepEqual(sortProcurementItems(items,"qty-desc").map(i=>i.qty),[6,5,1]);
 assert.deepEqual(procurementExportColumns(["unit","component","total","link"]),["component","link"]);
 assert.deepEqual(procurementExportColumns(["unit"]),["idCode","component","qty"]);
});
test("buying presents the Warehouse select-and-quantity form and saves reviewed quantities",()=>{
 const details=read("components/orders/HandoffOrderDetail.jsx");
 const form=read("components/orders/WarehousePreparationForm.jsx");
 const client=read("components/orders/ProcurementOrdersClient.jsx");
 const endpoint=read("app/api/orders/procurement/export/route.js");
 assert.match(details,/<WarehousePreparationForm procurement/);
 assert.match(details,/customOptions=\{procurement \? PROCUREMENT_SORT_OPTIONS/);
 assert.match(form,/inputLabel=\{procurement \? "Purchased" : "Available"\}/);
 assert.match(form,/OrderQuantityRow/);
 assert.match(client,/action==="purchase" \? \{quantities\}/);
 assert.match(endpoint,/await procurementGate\(\)/);
 assert.match(endpoint,/procurementExportColumns\(columns\)/);
 assert.match(endpoint,/hideFinancialSummary:true/);
});

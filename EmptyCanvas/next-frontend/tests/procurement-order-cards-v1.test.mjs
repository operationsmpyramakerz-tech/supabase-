import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../"+path,import.meta.url),"utf8");
const client = read("components/orders/ProcurementOrdersClient.jsx");
const detail = read("components/orders/HandoffOrderDetail.jsx");

test("Procurement uses the standard Orders list and opens one shared detail sheet", () => {
  assert.match(client,/operations-orders-list-surface/);
  assert.match(client,/co-card next-operations-order-card procurement-order-card/);
  assert.match(client,/<OrderTypeBadge type="Request Products"/);
  assert.match(client,/<HandoffOrderDetail[^>]*mode="procurement"/);
  assert.doesNotMatch(client,/<ul aria-label=`?\{?`?Missing components/);
});

test("Procurement detail is limited to shortages, without unrelated workflow actions", () => {
  assert.match(detail,/const procurement = mode === "procurement"/);
  assert.match(detail,/const canExport = !procurement/);
  assert.match(detail,/const canHistory = !procurement/);
  assert.match(detail,/const canDecide = canReceiveWithdrawal \|\| \(!procurement/);
  assert.match(detail,/enabled: !procurement && permissions\?\.export/);
  assert.match(detail,/<span>\{order.state === "not_started" \? "Missing"[^\n]+shortageQuantity\.format\(item.qty\)/);
  assert.match(detail,/!procurement && !withdrawalReturn \? <div className=\{layout\.grandTotal\}/);
  assert.match(client,/fetch\(`\/next\/api\/orders\/procurement\?/);
});

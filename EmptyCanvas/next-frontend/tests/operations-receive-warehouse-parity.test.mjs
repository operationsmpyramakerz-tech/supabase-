import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const operations = read("components/orders/OperationsOrdersHeavyModals.jsx");
const receive = operations.slice(operations.indexOf("export function ReceiveModal"), operations.indexOf("function ConfirmModal"));
const prepare = read("components/orders/WarehousePreparationForm.jsx");
const shared = read("components/orders/OrderQuantityFormParts.jsx");

test("both receipt modes use the exact same compact component, search and footer as Warehouse", () => {
  for (const view of [receive, prepare]) {
    for (const component of ["OrderQuantityRow", "OrderQuantitySearch", "OrderQuantitySummary", "OrderQuantityFooter"]) {
      assert.ok(view.includes("<" + component), component);
    }
    assert.match(view, /oh-preparation-scroll/);
    assert.match(view, /<\/div>\s*<OrderQuantityFooter/);
  }
  assert.match(receive, /createPortal\(/);
  assert.match(receive, /operations-receive-sheet/);
  assert.match(receive, /aria-labelledby=\{titleId\}/);
  assert.match(receive, /orderDialog\?\.setAttribute\("inert", ""\)/);
  assert.match(receive, /window.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(receive, /operations-visible-height/);
  assert.doesNotMatch(receive, /next-operations-receive-row|co-submodal-dialog/);
  assert.match(shared, /safeHandoffComponentUrl\(url\)/);
  assert.match(shared, /Code: \{code \|\| "—"\}/);
  assert.match(read("components/orders/OperationsOrdersPage.jsx"), /order-handoff-v1\.css\?v=operations-pickup-evidence-v14/);
  assert.match(read("components/orders/OrderHandoffPage.jsx"), /order-handoff-v1\.css\?v=warehouse-preparation-v13-shared-receipt/);
});

test("receipt quantities and notes require a separate photo step before submitting", () => {
  assert.match(receive, /operationsPickupQuantity\(item, remaining\)/);
  assert.doesNotMatch(receive, /One or more receipt numbers|Shared note for received components/);
  assert.match(receive, /setStep\("photos"\)/);
  assert.match(receive, /Pickup receipt from the owner/);
  assert.match(receive, /files.length > 5/);
  assert.match(receive, /onSubmit\(\{requestId:requestId.current, quantities, files, componentIssues/);
  assert.match(receive, /\(needsLegacyReview && !legacyLinkConfirmed\)/);
  assert.match(receive, /adjacentAction=\{!withdraw/);
  assert.match(operations, /View pickup issues for/);
  const client = read("components/orders/OperationsOrdersClient.jsx");
  assert.match(client, /action: pickup \? "withdrawal-pickup" : "withdrawal-close"/);
  assert.match(client, /action: "confirm-receipt", requestId/);
  const route = read("app/api/orders/operations/mutations-direct/route.js");
  assert.match(route, /"confirm-receipt": "orders.operations.ship"/);
  assert.match(route, /withdrawalAction \|\| pickupEvidence/);
  assert.match(route, /assertOrderIdsInScope\(gate.account, "orders.operations.upload_receipt", body\?\.orderIds\)/);
  const detail = read("app/api/orders/requested/details-direct/route.js");
  assert.match(detail, /p_with_photos: allowPhotos/);
  assert.match(detail, /if \(allowPhotos\) \{[\s\S]*operationsPickupReceipts: photoBatches\.get\(number\)/);
});

test("both receipt variants show only the order number in the visible header and omit row balance text", () => {
  assert.match(receive, /group\.orderIdLabel \|\| "Order"\}<span className="oh-receive-sr"> Receive components<\/span>/);
  assert.doesNotMatch(receive, /oh-preparation-heading|oh-receive-description|aria-describedby|balance=|previewReceived|previewRemaining/);
  assert.doesNotMatch(shared, /oh-preparation-balance/);
  assert.match(receive, /limitLabel="Available"/);
  assert.match(receive, /inputLabel="Received"/);
});

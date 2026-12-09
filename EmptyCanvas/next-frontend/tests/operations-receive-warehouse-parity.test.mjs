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
  for (const page of ["OperationsOrdersPage","OrderHandoffPage"]) assert.match(read(`components/orders/${page}.jsx`),
    /order-handoff-v1\.css\?v=warehouse-preparation-v13-shared-receipt/);
});

test("receipt modes keep prepared caps, optional request details, and required owner evidence without changes to mutation contracts", () => {
  assert.match(receive, /operationsPickupQuantity\(item, remaining\)/);
  assert.match(receive, /Receipt number <em>Optional/);
  assert.match(receive, /Issue description <em>Optional/);
  assert.match(receive, /Pickup receipt from the owner <em>Required/);
  assert.match(receive, /multiple required disabled=\{busy\}/);
  assert.match(receive, /returnPickup && \(!pickupPhotos.length \|\| pickupPhotos.length > 5\)/);
  assert.match(receive, /if \(!busy && !confirmDisabled\) onSubmit\(\{receiptNumber, issueDescription, quantities, files:pickupPhotos/);
  assert.match(receive, /\(needsLegacyReview && !legacyLinkConfirmed\)/);
  const client = read("components/orders/OperationsOrdersClient.jsx");
  assert.match(client, /action: pickup \? "withdrawal-pickup" : "withdrawal-close"/);
  assert.match(client, /action: receiveAnotherBatch \? "receive-remaining" : "mark-shipped"/);
});

test("both receipt variants show only the order number in the visible header and omit row balance text", () => {
  assert.match(receive, /group\.orderIdLabel \|\| "Order"\}<span className="oh-receive-sr"> Receive components<\/span>/);
  assert.doesNotMatch(receive, /oh-preparation-heading|oh-receive-description|aria-describedby|balance=|previewReceived|previewRemaining/);
  assert.doesNotMatch(shared, /oh-preparation-balance/);
  assert.match(receive, /limitLabel="Available"/);
  assert.match(receive, /inputLabel="Received"/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("Accounts and Warehouse omit the standalone refresh button, but tab reload, pagination, retry and mutation refresh remain", () => {
  const client = read("components/orders/OrderHandoffClient.jsx");
  const css = read("public/css/order-handoff-v1.css");
  assert.doesNotMatch(client, /oh-refresh|aria-label="Refresh orders"/);
  assert.doesNotMatch(css, /\.oh-refresh/);
  assert.match(client, /refresh\(\{nextTab:key,nextQuery:query\.trim\(\)\}\)/);
  assert.match(client, /refresh\(\{cursor:next,append:true\}\)/);
  assert.match(client, /className="oh-retry" onClick=\{\(\)=>refresh\(\)\}/);
  assert.match(client, /await refresh\(\);/);
});

test("authorized approval/ready controls are in a non-shrinking footer outside the detail scroller", () => {
  const modal = read("components/orders/HandoffOrderDetail.jsx");
  const css = read("public/css/order-handoff-v1.css");
  assert.match(modal, /<div className="co-modal-scroll-region">[\s\S]*?<\/div>\s*<\/>\}\s*<\/div>\s*\{!loadingContent && \(canDecide \|\| error\) \? <footer className="oh-action-footer">/);
  const footer = modal.split('<footer className="oh-action-footer">')[1].split("</footer>")[0];
  assert.match(footer, /canDecide \? confirming && accounts \?/);
  assert.match(footer, /disabled=\{busy\} onClick=\{\(\) => onConfirm\(order\)\}/);
  assert.match(footer, /"Approve" : "Mark as Ready for Pickup"/);
  assert.match(modal, /<WarehousePreparationForm order=\{order\}/);
  assert.match(css, /padding-bottom:\s*calc\(20px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(modal, /const canDecide = !loading && canAct &&/);
  assert.match(css, /\.handoff-detail-dialog > \.oh-action-footer\s*\{[^}]*flex:\s*0 0 auto !important;/);
  assert.match(css, /\.oh-action-footer button\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /padding-bottom:\s*calc\(40px \+ env\(safe-area-inset-bottom, 0px\)\) !important/);
  assert.match(read("components/orders/OrderHandoffPage.jsx"),/order-handoff-v1\.css\?v=warehouse-preparation-v13-shared-receipt/);
});

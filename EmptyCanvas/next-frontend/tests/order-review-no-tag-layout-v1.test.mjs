import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const grouping = source("components/orders/OrderGrouping.jsx");
const modal = source("components/orders/OrdersReviewHeavyModals.jsx");
const progressive = source("components/orders/ProgressiveOrderGroups.jsx");
const css = source("components/orders/ReviewOrderLayout.module.css");

// Run the actual pure grouping implementation without needing a JSX transform.
const groupingCode = grouping.slice(grouping.indexOf("function text(value)"), grouping.indexOf("// Keep the Sort popup"));
const groupOrderItems = new Function(groupingCode.replace("export function groupOrderItems", "function groupOrderItems") + "\nreturn groupOrderItems;")();

const items = Object.freeze([
  Object.freeze({ id: 3, productName: "Zebra", productTag: "B", kitTag: "Kit 2", kitFolderName: "Folder" }),
  Object.freeze({ id: 1, productName: "Alpha", productTag: "A", kitTag: "Kit 1", kitFolderName: "Folder" }),
  Object.freeze({ id: 2, productName: "Beta", productTag: "B", kitTag: "Kit 2", kitFolderName: "Folder" }),
]);

test("No tag renders a flat list in source order, without mutating items", () => {
  const groups = groupOrderItems(items, "no-tag");
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].items.map(item => item.id), [3, 1, 2]);
  assert.notEqual(groups[0].items, items);
  assert.deepEqual(groupOrderItems([], "no-tag"), []);
  assert.deepEqual(groupOrderItems(null, "no-tag"), []);
  assert.deepEqual(groupOrderItems(items.filter(item => item.productTag === "B"), "no-tag")[0].items.map(item => item.id), [3, 2]);
});

test("Product and kit groups preserve their original names and natural order", () => {
  assert.deepEqual(groupOrderItems(items).map(group => [group.tag, group.items.map(item => item.id)]), [["A", [1]], ["B", [2, 3]]]);
  assert.deepEqual(groupOrderItems(items, "kit-tag").map(group => [group.folderName, group.tag, group.items.map(item => item.id)]), [["Folder", "Kit 1", [1]], ["Folder", "Kit 2", [2, 3]]]);
});

test("Only Orders Review opts into No tag and resets to it; tag selectors remain", () => {
  assert.match(modal, /\[sortMode, setSortMode\] = useState\("no-tag"\)/);
  assert.match(modal, /setSortMode\("no-tag"\); setComponentSearch\(""\)/);
  assert.match(modal, /<OrderSortButton value=\{sortMode\} onChange=\{setSortMode\} allowNoTag/);
  assert.match(grouping, /allowNoTag = false/);
  assert.match(grouping, /allowNoTag \? \[\{ value: "no-tag"/);
  assert.match(grouping, /title: "By products tag"/);
  assert.match(grouping, /title: "By kits tag"/);
  assert.match(grouping, /if \(mode === "no-tag"\) return null;/);
  assert.match(progressive, /<OrderGroupHeader group=\{section\} mode=\{mode\}/);
  assert.match(progressive, /section\.visibleItems\.map\(renderItem\)/);
  assert.match(modal, /onExport\(\{ \.\.\.options, sortMode \}, group, activeTab\)/);
});

test("Reason uses an isolated two-column layout and the mobile sheet reserves a bottom gap", () => {
  assert.match(modal, /className=\{layout.reason\} dir="ltr"><span>Reason<\/span><strong dir="auto">/);
  assert.match(css, /\.redesign \.reason\s*\{[\s\S]*?grid-template-columns: max-content minmax\(0, 1fr\)/);
  assert.match(css, /\.redesign \.reason > strong\s*\{[\s\S]*?overflow-wrap: anywhere/);
  assert.match(css, /padding: clamp\(76px, 7\.5vh, 108px\) 0 calc\(24px \+ env\(safe-area-inset-bottom, 0px\)\) !important/);
  assert.match(css, /height: min\(100svh, var\(--review-visible-height, 100svh\)\) !important/);
  assert.match(css, /max-height: 100% !important/);
  assert.match(modal, /\{redesigned \? approvalPanel : null\}/);
});

test("Review geometry follows the visible viewport and releases listeners when the sheet closes", () => {
  const review = modal.slice(modal.indexOf("function ReviewDetailsModal("), modal.indexOf("function PasswordModal("));
  const start = review.indexOf("  useLayoutEffect(() => {");
  const end = review.indexOf("  useEffect(() => {", start);
  const effect = review.slice(start, end);
  function target() {
    const listeners = new Map();
    return {
      listeners,
      addEventListener(event, fn) { listeners.set(event, fn); },
      removeEventListener(event, fn) { assert.equal(listeners.get(event), fn); listeners.delete(event); }
    };
  }
  const win = Object.assign(target(), {innerHeight: 840});
  const viewport = Object.assign(target(), {height: 795.9, offsetTop: 0});
  win.visualViewport = viewport;
  const props = new Map();
  const overlayRef = {current: {style: {setProperty: (name, value) => props.set(name, value)}}};
  // Execute the real layout effect with mock DOM/viewport APIs.
  let cleanup;
  new Function("window", "overlayRef", "group", "useLayoutEffect", effect)(win, overlayRef,
    {key: "ORD-186", orderType: "Request Products"}, callback => { cleanup = callback(); });
  assert.equal(props.get("--review-visible-height"), "795px");
  assert.equal(props.get("--review-visible-top"), "0px");
  viewport.height = 540.7;
  viewport.offsetTop = 15.4;
  viewport.listeners.get("resize")();
  assert.equal(props.get("--review-visible-height"), "540px");
  assert.equal(props.get("--review-visible-top"), "15px");
  viewport.height = 900; // Over-reported viewport must not exceed layout height.
  viewport.listeners.get("scroll")();
  assert.equal(props.get("--review-visible-height"), "840px");
  win.innerHeight = 412;
  win.listeners.get("resize")();
  assert.equal(props.get("--review-visible-height"), "412px");
  cleanup();
  assert.equal(win.listeners.size, 0);
  assert.equal(viewport.listeners.size, 0);
  win.visualViewport = undefined;
  new Function("window", "overlayRef", "group", "useLayoutEffect", effect)(
    win, overlayRef, {}, callback => {cleanup = callback();});
  assert.equal(props.get("--review-visible-height"), "412px");
  cleanup();
  assert.equal(win.listeners.size, 0);
  new Function("window", "overlayRef", "group", "useLayoutEffect", effect)(
    win, {current: null}, {}, callback => {assert.equal(callback(), undefined);});
  assert.equal(win.listeners.size, 0);
});
test("Mobile review actions stay inside the viewport, and Close moves to the upper right", () => {
  assert.match(modal, /ref=\{redesigned \? overlayRef : undefined\}/);
  assert.match(modal, /redesigned \? " " \+ layout.reviewOverlay : ""/);
  assert.match(css, /\.reviewOverlay[^{}]*\{[^}]*position: fixed !important;[^}]*inset: var\(--review-visible-top, 0px\) 0 auto !important/);
  assert.match(css, /\.reviewOverlay > \.redesign > :global\(section\[aria-label="Order approval actions"\]\)\s*\{[^}]*flex: 0 0 auto !important/);
  assert.match(modal, /className=\{redesigned \? layout.reviewClose : "co-modal-close"\} onClick=\{onClose\} aria-label="Close order details">\{redesigned \? <ClassicOrderIcon name="x" \/> : null\}/);
  assert.match(css, /\.redesign > \.reviewClose\s*\{[^}]*position: absolute !important;[^}]*min-width: 38px !important;[^}]*min-height: 38px !important/);
  assert.match(css, /@media \(max-width: 768px\)[\s\S]*?\.redesign > \.reviewClose\s*\{[^}]*top: 5px !important;[^}]*right: 10px !important/);
});

test("redesigned review omits only the Approved row badge, retaining other statuses and row actions", () => {
  const expression=modal.match(/const showItemStatus = ([^;]+);/)[1];
  const showStatus=new Function("maintenance","redesigned","legacy","itemApproval","return "+expression);
  assert.equal(showStatus(false,true,false,"approved"),false);
  assert.equal(showStatus(false,true,true,"approved"),false);
  assert.equal(showStatus(false,true,false,"rejected"),true);
  assert.equal(showStatus(false,true,true,"not-started"),true);
  assert.equal(showStatus(false,true,false,"not-started"),false);
  assert.equal(showStatus(false,false,true,"approved"),true);
  assert.equal(showStatus(true,false,false,"approved"),false);
  assert.match(modal,/\{\(!redesigned \|\| showItemStatus \|\| itemControls \|\| editing\) \? <div className="co-item-right">/);
  assert.match(modal,/\{showItemStatus \? <ApprovalPill approval=\{itemApproval\}/);
  assert.match(source("components/approvals/OrderSignPanel.jsx"),/Approved &amp; Signed/);
});

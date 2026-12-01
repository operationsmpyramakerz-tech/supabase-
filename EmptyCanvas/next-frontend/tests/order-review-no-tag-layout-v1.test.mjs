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
  assert.match(css, /--review-sheet-bottom-gap: calc\(24px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(css, /margin: 0 0 var\(--review-sheet-bottom-gap\) !important/);
  assert.match(css, /max-height: calc\(100dvh - clamp\(76px, 7\.5dvh, 108px\) - var\(--review-sheet-bottom-gap\)\) !important/);
  assert.match(modal, /\{redesigned \? approvalPanel : null\}/);
});

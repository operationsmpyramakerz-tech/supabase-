import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const client = read("components/task-management/TaskManagementClient.jsx");
const loading = read("components/task-management/TaskCalendarLoadingContent.jsx");
const add = read("components/task-management/DelegatedTaskAddDock.jsx");
const parity = read("public/css/task-management-next-parity.css");
const dock = read("public/css/task-delegated-add-dock-v1.css");
const sheets = read("public/css/task-create-sheets-v1.css");

test("all three routes render the same responsive weekly dashboard and loading layout", () => {
  assert.match(client, /CALENDAR_ONLY_VIEWS = new Set\(\["all", "my", "delegated"\]\)/);
  assert.match(client, /calendarOnly \? " tm-weekly-parity"/);
  assert.match(client, /\{!calendarOnly \? <div className="tm-agenda-layout">/);
  assert.doesNotMatch(client, /className="tm-new-ticket tm-calendar-only-create"/);
  assert.match(loading, /tm-calendar-only-loading tm-weekly-parity/);
  assert.doesNotMatch(loading, /<div className="tm-agenda-layout/);
  assert.match(parity, /@media\(min-width:761px\)\{\s*\.task-management-page\.tm-weekly-parity \.tm-mobile-dashboard\{\s*display:block/);
  for (const version of ["classic-parity-v4-weekly", "task-management-calendar-only-v1.css?v=4", "task-delegated-status-fab-v1.css?v=3"]) {
    assert.ok(client.includes(version) && loading.includes(version));
  }
});

test("authorized delegated Add uses the shared dock, with equal end rails on desktop", () => {
  assert.match(client, /\{canCreate \? <DelegatedTaskAddDock /);
  assert.doesNotMatch(add, /matchMedia\(/);
  assert.match(add, /mobile-dock-home-rail/);
  assert.match(add, /mobile-dock-pages-clip/);
  assert.match(dock, /@media \(min-width: 769px\)/);
  assert.match(dock, /grid-template-columns: var\(--desktop-dock-home-width\) minmax\(0, 1fr\) var\(--desktop-dock-home-width\)/);
  assert.match(dock, /filter: blur\(3\.5px\)/);
  assert.match(dock, /grid-template-columns: minmax\(0, 1fr\)/);
});

test("both creation-only sheets use a bottom anchored, width-limited desktop panel", () => {
  assert.match(sheets, /place-items: end center !important/);
  assert.match(sheets, /width: min\(100%, 640px\) !important/);
  assert.match(sheets, /\.tm-create-sheet > \.tm-create-sheet-scroll[\s\S]*overflow-y: auto/);
  assert.match(sheets, /\.tm-create-sheet > \.tm-create-sheet-badge[\s\S]*top: -28px/);
});

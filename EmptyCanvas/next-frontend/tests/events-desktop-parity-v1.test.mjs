import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = read("app/events-calendar/page.jsx");
const css = read("public/css/events-desktop-parity-v1.css");
const dock = read("components/events/EventsAddDock.jsx");
const dockCss = read("public/css/events-add-dock-v1.css");
const loading = read("app/events-calendar/loading.jsx");
const loadingCss = read("app/events-calendar/loading.module.css");

test("desktop events uses the phone's stacked agenda and the compact monthly skeleton", () => {
  assert.match(page, /events-desktop-parity-v1\.css\?v=1/);
  assert.match(css, /\.agenda-layout \{\s*grid-template-columns: minmax\(0,1fr\)/);
  assert.match(css, /max-width: 960px !important/);
  assert.match(loading, /length: 35/);
  assert.doesNotMatch(loading, /styles\.stats/);
  assert.match(loadingCss, /\.layout \{ display: grid; grid-template-columns: minmax\(0,1fr\)/);
  assert.doesNotMatch(loading, /styles\.add\}/);
});

test("the monthly view has a distinct selected date and an outline for today", () => {
  const monthCss = read("public/css/events-month-calendar-v1.css");
  assert.match(monthCss, /event-month-day\[aria-pressed="true"\][^\n]*background: #ed700f/);
  assert.match(monthCss, /event-month-day\[aria-current="date"\]:not\(\[aria-pressed="true"\]\)/);
});

test("the authorized event dock extends to desktop without changing the home rail or event options", () => {
  assert.doesNotMatch(dock, /matchMedia\(/);
  assert.match(page, /events-add-dock-v1\.css\?v=2/);
  assert.match(dockCss, /@media \(min-width: 769px\)/);
  assert.match(dockCss, /grid-template-columns: var\(--desktop-dock-home-width\) minmax\(0, 1fr\) var\(--desktop-dock-home-width\)/);
  assert.match(dockCss, /filter: blur\(3.5px\)/);
  assert.match(dock, /disabled=\{!canConfirm\}/);
  assert.match(dock, /choose\("confirmed"\)/);
  assert.match(dock, /choose\("pending"\)/);
});

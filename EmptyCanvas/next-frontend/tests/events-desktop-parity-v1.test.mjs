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

test("desktop events uses the phone's stacked agenda and two-column summary", () => {
  assert.match(page, /events-desktop-parity-v1\.css\?v=1/);
  assert.match(css, /\.agenda-stats \{\s*grid-template-columns: repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.agenda-layout \{\s*grid-template-columns: minmax\(0,1fr\)/);
  assert.match(css, /max-width: 960px !important/);
  assert.match(loadingCss, /\.stats \{ display: grid; grid-template-columns: repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(loadingCss, /\.layout \{ display: grid; grid-template-columns: minmax\(0,1fr\)/);
  assert.doesNotMatch(loading, /styles\.add\}/);
});

test("selected date is dark at every width, with readable labels and existing today border", () => {
  assert.match(css, /^\/\*[\s\S]*?\.agenda-day\.is-selected \{\s*background: #0b1020 !important/);
  assert.match(css, /\.agenda-day\.is-selected > strong \{\s*color: #fff !important/);
  assert.match(read("public/css/events.css"), /\.agenda-day\.is-today\.is-selected \{\s*outline: 2px solid #111214/);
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

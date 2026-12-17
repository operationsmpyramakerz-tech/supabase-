import test from "node:test";
import assert from "node:assert/strict";
import { browserThemeColor, syncBrowserThemeColor } from "../lib/browser-theme-color.mjs";

test("only the Events calendar route uses the page gray in light mode", () => {
  for (const path of ["/events-calendar", "/next/events-calendar", "/next/events-calendar/"])
    assert.equal(browserThemeColor(path, "light"), "#eff0f2");
  for (const path of [null, "/", "/next/home", "/next/events-calendar/approval", "/next/event-team", "/next/orders"])
    assert.equal(browserThemeColor(path, "light"), "#ffffff");
});

test("dark mode and route transitions preserve the normal contrast colors", () => {
  const meta = { content: "#ffffff" };
  const root = { dataset: { theme: "light" }, ownerDocument: { getElementById: () => meta } };
  syncBrowserThemeColor("/events-calendar", root);
  assert.equal(meta.content, "#eff0f2");
  root.dataset.theme = "dark";
  syncBrowserThemeColor("/events-calendar", root);
  assert.equal(meta.content, "#080b11");
  syncBrowserThemeColor("/orders", root);
  assert.equal(meta.content, "#080b11");
  root.dataset.theme = "light";
  syncBrowserThemeColor("/orders", root);
  assert.equal(meta.content, "#ffffff");
});

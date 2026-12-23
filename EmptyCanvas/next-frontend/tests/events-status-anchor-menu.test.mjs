import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const jsx = read('components/events/EventsDialogs.jsx');
const css = read('public/css/events.css');
test('execution choices are a single menu anchored above the existing update action', () => {
  assert.equal([...jsx.matchAll(/id="event-execution-status-options"/g)].length, 1);
  assert.match(jsx, /canUpdateStatus && <div className="event-status-picker-anchor"[^>]*>[\s\S]*?statusPickerOpen && <div className="event-detail-status-picker"[\s\S]*?<button ref=\{statusButton\}/);
  assert.match(css, /\.event-detail-status-picker \{\s*position: absolute; inset-inline: 0; bottom: calc\(100% - 16px\)/);
  assert.match(css, /\.event-status-picker-anchor \{\s*position: relative; flex: 1 1 0; min-width: 0/);
  assert.match(css, /\.event-detail-status-picker > \.event-status-picker-tile \{[\s\S]*?flex-direction: row !important/);
});
test('backdrop is below the anchor and outside content is inert only while open', () => {
  assert.match(css, /\.event-status-picker-backdrop \{\s*position: fixed; inset: 0; z-index: 20;[\s\S]*?backdrop-filter: blur\(6px\)/);
  assert.match(css, /\.is-status-picker-open \.event-status-picker-anchor \{\s*z-index: 21/);
  assert.match(css, /\.is-status-picker-open > \.event-detail-sheet-footer \{\s*z-index: auto !important/);
  assert.match(jsx, /className="event-detail-body" inert=\{statusPickerOpen \|\| undefined\}/);
  assert.match(jsx, /className="event-details-tools" inert=\{statusPickerOpen \|\| undefined\}/);
  assert.match(jsx, /statusPickerOpen && <div className="event-status-picker-backdrop" aria-hidden="true" onClick=\{closeStatusMenu\}/);
});
test('dismissal, keyboard focus, permissions and reduced motion remain supported', () => {
  assert.match(jsx, /const statusPickerOpen = canUpdateStatus && statusOpen/);
  assert.match(jsx, /if \(statusOpen && !canUpdateStatus\) setStatusOpen\(false\)/);
  assert.match(jsx, /statusButton.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(jsx, /e.key === "Tab" && statusOpen/);
  assert.match(jsx, /aria-expanded=\{statusPickerOpen\}/);
  assert.match(jsx, /aria-pressed=\{status === choice.value\} disabled=\{busy \|\| !choice.enabled\}/);
  assert.match(jsx, /if \(busy \|\| !choice.enabled\) return/);
  assert.match(jsx, /if \(choice.value === "cancelled"\) onRequestAction\("cancel"\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.event-detail-v2--sheet \.event-status-picker-backdrop,\s*\.event-detail-v2--sheet \.event-detail-status-picker \{ animation: none/);
});

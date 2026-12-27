import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {EVENT_COMPONENT_STYLES} from "../lib/event-components-style-ready.mjs";
const form=readFileSync(new URL("../components/events/EventComponentsDialogs.jsx",import.meta.url),"utf8");
const css=readFileSync(new URL("../public/css/event-components-compact-v1.css",import.meta.url),"utf8");
test("both modes use one bottom sheet, close control and disclosure layout",()=>{
  assert.match(form,/className="events-modal-overlay next-modal-layer event-component-form-overlay"/);
  assert.match(form,/next-event-component-form is-sheet"/);
  assert.doesNotMatch(form,/collapsed=\{creating\}|autoFocus=\{!creating\}|creating \? " event-component-add-overlay"/);
  assert.match(css,/event-component-form-overlay[\s\S]*align-items: flex-end !important/);
  assert.match(css,/is-sheet \{[\s\S]*margin: 0 !important/);
  assert.ok(EVENT_COMPONENT_STYLES.includes("/next/css/event-components-compact-v1.css?v=asset-progress-settings-20261227"));
});
test("settings are shared by Add and Edit, rental cost only for external rental",()=>{
  const start=form.indexOf('<ComponentFormSection title="Component settings"');
  assert.ok(start>form.indexOf('aria-label="Attachments"'));
  const settings=form.slice(start,form.indexOf("</ComponentFormSection>",start));
  for(const name of ["form.category","form.ownershipType","form.operatingCost","form.rentalCost"])assert.ok(settings.includes(name),name);
  assert.doesNotMatch(form,/\{!creating \? <ComponentFormSection title="Component settings"/);
  assert.match(settings,/\{external \? \(\s*<label[\s\S]*?Rental cost/);
  assert.match(form,/onInvalidCapture=\{\(event\) => \{/);
});

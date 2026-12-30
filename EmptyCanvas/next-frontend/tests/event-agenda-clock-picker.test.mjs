import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {eventClock24, eventClockParts} from "../lib/event-time-display.cjs";
const read = p => readFileSync(new URL("../"+p, import.meta.url), "utf8");

test("Agenda only replaces its native selects with two scoped clock pickers",()=>{
  const a=read("components/events/EventAgenda.jsx");
  assert.match(a,/<EventAgendaTimePicker label="From" disabled=\{busy \|\| !editable\}/);
  assert.match(a,/<EventAgendaTimePicker label="To" disabled=\{busy \|\| !editable\}/);
  assert.doesNotMatch(a,/EventTime12Input/);
  assert.match(a,/!entry.start \|\| !entry.end \|\| !\(entry.start<entry.end\)/);
  assert.match(read("components/events/EventTime12Input.jsx"),/export function EventTime12Input/);
});
test("Clock picker preserves exact minute values, AM/PM, and separate draft confirmation",()=>{
  for(let h=0;h<24;h++)for(let m=0;m<60;m++){
    const actual=String(h).padStart(2,"0")+":"+String(m).padStart(2,"0");
    const p=eventClockParts(actual);assert.equal(eventClock24(p.hour,p.minute,p.period),actual);
  }
  const source=read("components/events/EventAgendaTimePicker.jsx");
  assert.doesNotMatch(source,/<select/);
  assert.match(source,/eventClock24\(draft.hour,draft.minute,draft.period\)/);
  assert.match(source,/\(Number\(prev.minute\) \+ delta \+ 60\) % 60/);
  assert.match(source,/onClose=\{\(\) => setDraft\(null\)\}/);
  assert.match(source,/onChange\(next\);\s*setDraft\(null\)/);
});

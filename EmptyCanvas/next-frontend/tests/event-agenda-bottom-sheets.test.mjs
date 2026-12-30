import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
test("Agenda uses compact cards and reuses the overlay-anchored sheet for detail and edit",()=>{
  const a=source("components/events/EventAgenda.jsx");
  assert.match(a,/className="event-agenda-list-card" aria-haspopup="dialog"/);
  assert.match(a,/<EventStaffingSheet title=\{selectedSlot.label/);
  assert.match(a,/<EventStaffingSheet title=\{entry.id \? "Edit time slot" : "Add time slot"\}/);
  assert.doesNotMatch(a,/scrollIntoView|CoverageDay/);
  assert.match(source("components/events/EventStaffingSheet.jsx"),/createPortal\(<dialog open/);
});
test("Agenda retains permission, published locks, day limits and revision-protected mutations",()=>{
  const a=source("components/events/EventAgenda.jsx");
  assert.match(a,/canEdit && data && !data.published/);
  assert.match(a,/if \(busy \|\| !entry \|\| !editable\) return/);
  assert.match(a,/next>=from && next<=to/);
  assert.match(a,/action==="agenda-delete" \? \{id:entry.id,revision:entry.revision\}/);
  assert.match(a,/id:entry.id,revision:entry.revision,start:entry.start,end:entry.end/);
  assert.match(a,/action:"portal-unpublish"/);
  assert.match(a,/initialRef.current=null/);
});

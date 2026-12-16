import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");

test("publish preview and confirmation both use the existing staffing write authorization", () => {
  const route = read("app/api/events/[id]/staffing/route.js");
  const preview = route.indexOf('rpc("erp_event_team_publish_preview_v1"');
  const publish = route.indexOf('rpc("erp_event_team_publish_reviewed_v1"');
  for (const gate of ['"events.team.attendance_manage"', 'write && !canManage', 'if (!editable)', 'sec-fetch-site']) {
    assert.ok(route.indexOf(gate) >= 0 && route.indexOf(gate) < preview);
  }
  assert.ok(preview > 0 && publish > preview);
  assert.match(route,/p_revision: revision/);
  assert.match(route,/...publicationActions/);
  assert.doesNotMatch(route,/"portal-publish": "publish"/);
});

test("legacy review is no longer in Staffing; Agenda owns stopping legacy requests", () => {
  const jsx = read("components/events/EventStaffingPanel.jsx");
  assert.doesNotMatch(jsx,/portal-publish|portal-unpublish|EventTeamPublishReview/);
  assert.match(read("components/events/EventAgenda.jsx"),/action:"portal-unpublish"/);
  const review = read("components/events/EventTeamPublishReview.jsx");
  assert.match(review,/onClick=\{publish\}/);
  assert.match(review,/portal-publish", \{ revision: preview.revision \}/);
  assert.match(review,/disabled=\{publishing \|\| !slots.length/);
  assert.match(review,/Refresh preview/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../lib/events-data.js", import.meta.url), "utf8")
  .replace(/^import .+;\n/gm, "").replace(/^export /gm, "");
const id = "12345678-abcd-4234-8222-123456789abc";
const shortLink = "https://maps.app.goo.gl/fixture";
const fullLink = "https://www.google.com/maps/search/?api=1&query=31.2%2C29.9";
const body = { eventName: "Fixture Tech Day", eventType: "tech_day", eventStartDate: "2026-12-19T07:00:00Z", organizationName: "Fixture School" };

function fixture() {
  let row = null, inserts = 0, quotes = 0;
  const { createEventRequest, updateEventRequest } = vm.runInNewContext(source + `
    governorateTransportQuote = quote;
    ({ createEventRequest, updateEventRequest })
  `, {
    URL, process: { env: {} },
    insert: async (_table, write) => { inserts++; return (row = { id, ...write }); },
    selectById: async () => row,
    updateById: async (_table, _id, patch) => (row = { ...row, ...patch }),
    quote: async governorate => {
      quotes++;
      return { governorate, transportRate: 150, transportCost: 300, calculation: "governorate_x2" };
    },
  });
  const account = { id: "fixture-member", name: "Fixture Member" };
  return {
    create: (payload, status) => createEventRequest({ ...body, ...payload }, account, status, { basicOnly: true }),
    update: payload => updateEventRequest(id, { ...body, ...payload }, account),
    legacy: payload => createEventRequest({ ...body, ...payload }, account),
    counts: () => [inserts, quotes],
  };
}

test("pending and confirmed events can save a map link or leave it blank without a transport quote", async () => {
  const { create, counts } = fixture();
  for (const [locationUrl,status] of [[shortLink,"submitted"], [fullLink,"in_progress"], ["","submitted"]]) {
    const event = await create({ locationUrl }, status);
    assert.equal(event.locationUrl, locationUrl);
    assert.equal(event.status, status);
    assert.equal(event.transportDeferred, true);
    assert.equal(event.governorate, "");
    assert.equal(event.transportCost, 0);
  }
  assert.deepEqual(counts(), [3, 0]);
});

test("rejects non-map, unsafe and oversize URLs instead of silently losing the location", async () => {
  const { create, counts } = fixture();
  for (const locationUrl of ["https://example.test/map", "javascript:alert(1)", fullLink + "a".repeat(1000)]) {
    await assert.rejects(create({ locationUrl }), { status: 400 });
  }
  assert.deepEqual(counts(), [0, 0]);
});

test("a map-only event remains editable until its governorate is set; full logistics still validate", async () => {
  const { create, update, legacy, counts } = fixture();
  await create({ locationUrl: shortLink }, "in_progress");
  const partial = await update({ locationUrl: fullLink });
  assert.equal(partial.locationUrl, fullLink);
  assert.equal(partial.transportDeferred, true);
  assert.deepEqual(counts(), [1, 0]);
  await assert.rejects(update({ governorate: "Alexandria" }), { status: 400 });
  const planned = await update({ governorate: "Alexandria", locationUrl: fullLink, venueName: "Hall" });
  assert.equal(planned.status, "in_progress");
  assert.equal(planned.transportDeferred, false);
  assert.equal(planned.transportCost, 300);
  await assert.rejects(legacy({ locationUrl: shortLink }), { status: 400 });
  await assert.rejects(update({ locationUrl: shortLink }), { status: 400 });
  assert.deepEqual(counts(), [1, 1]);
});

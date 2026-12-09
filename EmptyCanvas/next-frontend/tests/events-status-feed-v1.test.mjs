import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { eventConfirmation } from '../lib/event-confirmation.mjs';
import { isScheduledEvent } from '../lib/event-calendar-dates.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const client = read('components/events/EventsCalendarClient.jsx');

test('compact Events retains archive and confirmation status rules without summary cards', () => {
  assert.doesNotMatch(client, /agenda-stats|agenda-summary-head/);
  assert.match(client, /const scheduled = useMemo\(\(\) => events.filter\(isScheduledEvent\)/);
  assert.match(client, /const archived = useMemo\(\(\) => events.filter\(event => event.isArchived\)/);
  assert.match(client, /onClick=\{\(\) => openEventDetails\(event\)\}/);
  const events = [
    {status: 'submitted'}, {status: 'in_progress'}, {status: 'completed'},
    {status: 'cancelled'}, {status: 'completed', isArchived: true}
  ];
  const scheduled = events.filter(isScheduledEvent);
  assert.equal(scheduled.filter(e => eventConfirmation(e.status) === 'pending').length, 1);
  assert.equal(scheduled.filter(e => eventConfirmation(e.status) === 'confirmed').length, 2);
  assert.equal(events.filter(e => e.isArchived).length, 1);
});

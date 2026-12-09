import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const client = read('components/events/EventsCalendarClient.jsx');
test('the agenda uses the persistent header search and cleans up its input listener', () => {
  assert.match(client,/querySelector\("\.classic-app-shell \.main-header \.searchbar input"\)/);
  assert.match(client,/const handle = event => setSearch\(event.target.value \|\| ""\)/);
  assert.match(client,/input\.addEventListener\("input", handle\)/);
  assert.match(client,/input\.removeEventListener\("input", handle\)/);
  assert.match(client,/\.includes\(lower\(search\)\)/);
  assert.doesNotMatch(client,/className="agenda-search"/);
  assert.match(read('components/HeaderSearch.jsx'),/dispatchEvent\(new Event\("input", \{ bubbles: true \}\)\)/);
});
test('Events reuses the Account Orders tabs and no longer offers a status filter', () => {
  assert.match(client, /ConnectedOrderStatusTabs tabs=\{tabs\} active=\{activeList\}/);
  assert.doesNotMatch(client, /AgendaStatusFilter|agenda-status-filter|filter !== "all"/);
  assert.match(client, /"Upcoming"/);
  assert.match(client, /"Past"/);
  assert.match(client, /"Archived"/);
});

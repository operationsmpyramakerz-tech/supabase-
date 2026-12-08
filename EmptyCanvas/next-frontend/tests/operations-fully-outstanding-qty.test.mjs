import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { operationsShowFullyOutstandingQuantity as show } from '../lib/operations-remaining-status.mjs';

const group = { stage: 4, hasRemaining: true, hasReceived: true, maintenance: false };
const unseen = { tab: 'all', group, stage: 3, decision: 'approved', base: 2, received: 0, delivered: 0, remaining: 2 };

test('All marks 2 → 2 when none of a component was received on a partially delivered order', () => {
  assert.equal(show(unseen), true);
  assert.equal(show({ ...unseen, stage: 4 }), true, 'receipt can mark sibling rows Arrived');
  assert.equal(show({ ...unseen, stage: 2 }), true, 'approved line still awaiting warehouse');
  assert.equal(show({ ...unseen, base: -2, remaining: -2 }), true, 'signed quantities preserved');
});

test('existing partially delivered rows, completed, rejected, archived and unapproved rows are not reclassified', () => {
  for (const line of [
    { received: 1, delivered: 1, remaining: 1 }, { received: 2, delivered: 2, remaining: 0 },
    { delivered: 2 }, { received: 2 }, { decision: 'rejected' }, { stage: 5 },
    { stage: 1, decision: 'not-started' }, { base: 0, remaining: 0 }, { remaining: -2 },
  ]) assert.equal(show({ ...unseen, ...line }), false, JSON.stringify(line));
});

test('the new treatment does not affect other tabs or non-partial/maintenance orders', () => {
  for (const tab of ['pickup', 'remaining', 'received', 'delivered', 'archive']) {
    assert.equal(show({ ...unseen, tab }), false, tab);
  }
  for (const fields of [{ stage: 3 }, { hasRemaining: false }, { hasReceived: false }, { maintenance: true }]) {
    assert.equal(show({ ...unseen, group: { ...group, ...fields } }), false, JSON.stringify(fields));
  }
});

test('the order detail uses the existing struck original and remaining markup for both cases', async () => {
  const modal = await readFile(new URL('../components/orders/OperationsOrdersHeavyModals.jsx', import.meta.url), 'utf8');
  assert.match(modal, /const fullyOutstandingInAll = operationsShowFullyOutstandingQuantity\(/);
  assert.match(modal, /const qtyMarkup = partialRemainingInAll \|\| fullyOutstandingInAll\s*\? .*sv-qty-old.*formatQuantity\(base\).*sv-qty-new.*formatQuantity\(remaining\)/);
});

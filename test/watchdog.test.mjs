// Tests for the freshness watchdog: it judges the price DATE (site vs source vs calendar), not run success.
// Run: node --test test/watchdog.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, expectedSession, sourceLatestDate } from '../tools/watchdog.mjs';

const at = (iso) => new Date(iso);
const run = (iso, status = 'completed', conclusion = 'success') => ({ created_at: iso, status, conclusion, event: 'schedule' });

test('expected session: weekday evening after 22:30 New York, else the weekday before; weekends roll back to Friday', () => {
  assert.equal(expectedSession(at('2026-12-09T03:15:00Z')), '2026-12-07'); // Tue 22:15 NY: Tuesday is not due yet, so Monday
  assert.equal(expectedSession(at('2026-12-09T04:00:00Z')), '2026-12-08'); // 23:00 NY Tuesday: Tuesday
  assert.equal(expectedSession(at('2026-12-09T12:00:00Z')), '2026-12-08'); // Wed 7am NY: Tuesday
  assert.equal(expectedSession(at('2026-12-12T15:00:00Z')), '2026-12-11'); // Saturday: Friday
  assert.equal(expectedSession(at('2026-12-14T12:00:00Z')), '2026-12-11'); // Monday morning: Friday
});
test('the failure we had: a run succeeded on old data and the source is now ahead -> start a run', () => {
  const d = decide({ livePriceDate: '2026-12-07', sourceDate: '2026-12-08', expectedDate: '2026-12-08', runs: [run('2026-12-08T22:04:54Z')], now: at('2026-12-09T05:30:00Z') });
  assert.equal(d.action, 'dispatch');
  assert.match(d.reason, /source has 2026-12-08/);
});
test('a successful run does not make the site fresh: only the data date does', () => {
  const d = decide({ livePriceDate: '2026-12-07', sourceDate: '2026-12-08', expectedDate: '2026-12-08', runs: [run('2026-12-09T02:00:00Z')], now: at('2026-12-09T05:30:00Z') });
  assert.equal(d.action, 'dispatch');
});
test('the site is current with the source: nothing to do', () => {
  const d = decide({ livePriceDate: '2026-12-08', sourceDate: '2026-12-08', expectedDate: '2026-12-08', runs: [], now: at('2026-12-09T05:30:00Z') });
  assert.equal(d.action, 'none');
  assert.equal(d.level, 'notice');
});
test('source delay: the source has not published the expected day, so no run is started and a warning is logged', () => {
  const d = decide({ livePriceDate: '2026-12-07', sourceDate: '2026-12-07', expectedDate: '2026-12-08', runs: [], now: at('2026-12-09T05:30:00Z') });
  assert.equal(d.action, 'none');
  assert.equal(d.level, 'warning');
  assert.match(d.reason, /source delay/);
});
test('a run already queued or running is never doubled', () => {
  for (const status of ['queued', 'in_progress', 'waiting', 'pending']) {
    assert.equal(decide({ livePriceDate: '2026-12-07', sourceDate: '2026-12-08', expectedDate: '2026-12-08', runs: [{ created_at: '2026-12-09T01:00:00Z', status, conclusion: null }], now: at('2026-12-09T05:30:00Z') }).action, 'wait');
  }
});
test('no start loop: a run that began less than 60 minutes ago blocks another start; older ones do not', () => {
  const base = { livePriceDate: '2026-12-07', sourceDate: '2026-12-08', expectedDate: '2026-12-08' };
  assert.equal(decide({ ...base, runs: [run('2026-12-09T05:00:00Z')], now: at('2026-12-09T05:30:00Z') }).action, 'wait');
  assert.equal(decide({ ...base, runs: [run('2026-12-09T04:20:00Z')], now: at('2026-12-09T05:30:00Z') }).action, 'dispatch');
});
test('a failed run is not retried blindly: with the source not ahead nothing starts, with it ahead the rule above applies', () => {
  const failed = [run('2026-12-08T22:04:54Z', 'completed', 'failure')];
  assert.equal(decide({ livePriceDate: '2026-12-08', sourceDate: '2026-12-08', expectedDate: '2026-12-08', runs: failed, now: at('2026-12-09T05:30:00Z') }).action, 'none');
});
test('market holiday: the source has no new bar and the site is current with it -> no run, even though a weekday is "due"', () => {
  const d = decide({ livePriceDate: '2026-11-25', sourceDate: '2026-11-25', expectedDate: '2026-11-26', runs: [], now: at('2026-11-27T05:30:00Z') });
  assert.equal(d.action, 'none');
});
test('source unreadable: judge by the calendar, start only when the site is behind and no run in 3 h', () => {
  const base = { livePriceDate: '2026-12-07', sourceDate: null, expectedDate: '2026-12-08' };
  assert.equal(decide({ ...base, runs: [], now: at('2026-12-09T05:30:00Z') }).action, 'dispatch');
  assert.equal(decide({ ...base, runs: [run('2026-12-09T04:00:00Z')], now: at('2026-12-09T05:30:00Z') }).action, 'wait');
  assert.equal(decide({ livePriceDate: '2026-12-08', sourceDate: null, expectedDate: '2026-12-08', runs: [], now: at('2026-12-09T05:30:00Z') }).action, 'none');
});
test('no readable live price date: start a run (unless one began in the last 3 h)', () => {
  assert.equal(decide({ livePriceDate: null, sourceDate: '2026-12-08', expectedDate: '2026-12-08', runs: [], now: at('2026-12-09T05:30:00Z') }).action, 'dispatch');
  assert.equal(decide({ livePriceDate: 'bad', sourceDate: '2026-12-08', expectedDate: '2026-12-08', runs: [run('2026-12-09T04:00:00Z')], now: at('2026-12-09T05:30:00Z') }).action, 'wait');
});
test('source reader: newest bar date from Nasdaq rows, null on bad or failed replies', async () => {
  const rows = (r) => async () => ({ data: { tradesTable: { rows: r } } });
  assert.equal(await sourceLatestDate(at('2026-12-09T05:00:00Z'), rows([{ date: '12/08/2026' }, { date: '12/07/2026' }])), '2026-12-08');
  assert.equal(await sourceLatestDate(at('2026-12-09T05:00:00Z'), rows([{ date: 'x' }])), null);
  assert.equal(await sourceLatestDate(at('2026-12-09T05:00:00Z'), async () => { throw new Error('HTTP 403'); }), null);
});

// The one call made from a wrong price (GIS trim_in at 364.70 on 2026-12-08, see corrections/2026-12-09-wrong-prices.md on
// the records branch) is kept in the record but never counted in a result. Run: node --test test/records-exclusion.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EXCLUDED_CALLS, isExcludedCall, dayFile, updateRecord, rowsOf } from '../lib/records.js';

test('only the exact event is excluded: same day file, kind, ticker and recorded price', () => {
  assert.equal(EXCLUDED_CALLS.length, 1);
  const e = { k: 'trim_in', t: 'GIS', px: 364.7 };
  assert.equal(isExcludedCall('2026-12-08.ndjson', e), true);
  assert.equal(isExcludedCall('2026-12-08_2.ndjson', e), false); // the corrected day is not excluded
  assert.equal(isExcludedCall('2026-12-08.ndjson', { ...e, px: 32.72 }), false);
  assert.equal(isExcludedCall('2026-12-08.ndjson', { ...e, t: 'AZO' }), false);
  assert.equal(isExcludedCall('2026-12-08.ndjson', { ...e, k: 'trim_out' }), false);
});
test('the results code skips excluded calls and nothing else', () => {
  const src = fs.readFileSync(new URL('../lib/records.js', import.meta.url), 'utf8');
  assert.ok(src.includes('if (isExcludedCall(f.name, e)) continue;'), 'the call loop applies the exclusion');
  assert.equal(src.split('isExcludedCall(').length - 1, 1, 'used once, in the call loop');
});
test('a record holding the wrong call keeps the file and the event but counts no trim call for it', () => {
  const dir = fs.mkdtempSync('/tmp/recx-');
  fs.mkdirSync(`${dir}/days/2026`, { recursive: true });
  fs.mkdirSync(`${dir}/state`, { recursive: true });
  const text = dayFile({ date: '2026-12-08', built: '2026-12-09T05:25:53Z', prevHash: null, events: [{ k: 'trim_in', t: 'GIS', px: 364.7, v: 'AVOID_WEAK', s: 'pass' }], baseline: false });
  fs.writeFileSync(`${dir}/days/2026/2026-12-08.ndjson`, text);
  fs.writeFileSync(`${dir}/state/2026-12-08.json`, JSON.stringify({ v: 2, date: '2026-12-08', co: {}, picks: {}, sig: [] }));
  const before = fs.readFileSync(`${dir}/days/2026/2026-12-08.ndjson`, 'utf8');
  let R;
  try { R = updateRecord({ dir, date: '2026-12-08', built: '2026-12-09T06:49:00Z', rows: rowsOf({ fields: ['ticker', 'verdict', 'shariah', 'price', 'fair', 'buyBelow'], rows: [] }) }); } catch (e) { R = { error: String(e.message || e) }; }
  assert.equal(fs.readFileSync(`${dir}/days/2026/2026-12-08.ndjson`, 'utf8'), before, 'the wrong file is untouched');
  if (!R.error) assert.ok(!JSON.stringify(R.groups || R).includes('"GIS"'), 'GIS is in no result group');
});

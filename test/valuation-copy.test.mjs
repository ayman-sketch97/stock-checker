import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dcf } from '../lib/engine.js';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const a = html.indexOf('// ---- dcf copy (start)');
const b = html.indexOf('// ---- dcf copy (end)');
const copy = new Function(html.slice(a, b) + '\nreturn dcfCopy;')();
test('the page copy of the cash-flow model equals lib/engine.js dcf', () => {
  let n = 0;
  for (const revenue0 of [1e9, 4.8e11]) for (const margin of [0.05, 0.25]) for (const g1 of [-0.03, 0.06, 0.2]) for (const r of [0.07, 0.09, 0.11]) {
    const p = { revenue0, margin, g1, r, gT: 0.025, netCash: 3e9, shares: 1.5e9 };
    assert.deepEqual(copy(p), dcf(p)); n++;
  }
  assert.ok(n > 30);
});

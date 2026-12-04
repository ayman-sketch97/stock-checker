import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, prepare, analyzeTechnical } from '../lib/technical.js';

function series(seed, n = 420) {
  let x = 100, s = seed * 7919;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const rows = [];
  for (let d = 0; d < n; d++) {
    const o = x; x = Math.max(5, x * (1 + (rnd() - 0.47) * 0.04));
    rows.push({ date: new Date(Date.UTC(2025, 0, 1 + d)).toISOString().slice(0, 10), o, h: Math.max(o, x) * 1.01, l: Math.min(o, x) * 0.99, c: x, v: 1e6 * (0.5 + rnd() * 2) });
  }
  return rows;
}

test('a chart breakout marker appears exactly on the days the breakout setup is active', () => {
  let markers = 0, setupDays = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const rows = series(seed);
    const P = prepare(rows);
    const T = analyzeTechnical(P);
    const s = rows.length - T.chart.candles.length;
    const marked = new Set(T.chart.markers.filter((m) => m.kind === 'breakout').map((m) => m.i + s));
    for (let j = Math.max(s, 60); j < rows.length; j++) {
      const b = evaluate(P, j).setup;
      const isSetup = b.setup === 'breakout' && b.status === 'active';
      assert.equal(marked.has(j), isSetup, `seed ${seed} bar ${j}`);
      if (isSetup) setupDays++;
    }
    markers += marked.size;
  }
  assert.ok(markers > 0 && setupDays > 0, 'the test must exercise real breakouts');
});

test('every plan says whether each target is a chart resistance or the standard 2R / 3R', () => {
  let std = 0, res = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const P = prepare(series(seed));
    for (let j = 260; j < 420; j += 7) {
      const p = evaluate(P, j).setup;
      if (p.target1 === null) continue;
      assert.ok(['standard', 'resistance'].includes(p.t1Src) && ['standard', 'resistance'].includes(p.t2Src));
      if (p.t1Src === 'standard') { std++; assert.equal(p.rr1, 2); } else res++;
    }
  }
  assert.ok(std > 0 && res > 0, `both kinds must appear (standard ${std}, resistance ${res})`);
});

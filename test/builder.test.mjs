// Tests for the Portfolio Builder rules (lib/builder.js): the mix from the answers, the stock count under the
// one-stock limit, the candidate order, the sector limit, the plain-language briefs, and that the page carries the
// same rules, character for character. Run: node --test test/builder.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BUILDER_VERSION, BUILDER_BUY, BUILDER_MIN_QUALITY, builderMix, builderStockCount, builderCandidates, builderPick, builderBrief, builderPlan } from '../lib/builder.js';

const eq = assert.deepEqual;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 1e-9, `${msg || 'value'}: ${a} vs ${b}`);
const row = (t, o = {}) => ({ ticker: t, name: t + ' Inc.', sector: 'Technology', industry: 'Software', capM: 50000, price: 100, verdict: 'BUY', shariah: 'pass', quality: 70, valuation: 'Undervalued', upside: 0.2, ...o });

const ANSWERS = { horizon: 'long', drop: 'hold', focus: 'half', time: 'mid' };

test('the base mixes add up to 1 and follow the focus answer', () => {
  eq(builderMix({ ...ANSWERS, focus: 'fund' }), { fund: 0.7, stocks: 0.2, safe: 0.1, why: ['Mostly funds: the core is a halal index fund, with a small stock part around it.'] });
  const m = builderMix({ ...ANSWERS, focus: 'stocks' });
  near(m.fund + m.stocks + m.safe, 1, 'shares add up');
  eq([m.fund, m.stocks, m.safe], [0.3, 0.6, 0.1]);
  eq(builderMix(ANSWERS).stocks, 0.4);
});

test('money needed within 3 years stays out of single stocks', () => {
  const m = builderMix({ ...ANSWERS, horizon: 'short', focus: 'stocks' });
  eq(m.stocks, 0);
  near(m.safe, 0.7, 'the stock share moved to the safe part');
  assert.ok(m.why.some((t) => t.includes('within 3 years')));
});

test('saying you would sell after a 30% fall halves the stock part', () => {
  const m = builderMix({ ...ANSWERS, drop: 'sell' });
  eq(m.stocks, 0.2);
  eq(m.fund, 0.7);
  near(m.fund + m.stocks + m.safe, 1, 'shares add up');
  assert.ok(m.why.some((t) => t.includes('30% fall')));
});

test('the stock count follows the time answer and never lets equal weight break the one-stock limit', () => {
  eq(builderStockCount({ ...ANSWERS, time: 'low' }, 0.2, 0.1), 4);
  eq(builderStockCount({ ...ANSWERS, time: 'high' }, 0.2, 0.1), 8);
  eq(builderStockCount({ ...ANSWERS, time: 'mid' }, 0.6, 0.1), 6, '0.6 over 6 stocks is exactly the 10% limit');
  eq(builderStockCount({ ...ANSWERS, time: 'low' }, 0.6, 0.1), 6, 'the limit lifts the count above the time answer');
});

test('candidates are buy candidates with quality, halal only when asked, best verdict then cheapest first', () => {
  const rows = [
    row('WEAK', { verdict: 'WATCH' }),
    row('LOWQ', { quality: BUILDER_MIN_QUALITY - 1 }),
    row('NOPX', { price: null }),
    row('HARAM', { shariah: 'fail', verdict: 'BUY_STRONG', upside: 0.5 }),
    row('BB', { verdict: 'BUY', upside: 0.3 }),
    row('AA', { verdict: 'BUY_STRONG', upside: 0.1 }),
    row('CC', { verdict: 'CONTRARIAN', upside: 0.9 }),
  ];
  eq(builderCandidates(rows, true).map((r) => r.ticker), ['AA', 'BB', 'CC'], 'verdict first, then cheaper (higher fair-value upside)');
  eq(builderCandidates(rows, false).map((r) => r.ticker), ['HARAM', 'AA', 'BB', 'CC'], 'the screen never blocks the view when off');
});

test('one sector may not take more than the sector limit share of the picks', () => {
  const rows = ['A', 'B', 'C'].map((t) => row(t)).concat([row('D', { sector: 'Health' }), row('E', { sector: 'Energy' }), row('F', { sector: 'Finance' })]);
  const r = builderPick(rows, { n: 4, halalOnly: true, sectorMax: 0.4 });
  assert.equal(r.picks.length, 4);
  assert.equal(r.picks.filter((p) => p.sector === 'Technology').length, 1, 'floor(4 x 0.4) is 1');
  eq(r.skipped.map((s) => s.ticker), ['B', 'C'], 'the next Technology names are named as left out');
  assert.ok(r.skipped.every((s) => s.reason === 'sector'));
});

test('the plan caps each stock at the one-stock limit and sends the spare share to the fund core', () => {
  const rows = ['A', 'B'].map((t, i) => row(t, { sector: 'S' + i }));
  const p = builderPlan({ answers: ANSWERS, halalOnly: true, rows, buyCap: 0.1, sectorMax: 0.4 });
  eq(p.picks.length, 2);
  eq(p.perStock, 0.1, 'each stock at the limit');
  near(p.mix.stocks, 0.2, 'the stock share is what the picks hold');
  near(p.mix.fund, 0.7, 'the spare share went to the fund core');
  near(p.mix.fund + p.mix.stocks + p.mix.safe, 1, 'shares add up');
  assert.ok(p.why.some((t) => t.includes('Only 2')));
});

test('per-stock rounding never pushes the parts past 100%', () => {
  const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map((t, i) => row(t, { sector: 'S' + i }));
  const p = builderPlan({ answers: ANSWERS, halalOnly: true, rows, buyCap: 0.1, sectorMax: 0.4 });
  eq(p.picks.length, 6);
  eq(p.perStock, 0.06, '0.40 over 6 picks rounds down, not up');
  near(p.mix.stocks, 0.36, 'the stock share is six times 6%');
  near(p.mix.fund, 0.54, 'the 4 spare points went to the fund core');
  near(p.mix.fund + p.mix.stocks + p.mix.safe, 1, 'shares add up');
});

test('with no candidates the stock share goes to the fund core, said honestly', () => {
  const p = builderPlan({ answers: ANSWERS, halalOnly: true, rows: [row('X', { verdict: 'WATCH' })], buyCap: 0.1, sectorMax: 0.4 });
  eq(p.picks, []);
  near(p.mix.fund, 0.9, '0.5 + 0.4');
  assert.ok(p.why.some((t) => t.includes('No company passes every rule today')));
});

test('the brief is one plain sentence with word scales and no figures', () => {
  const t = builderBrief(row('ZZ', { capM: 300000, quality: 85, verdict: 'BUY_STRONG', valuation: 'Overvalued' }));
  assert.ok(t.startsWith('A very large Technology business (Software) with very strong business quality: one of the tool’s strongest buy candidates'));
  assert.ok(t.includes('the shares look expensive'));
  assert.ok(!/\d/.test(t), 'no figures in the brief');
  assert.ok(builderBrief(row('YY', { verdict: 'CONTRARIAN' })).includes('a possible bargain'));
  assert.ok(builderBrief(row('XX', { valuation: 'Not rated (financial firm)' })).includes('no fair-value estimate'));
});

test('the library imports nothing and the page carries exactly the same code', () => {
  const src = fs.readFileSync(new URL('../lib/builder.js', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]);
  eq(imports, []);
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const a = page.indexOf('// ---- builder.js (start)');
  const b = page.indexOf('// ---- builder.js (end)');
  assert.ok(a > 0 && b > a, 'the page has the builder.js block');
  const inPage = page.slice(page.indexOf('\n', a) + 1, b).replace(/\s+$/, '').split('\n').map((l) => l.replace(/^  /, '')).join('\n');
  const mod = src.split('\nexport {')[0].replace(/^import [^\n]*\n/gm, '').replace(/\s+$/, '');
  assert.equal(inPage, mod, 'index.html and lib/builder.js must hold the same rules, character for character');
  assert.ok(!/fetch\(|XMLHttpRequest|localStorage|document\./.test(src), 'a pure library: no network, storage or page access');
});

test('the fixed shapes are unchanged', () => {
  eq(BUILDER_VERSION, 1);
  eq([...BUILDER_BUY], ['BUY_STRONG', 'BUY', 'CONTRARIAN']);
  eq(BUILDER_MIN_QUALITY, 50);
});

// Tests for the "Ask the tool" answerer (lib/ask.js): finding the company a question names,
// the intent of a question, the shape of each answer, and that the page carries the same
// rules, character for character. Run: node --test test/ask.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ASK_VERSION, askFind, askIntent, askBest, askAnswer } from '../lib/ask.js';

const eq = assert.deepEqual;
const row = (t, o = {}) => ({ ticker: t, name: t + ' Inc.', sector: 'Technology', industry: 'Software', capM: 50000, price: 100, verdict: 'BUY', shariah: 'pass', quality: 70, valuation: 'Undervalued', upside: 0.2, ...o });
const ROWS = [
  row('AVGO', { name: 'Broadcom Inc.', verdict: 'BUY_STRONG', shariah: 'pass' }),
  row('BRK-A', { name: 'Berkshire Hathaway Inc', verdict: 'AVOID_SHARIAH', shariah: 'fail', sector: 'Finance' }),
  row('MSFT', { name: 'Microsoft Corp', verdict: 'BUY', shariah: 'pass', upside: 0.3 }),
  row('KO', { name: 'Coca Cola Co', verdict: 'CONTRARIAN', shariah: 'pass', sector: 'Consumer Staples' }),
  row('XYZW', { name: 'Acme Widgets Holding', verdict: 'WATCH', shariah: 'review' }),
];

test('an exact ticker wins, upper or lower case', () => {
  eq(askFind('what about avgo?', ROWS).row.ticker, 'AVGO');
  eq(askFind('MSFT', ROWS).row.ticker, 'MSFT');
  eq(askFind('is brk-a halal', ROWS).row.ticker, 'BRK-A');
});

test('one exact ticker is a straight answer, not a choice of one', () => {
  const f = askFind('is MSFT halal?', ROWS);
  eq(f.row.ticker, 'MSFT');
  eq(f.matches.length, 0);
  eq(askAnswer('is MSFT halal?', { rows: ROWS }).kind, 'company');
});

test('a company name is found by its words, intent words ignored', () => {
  eq(askFind('is Berkshire halal?', ROWS).row.ticker, 'BRK-A');
  eq(askFind('what is the verdict on Broadcom', ROWS).row.ticker, 'AVGO');
  eq(askFind('should I buy Coca Cola', ROWS).row.ticker, 'KO');
});

test('a name nothing matches comes back empty, and near names come back as choices', () => {
  eq(askFind('what about Globodyne', ROWS).row, null);
  const many = [row('ABC', { name: 'Alpha Builders' }), row('ABD', { name: 'Alpha Brokers' })];
  const f = askFind('Alpha', many);
  assert.ok(f.row && f.matches.length === 2, 'two equal hits are ambiguous');
});

test('the intent of a question', () => {
  eq(askIntent('is Berkshire halal?'), 'halal');
  eq(askIntent('what changed for my watchlist tonight?'), 'changes');
  eq(askIntent('any new alerts?'), 'alerts');
  eq(askIntent('what are the strongest candidates today?'), 'best');
  eq(askIntent('where should this month’s money go?'), 'portfolio');
  eq(askIntent('Broadcom'), 'standing');
});

test('today’s candidates rank strongest verdict first, then cheaper, and keep the halal code', () => {
  const best = askBest(ROWS, 5);
  eq(best.map((r) => r.ticker), ['AVGO', 'MSFT', 'KO']);
  eq(best[0].shariah, 'pass', 'the halal code travels with each item');
  assert.ok(!best.some((r) => r.verdict === 'WATCH'), 'no watch names in a buy list');
});

test('a company answer carries codes, not wording, so the page words stay single-sourced', () => {
  const a = askAnswer('is Berkshire halal?', { rows: ROWS, priceDate: '2026-11-25' });
  eq(a.kind, 'company');
  eq(a.focus, 'halal');
  eq(a.shariah, 'fail');
  eq(a.verdict, 'AVOID_SHARIAH');
  const s = askAnswer('Broadcom standing?', { rows: ROWS });
  eq(s.focus, 'standing');
  eq(s.ticker, 'AVGO');
});

test('changes, alerts, portfolio and the honest fallbacks', () => {
  eq(askAnswer('what changed tonight?', { rows: ROWS, changes: [['MSFT', ['verdict Hold → Buy']]], priceDate: '2026-11-25', watchCount: 3 }).kind, 'changes');
  eq(askAnswer('any alerts?', { rows: ROWS, alerts: [{ text: 'x' }] }).items.length, 1);
  eq(askAnswer('where should this month’s money go?', { rows: ROWS }).page, 'advisor');
  eq(askAnswer('what about Globodyne', { rows: ROWS }).kind, 'uncovered');
  eq(askAnswer('', { rows: ROWS }).kind, 'unknown', 'an empty question gets the suggestion chips');
});

test('the library imports nothing and the page carries exactly the same code', () => {
  const src = fs.readFileSync(new URL('../lib/ask.js', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]);
  eq(imports, []);
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const a = page.indexOf('// ---- ask.js (start)');
  const b = page.indexOf('// ---- ask.js (end)');
  assert.ok(a > 0 && b > a, 'the page has the ask.js block');
  const inPage = page.slice(page.indexOf('\n', a) + 1, b).replace(/\s+$/, '').split('\n').map((l) => l.replace(/^  /, '')).join('\n');
  const mod = src.split('\nexport {')[0].replace(/\s+$/, '');
  assert.equal(inPage, mod, 'index.html and lib/ask.js must hold the same rules, character for character');
  assert.ok(!/fetch\(|XMLHttpRequest|localStorage|document\./.test(src), 'a pure library: no network, storage or page access');
});

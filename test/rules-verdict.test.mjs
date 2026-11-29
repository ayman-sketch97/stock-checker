// Tests for the plain Buy / Hold / Avoid label: the rules are read out of index.html between the RULESV markers.
// Run: node --test test/rules-verdict.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const m = /\/\/ RULESV:BEGIN[^\n]*\n([\s\S]*?)\/\/ RULESV:END/.exec(html);
assert.ok(m, 'RULESV markers are in index.html');
const { VERDICT3, codeWithoutHalal, rulesVerdict } = new Function(`${m[1]}; return { VERDICT3, codeWithoutHalal, rulesVerdict };`)();

test('every engine code maps to Buy, Hold or Avoid; the rest have no verdict', () => {
  const lab = (c) => rulesVerdict({ code: c }).label;
  assert.deepEqual(['BUY_STRONG', 'BUY', 'CONTRARIAN'].map(lab), ['Buy', 'Buy', 'Buy']);
  assert.deepEqual(['LOOK', 'WATCH', 'PASS'].map(lab), ['Hold', 'Hold', 'Hold']);
  assert.deepEqual(['AVOID_WEAK', 'SPECULATIVE'].map(lab), ['Avoid', 'Avoid']);
  assert.deepEqual(['NODATA', 'FINANCIAL', 'UNRELIABLE', undefined].map(lab), ['No verdict', 'No verdict', 'No verdict', 'No verdict']);
});
test('the halal-free chain follows the engine: weak is Avoid, quality 70 plus fair price is Buy', () => {
  assert.equal(codeWithoutHalal(49, 90, 'Undervalued', 'high', 'Technology'), 'AVOID_WEAK');
  assert.equal(codeWithoutHalal(90, 39, 'Undervalued', 'high', 'Technology'), 'AVOID_WEAK');
  assert.equal(VERDICT3[codeWithoutHalal(80, 80, 'Undervalued', 'high', 'Technology')], 'Buy');
  assert.equal(VERDICT3[codeWithoutHalal(80, 80, 'Fairly valued', 'high', 'Technology')], 'Buy');
  assert.equal(VERDICT3[codeWithoutHalal(80, 80, 'Overvalued', 'high', 'Technology')], 'Hold');
  assert.equal(VERDICT3[codeWithoutHalal(60, 80, 'Undervalued', 'high', 'Technology')], 'Hold');
  assert.equal(VERDICT3[codeWithoutHalal(60, 80, 'Overvalued', 'high', 'Technology')], 'Hold');
  assert.equal(VERDICT3[codeWithoutHalal(80, 80, 'Not measurable (losing money)', 'high', 'Technology')], 'Avoid');
});
test('missing scores, bad data and financials give no verdict, never a guess', () => {
  assert.equal(VERDICT3[codeWithoutHalal(null, 80, 'Undervalued', 'high', 'x')], undefined);
  assert.equal(VERDICT3[codeWithoutHalal(80, 80, 'Undervalued', 'insufficient', 'x')], undefined);
  assert.equal(VERDICT3[codeWithoutHalal(80, 80, 'Undervalued', 'high', 'Finance')], undefined);
  assert.equal(codeWithoutHalal(79, 35, 'Not rated (financial firm)', 'high', 'Technology'), 'FINANCIAL');
});
test('a verdict always lists its rules and says it is rules-based, not a prediction', () => {
  const r = rulesVerdict({ code: 'BUY', quality: 80, health: 70, valuation: 'Undervalued', price: 80, fair: 100, buyBelow: 85, derived: true });
  assert.ok(r.rules.length >= 3);
  assert.match(r.rules.map((x) => x.text).join(' '), /20% below/);
  assert.match(r.rules.map((x) => x.text).join(' '), /halal step left out/);
  assert.equal(r.note, 'Rules-based, not a prediction.');
});

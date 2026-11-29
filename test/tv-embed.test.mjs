import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('function tvWidget('), html.indexOf('function signalsCard('));
test('TradingView chart is TradingView-hosted, never a frame built from this page', () => {
  assert.match(body, /https:\/\/s\.tradingview\.com\/widgetembed\//);
  assert.doesNotMatch(body, /\.srcdoc\s*=/);
  assert.doesNotMatch(body, /<script/);
  assert.match(body, /setAttribute\('sandbox'/);
  assert.doesNotMatch(body, /allow-top-navigation|allow-forms|allow-modals/);
});

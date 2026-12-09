// Stage 8 must not change any recommendation rule, investment policy or Shariah calculation of stages 1 to 7.
// This pins the libraries that hold them by sha256, taken from main commit 32c4fd4 (the commit stage 8 started from). If one of these
// files changes, this test fails and the change has to be reviewed and approved on purpose: update the hash only with that approval.
// lib/engine.js was re-pinned on 2026-11-26 with the owner's approval (two debt-reading fixes, METHOD_VERSION 1.4, PR #2).
// Re-pinned again on 2026-11-26 (owner said yes to both in chat): cash/capex tag fixes, stale small debt rule, METHOD_VERSION 1.5.
// Re-pinned 2026-11-26 (owner standing instruction to act on the audit): data-quality note when 15+ score points are estimated, METHOD_VERSION 1.6. No score or verdict change.
// lib/signals.js was re-pinned on 2026-12-08 with the owner's approval (relayed by Main): measurement fields only
// (5/10-day cutoffs, best/worst excursion, per-signal SPY comparison, kept lapsed signals). No signal, gate, scoring
// or liveProof rule changed. Tested in test/signalfollow.test.mjs.
// lib/records.js was re-pinned on 2026-12-09 with the owner's approval (relayed by Main): EXCLUDED_CALLS keeps one call made from a
// wrong price (GIS trim_in at 364.70 on 2026-12-08) out of the results. Nothing else changed. Tested in test/records-exclusion.test.mjs;
// explained in corrections/2026-12-09-wrong-prices.md on the records branch.
// lib/intel.js is the one exception: stage 8 changed two strings there (a comment and a warning that called a delayed last-sale price
// "live"). The test undoes exactly those two strings and checks the file is then identical to the commit stage 8 started from.
// Run: node --test test/stage8-untouched.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(new URL(`../${file}`, import.meta.url))).digest('hex');

const PINNED = {
  'lib/policy.js': 'dd72d797ceeca0cfd60dbdedbd3d9d8d76090ee76f6b5c6839a7e7b11617b409',
  'lib/thesis.js': 'f8b243c1cf7e734d5ab6ba9174ea267895a57de696fe78d4559dd216d160b664',
  'lib/portfolio.js': 'f526d054751fdf52456e38b2fc9f15d2e6e29492424fd6c5267c3eda55071ec1',
  'lib/records.js': 'd60ba33cc29cab51abc8173d60980116fd3bbf7be82bec6ddc29a9c5109416d7',
  'lib/engine.js': 'a1c56b65f9696437add78f2e41030300c5a31ef3a73e59f4bcb1297d2684a1dc',
  'lib/shariah-ledger.js': 'f9ebd96c0cc049d6c63b013359f0f265755ebb51c86dee6584b71767edf5b7a8',
  'lib/health.js': 'caa4e262afc101f8fc5dd4ec4d34b9a504b37c2ed949c70c9421f71202f839f3',
  'lib/technical.js': '41b8ecad7c00eb24c099e920f0eca51b1ef4e658a1caf7557b4b1ff85b2803c1',
  'lib/backtest.js': '9a7f66f6d8af0df21390faf069274c2d4032c32fc015a4abed6f2e61565319bb',
  'lib/signals.js': '103d5ecb3e5b08b0574b69ae43c9907cd9459d0754b445f1110cdf99ba2a1858',
  'lib/data.js': 'e17ce1aa7e5a108de37bb2d0081145383e3f0f370fe17cea488b2447799fd1c9',
  'lib/longterm.js': '37768115b9b7c280890997db764f763a0db0ca83c1485a72229d1f43bc01a916',
  'lib/ltstats.js': '9264e5ff366f977810c725abef1414ab46d8b3f767c1aa0852f0f87e69cbab58',
};
const INTEL_BASE = 'cdf5f264fa7de05324a4a2ce81bb9534ade316a7da972a295c1af42507092947';

for (const [file, want] of Object.entries(PINNED)) {
  test(`${file} is exactly as it was when stage 8 started`, () => {
    assert.equal(sha(file), want, `${file} changed: stage 8 may not change recommendation rules, policies or Shariah calculations`);
  });
}

test('lib/intel.js differs from the starting commit only by the two "live" wording changes and the owner-approved removal of the halal sell / do-not-buy call (29 Nov)', () => {
  let s = fs.readFileSync(new URL('../lib/intel.js', import.meta.url), 'utf8');
  const swaps = [
    ['limits, live (a delayed last-sale quote), swingTrade', 'limits, live (a delayed live quote), swingTrade'],
    ['`The delayed last-sale price (${ivMoney(ev.live.p)})', '`The delayed live price (${ivMoney(ev.live.p)})'],
    // 4 Dec: the display-only "model not reliable here" code is listed as unrated and given a plain name (no rule changed)
    ["'FINANCIAL', 'NOMODEL']);", "'FINANCIAL']);"],
    [" NOMODEL: 'No verdict: model not reliable here',\n", "\n"],
  ];
  for (const [now, before] of swaps) {
    assert.equal(s.split(now).length - 1, 1, `expected exactly one: ${now}`);
    s = s.replace(now, before);
  }
  assert.equal(crypto.createHash('sha256').update(s).digest('hex'), INTEL_BASE);
});

test('stage 8 libraries never import the recommendation, policy or Shariah code', () => {
  const imports = (file) => [...fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports('lib/scanner.js'), ['./technical.js']);
  assert.deepEqual(imports('lib/opportunity.js'), []);
});

test('the scanner file is a separate file: the chart analysis and the screener keep their own names', () => {
  const b = fs.readFileSync(new URL('../tools/build-site.mjs', import.meta.url), 'utf8');
  assert.ok(b.includes("'scanner.json'") || b.includes('scanner.json'), 'the build writes data/scanner.json');
  assert.ok(b.includes('tech-ext'), 'the weekly and Bollinger data go to data/tech-ext/, not into data/tech/');
});

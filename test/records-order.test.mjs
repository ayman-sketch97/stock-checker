// Same-day record files are ordered by number (_2 before _10), and the one known link (29 Nov 2026) is the only one accepted.
// Run: node --test test/records-order.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { byDayName, dayName, verifyChain, KNOWN_LINKS } from '../lib/records.js';

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const mk = (names) => { let prev = null; return names.map((name) => { const text = JSON.stringify({ v: 2, date: name.slice(0, 10), prev, n: 0 }) + '\n'; prev = sha(text); return { name, text }; }); };

test('twelve files for one day sort by number, not as text', () => {
  const names = [dayName('2026-11-25'), ...Array.from({ length: 11 }, (_, i) => dayName('2026-11-25', i + 2))];
  const shuffled = [...names].reverse();
  assert.deepEqual(shuffled.sort(byDayName), names);
  assert.deepEqual(['2026-11-26.ndjson', '2026-11-25_10.ndjson', '2026-11-25.ndjson', '2026-11-25_2.json'].sort(byDayName), ['2026-11-25.ndjson', '2026-11-25_2.json', '2026-11-25_10.ndjson', '2026-11-26.ndjson']);
});
test('a chain of twelve same-day files verifies in numeric order and fails when one link is wrong', () => {
  const names = [dayName('2026-11-25'), ...Array.from({ length: 11 }, (_, i) => dayName('2026-11-25', i + 2))];
  const files = mk(names);
  assert.equal(verifyChain(files).ok, true);
  const broken = files.map((f) => ({ ...f }));
  broken[10] = { name: broken[10].name, text: JSON.stringify({ v: 2, date: '2026-11-25', prev: sha(files[8].text), n: 0 }) + '\n' };
  const r = verifyChain(broken);
  assert.equal(r.ok, false);
  assert.equal(r.at, names[10]);
});
test('only the named file with the named hash is a known link; everything else still breaks the chain', () => {
  assert.deepEqual(Object.keys(KNOWN_LINKS), ['2026-11-25_11.ndjson']);
  const names = [dayName('2026-11-25'), ...Array.from({ length: 9 }, (_, i) => dayName('2026-11-25', i + 2))];
  const files = mk(names);
  const nineHash = sha(files[8].text);
  const tenth = files[9];
  const text11 = JSON.stringify({ v: 2, date: '2026-11-25', prev: nineHash, n: 1 }) + '\n';
  const real = KNOWN_LINKS['2026-11-25_11.ndjson'];
  KNOWN_LINKS['2026-11-25_11.ndjson'] = nineHash; // this test's own files have their own hashes
  const k = verifyChain([...files, { name: '2026-11-25_11.ndjson', text: text11 }]);
  assert.equal(k.ok, true);
  assert.deepEqual(k.known, ['2026-11-25_11.ndjson']);
  // the same shape under another name, or with another hash, is not accepted
  assert.equal(verifyChain([...files, { name: dayName('2026-11-25', 12), text: text11 }]).ok, false);
  void tenth;
  KNOWN_LINKS['2026-11-25_11.ndjson'] = real;
  assert.equal(verifyChain([...files, { name: '2026-11-25_11.ndjson', text: text11 }]).ok, false, 'with another hash the link is not known');
  KNOWN_LINKS['2026-11-25_11.ndjson'] = nineHash;
  // a file after the known link must link to it, not to the one before
  const after = JSON.stringify({ v: 2, date: '2026-11-25', prev: sha(text11), n: 0 }) + '\n';
  assert.equal(verifyChain([...files, { name: '2026-11-25_11.ndjson', text: text11 }, { name: '2026-11-25_12.ndjson', text: after }]).ok, true);
  assert.equal(verifyChain([...files, { name: '2026-11-25_11.ndjson', text: text11 }, { name: '2026-11-25_12.ndjson', text: JSON.stringify({ v: 2, date: '2026-11-25', prev: sha(files[9].text), n: 0 }) + '\n' }]).ok, false);
  KNOWN_LINKS['2026-11-25_11.ndjson'] = real;
});

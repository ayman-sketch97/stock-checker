// Same-day record files are ordered by number (_2 before _10), and the one known link (29 Nov 2026) is the only one accepted.
// Run: node --test test/records-order.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { byDayName, dayName, verifyChain, listDays, KNOWN_LINKS, KNOWN_FILES } from '../lib/records.js';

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
test('exactly three known links (29 Nov 2026), each pinned to a file hash', () => {
  assert.deepEqual(Object.keys(KNOWN_LINKS), ['2026-11-25_11.ndjson', '2026-11-25_12.ndjson', '2026-11-25_13.ndjson']);
  assert.deepEqual(Object.keys(KNOWN_FILES), Object.keys(KNOWN_LINKS));
  for (const h of [...Object.values(KNOWN_LINKS), ...Object.values(KNOWN_FILES)]) assert.match(h, /^[0-9a-f]{64}$/);
});
test('a known link needs the exact wrong link and the exact file hash; any other break or edit still fails', () => {
  const names = [dayName('2026-11-25'), ...Array.from({ length: 9 }, (_, i) => dayName('2026-11-25', i + 2))];
  const files = mk(names);
  const nineHash = sha(files[8].text);
  const saved = { l: { ...KNOWN_LINKS }, f: { ...KNOWN_FILES } };
  const n11 = '2026-11-25_11.ndjson', n12 = '2026-11-25_12.ndjson', n13 = '2026-11-25_13.ndjson';
  const body = (prev, n) => JSON.stringify({ v: 2, date: '2026-11-25', prev, n }) + '\n';
  const t11 = body(nineHash, 1), t12 = body(nineHash, 2), t13 = body(nineHash, 3);
  try {
    for (const k of Object.keys(KNOWN_LINKS)) { KNOWN_LINKS[k] = nineHash; }
    KNOWN_FILES[n11] = sha(t11); KNOWN_FILES[n12] = sha(t12); KNOWN_FILES[n13] = sha(t13);
    const good = [...files, { name: n11, text: t11 }, { name: n12, text: t12 }, { name: n13, text: t13 }];
    const r = verifyChain(good);
    assert.equal(r.ok, true);
    assert.deepEqual(r.known, [n11, n12, n13]);
    // a later file that links correctly to the known one is fine
    const t14 = body(sha(t13), 4);
    assert.equal(verifyChain([...good, { name: '2026-11-25_14.ndjson', text: t14 }]).ok, true);
    // an altered known file (same wrong link, one more event) is not accepted: the banner goes red at that file
    const altered = good.map((f) => (f.name === n12 ? { name: n12, text: body(nineHash, 2) + '{"x":1}\n' } : f));
    const a = verifyChain(altered);
    assert.deepEqual([a.ok, a.at], [false, n12]);
    // a different wrong link at a known file is not accepted
    const other = good.map((f) => (f.name === n13 ? { name: n13, text: body(sha(files[3].text), 3) } : f));
    const o = verifyChain(other);
    assert.deepEqual([o.ok, o.at], [false, n13]);
    // the same shape under another name is not accepted
    assert.equal(verifyChain([...files, { name: '2026-11-25_14.ndjson', text: t11 }]).ok, false);
    // a file after a known link that links past it is not accepted
    assert.equal(verifyChain([...good, { name: '2026-11-25_14.ndjson', text: body(nineHash, 4) }]).ok, false);
  } finally {
    Object.assign(KNOWN_LINKS, saved.l); Object.assign(KNOWN_FILES, saved.f);
  }
});
test('with the real pins and no matching file, the chain still breaks (nothing is accepted by name alone)', () => {
  const names = [dayName('2026-11-25'), ...Array.from({ length: 9 }, (_, i) => dayName('2026-11-25', i + 2))];
  const files = mk(names);
  const t = JSON.stringify({ v: 2, date: '2026-11-25', prev: KNOWN_LINKS['2026-11-25_11.ndjson'], n: 1 }) + '\n';
  assert.equal(verifyChain([...files, { name: '2026-11-25_11.ndjson', text: t }]).ok, false);
});
test('writer guard: the newest file the writer sees is the highest number, never a text-sort neighbour', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-'));
  fs.mkdirSync(path.join(dir, 'days', '2026'), { recursive: true });
  const names = [dayName('2026-11-25'), ...Array.from({ length: 13 }, (_, i) => dayName('2026-11-25', i + 2))];
  for (const n of [...names].reverse()) fs.writeFileSync(path.join(dir, 'days', '2026', n), '{}\n');
  assert.deepEqual(listDays(dir).map((f) => f.name), names);
  assert.equal(listDays(dir).at(-1).name, '2026-11-25_14.ndjson');
});
test('writer guard: no file listing in lib/records.js or tools/ sorts day or state names as plain text', () => {
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
  const files = ['lib/records.js', ...fs.readdirSync(path.join(root, 'tools')).filter((n) => n.endsWith('.mjs')).map((n) => `tools/${n}`)];
  for (const f of files) {
    const lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n');
    lines.forEach((l, i) => {
      if (/^\s*\/\//.test(l)) return;
      if (/readdirSync/.test(l) && /(\.ndjson|days|stateDir)/.test(l) && /\.sort\(\)/.test(l)) assert.fail(`${f}:${i + 1} sorts record file names as text: use byDayName`);
    });
  }
  const src = fs.readFileSync(path.join(root, 'lib/records.js'), 'utf8');
  assert.match(src, /files\.sort\(\(a, b\) => byDayName\(a\.name, b\.name\)\)/, 'listDays orders by byDayName');
});

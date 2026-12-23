// Release only the approved Stock Checker HTML patch. No provider libraries or rebuild commands.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { checkSite } from './check-site.mjs';
import { createRestorePoint, hashesOf, verifyRestorePoint } from './restore-point.mjs';

const WEB = 'https://ayman-sketch97.github.io/stock-checker/';
const SENTINELS = ['index.html', 'data/health.json', 'data/screen.json', 'data/scanner.json', 'data/signals.json', 'data/record-summary.json'];
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hashRe = /^[0-9a-f]{64}$/;
const shaRe = /^[0-9a-f]{40}$/;

export function checkOnlyIndexChanged(before, after, oldHtml, newHtml) {
  assert.match(oldHtml, hashRe);
  assert.match(newHtml, hashRe);
  assert.notEqual(oldHtml, newHtml);
  const previous = hashesOf(before), next = hashesOf(after);
  assert.deepEqual(Object.keys(previous).sort(), Object.keys(next).sort(), 'The site file list changed');
  assert.equal(previous['index.html'], oldHtml, 'Baseline HTML is not the approved release');
  assert.equal(next['index.html'], newHtml, 'New HTML is not the tested patch');
  assert.deepEqual(Object.keys(previous).filter(rel => previous[rel] !== next[rel]), ['index.html'], 'Non-HTML content changed');
  for (const rel of SENTINELS) assert.match(previous[rel] || '', hashRe, `Missing ${rel}`);
}

export async function verifyExactSite(root, { fetchImpl = fetch } = {}) {
  const stamp = `?surface-check=${Date.now()}`;
  const checks = await Promise.all(SENTINELS.map(async rel => {
    const r = await fetchImpl(WEB + (rel === 'index.html' ? '' : rel) + stamp, { redirect: 'error', signal: AbortSignal.timeout(25000), headers: { 'cache-control': 'no-cache' } });
    if (!r.ok) return `${rel} replied ${r.status}`;
    if (sha(Buffer.from(await r.arrayBuffer())) !== sha(fs.readFileSync(path.join(root, rel)))) return `${rel} does not match expected bytes`;
    return null;
  }));
  const errors = checks.filter(Boolean);
  if (errors.length) throw new Error(errors.join('; '));
}

export async function assertPaused({ fetchImpl = fetch, token = process.env.GITHUB_TOKEN } = {}) {
  assert.ok(token, 'GitHub Actions status requires a read token');
  const api = 'https://api.github.com/repos/ayman-sketch97/stock-checker/actions';
  const get = async (suffix) => {
    const r = await fetchImpl(api + suffix, { redirect: 'error', signal: AbortSignal.timeout(25000), headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } });
    assert.ok(r.ok, `GitHub Actions status replied ${r.status}`);
    return r.json();
  };
  const { workflows, total_count: count } = await get('/workflows?per_page=100');
  assert.ok(Array.isArray(workflows) && workflows.length === count, 'Could not enumerate all repository workflows');
  await Promise.all(['quotes.yml', 'update-site.yml', 'watchdog.yml', 'lt-backtest.yml'].map(async file => {
    const matches = workflows.filter(w => w.path === `.github/workflows/${file}`);
    assert.equal(matches.length, 1, `${file} is missing or ambiguous`);
    const w = matches[0];
    assert.equal(w.state, 'disabled_manually', `${file} is not manually paused`);
    assert.ok(Number.isSafeInteger(w.id), `${file} has no valid workflow ID`);
    const { workflow_runs: runs } = await get(`/workflows/${w.id}/runs?per_page=30`);
    assert.ok(Array.isArray(runs) && runs.every(r => r.status === 'completed'), `${file} has a queued or running job`);
  }));
}

async function cli() {
  const [cmd, a, b, commit, oldHtml, newHtml] = process.argv.slice(2);
  if (cmd === 'assert-paused') {
    await assertPaused();
    console.log('All four data workflows remain manually disabled; no queued or running job found.');
  } else if (cmd === 'prepare') {
    assert.match(commit, shaRe);
    const check = await verifyRestorePoint(a, { commit, digest: process.env.ROLLBACK_DIGEST });
    assert.ok(check.ok, check.problems.join('; '));
    checkOnlyIndexChanged(path.join(a, 'site'), b, oldHtml, newHtml);
    const pins = JSON.parse(fs.readFileSync(new URL('./vendor-pins.json', import.meta.url), 'utf8'));
    const site = checkSite(b, { commit, pins });
    assert.ok(site.ok, site.problems.join('; '));
    const m = createRestorePoint(b, 'display-restore', { commit, pins, run: process.env.GITHUB_RUN_ID, source: `Pages-only display patch from ${process.env.GITHUB_SHA || 'local preview'}` });
    assert.equal(m.digest, site.digest);
    console.log(`Exactly index.html changed; ${m.files - 1} other files have identical bytes. Restore fingerprint ${m.digest}.`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `digest=${m.digest}\nfiles=${m.files}\n`);
  } else if (cmd === 'verify-live') {
    const seconds = Number(b || '0');
    assert.ok(Number.isFinite(seconds) && seconds >= 0 && seconds <= 360);
    const end = Date.now() + seconds * 1000;
    for (;;) {
      try { await verifyExactSite(a); break; }
      catch (e) {
        if (Date.now() >= end) throw e;
        console.log(`Waiting for Pages: ${e.message}`);
        await wait(12000);
      }
    }
    console.log('Verified live: exact HTML, health, screen, scanner, signals and Permanent Record summary bytes.');
  } else if (cmd === 'verify-pair') {
    assert.match(commit, shaRe);
    const rollback = await verifyRestorePoint(a, { commit, digest: process.env.ROLLBACK_DIGEST });
    const candidate = await verifyRestorePoint(b, { commit, digest: process.env.CANDIDATE_DIGEST });
    assert.ok(rollback.ok && candidate.ok, [...rollback.problems, ...candidate.problems].join('; '));
    checkOnlyIndexChanged(path.join(a, 'site'), path.join(b, 'site'), oldHtml, newHtml);
    console.log('Both artifacts match their manifests; no file other than index.html changed.');
  } else throw new Error('Expected assert-paused, prepare, verify-live, or verify-pair');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try { await cli(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}

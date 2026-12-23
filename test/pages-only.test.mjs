import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { assertPaused, checkOnlyIndexChanged, verifyExactSite } from '../tools/pages-only.mjs';
import { composeDisplayEntry, appendEntry, restorePointsFor, verifyLedger } from '../tools/deploy-log.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const refs = ['data/health.json','data/screen.json','data/scanner.json','data/signals.json','data/record-summary.json'];
function sites(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'display-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const before = path.join(temp, 'old'), after = path.join(temp, 'new');
  fs.mkdirSync(path.join(before, 'data'), { recursive: true });
  for (const f of refs) fs.writeFileSync(path.join(before, f), JSON.stringify({file: f}));
  fs.writeFileSync(path.join(before, 'index.html'), 'Old html');
  fs.cpSync(before, after, { recursive: true });
  fs.writeFileSync(path.join(after, 'index.html'), 'New html');
  return {before, after, old: sha('Old html'), new: sha('New html')};
}

test('preflight permits only the exact approved index replacement', t => {
  const s = sites(t);
  assert.doesNotThrow(() => checkOnlyIndexChanged(s.before, s.after, s.old, s.new));
  assert.throws(() => checkOnlyIndexChanged(s.before, s.after, s.old, '0'.repeat(64)), /not the tested patch/);
  fs.writeFileSync(path.join(s.after, 'data/scanner.json'), '{}');
  assert.throws(() => checkOnlyIndexChanged(s.before, s.after, s.old, s.new), /Non-HTML content changed/);
  fs.rmSync(path.join(s.after, 'data/scanner.json'));
  assert.throws(() => checkOnlyIndexChanged(s.before, s.after, s.old, s.new), /file list changed/);
});

const fromSite = (root) => async url => {
  const rel = new URL(url).pathname.replace('/stock-checker/', '') || 'index.html';
  return new Response(fs.readFileSync(path.join(root, rel)), {status: 200});
};

test('live check distinguishes unchanged, deployed and rolled-back HTML even with identical data', async t => {
  const s = sites(t);
  await assert.rejects(verifyExactSite(s.after, {fetchImpl: fromSite(s.before)}), /index.html/);
  await verifyExactSite(s.after, {fetchImpl: fromSite(s.after)});
  await assert.rejects(verifyExactSite(s.before, {fetchImpl: fromSite(s.after)}), /index.html/);
  await verifyExactSite(s.before, {fetchImpl: fromSite(s.before)});
  fs.writeFileSync(path.join(s.after, 'data/signals.json'), '{}');
  await assert.rejects(verifyExactSite(s.after, {fetchImpl: fromSite(s.before)}), /data\/signals.json/);
});

const paths = ['quotes.yml','update-site.yml','watchdog.yml','lt-backtest.yml'];
const faux = ({enabled = false, queued = false, missing = false} = {}) => async (url) => {
  assert.equal(new URL(url).hostname, 'api.github.com');
  const runs = url.includes('/runs');
  const workflows = paths.slice(missing ? 1 : 0).map((p, i) => ({ id: i + 1, path: `.github/workflows/${p}`, state: enabled && i === 0 ? 'active' : 'disabled_manually' }));
  return Response.json(runs ? {workflow_runs: [{status: queued ? 'in_progress' : 'completed'}]} : {total_count: workflows.length, workflows});
};

test('pause check fails closed for active or missing workflows and in-flight jobs', async () => {
  const check = (options) => assertPaused({fetchImpl: faux(options), token: 'fixture'});
  await check({});
  await assert.rejects(check({enabled: true}), /not manually paused/);
  await assert.rejects(check({queued: true}), /queued or running/);
  await assert.rejects(check({missing: true}), /missing or ambiguous/);
});

test('publish witness is append-only, identifies the new artifact, and makes no claim it went live', t => {
  const env = {KIND:'display_candidate', DATA_COMMIT:'a'.repeat(40), SHA:'b'.repeat(40), ROLLBACK_DIGEST:'c'.repeat(64), CANDIDATE_DIGEST:'d'.repeat(64), PREVIOUS_HTML:'e'.repeat(64), CANDIDATE_HTML:'f'.repeat(64), RUN_ID:'5', ROLLBACK_RUN:'4', CANDIDATE_FILES:'7434'};
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'display-ledger-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  appendEntry(temp, {kind:'genesis'});
  const candidate = composeDisplayEntry(env);
  assert.equal(candidate.status, 'neither');
  assert.equal(candidate.record.state, 'unchanged');
  appendEntry(temp, candidate);
  const verified = composeDisplayEntry({...env, KIND:'display_result', RELEASE_RESULT:'success'});
  assert.equal(verified.status, 'not_recorded_deployed');
  assert.equal(verified.restorePoint.created, null);
  const failed = composeDisplayEntry({...env, KIND:'display_result', RELEASE_RESULT:'failure', ROLLBACK_RESULT:'success'});
  assert.equal(failed.status, 'neither');
  assert.equal(failed.live.commit, null);
  appendEntry(temp, verified);
  assert.ok(verifyLedger(temp).ok);
  assert.equal(restorePointsFor(temp, env.DATA_COMMIT)[0].digest, env.CANDIDATE_DIGEST);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {dayFile,updateRecord} from '../lib/records.js';
import {healthChecks} from '../lib/health.js';
import {runGuardedRecord} from '../lib/record-write-guard.js';

const base = {lateDays:0,marketDate:'2026-12-17',universeSize:100,sameDateNames:97,signalsReady:true};
function fixture(t,{broken=false,badCount=false,unpaired=false}={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'record-guard-')); t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'records'), day=path.join(dir,'days/2026'), state=path.join(dir,'state');
  fs.mkdirSync(day,{recursive:true}); fs.mkdirSync(state,{recursive:true});
  const dayPath=path.join(day,'2026-12-16.ndjson'); const statePath=path.join(state,'2026-12-16.json');
  const valid=dayFile({date:'2026-12-16',built:'2026-12-17T10:19:44.934Z',prevHash:broken?'bad hash':null,events:[]});
  fs.writeFileSync(dayPath,badCount?valid.replace('"n":0','"n":1'):valid);
  if (!unpaired) fs.writeFileSync(statePath,JSON.stringify({date:'2026-12-16',co:{},sig:{},picks:{}}));
  execFileSync('git',['init','-q',dir]);
  const resultPath=path.join(root,'result.json');
  const siteFixtures=['screen.json','signals.json'].map(n=>path.join(root,n));
  for(const s of siteFixtures) fs.writeFileSync(s,'{"unchanged":true}');
  return {root,dir,dayPath,statePath,resultPath,siteFixtures,recordInput:{dir,date:'2026-12-17',built:'2026-12-18T08:00:00.000Z',url:'https://example.invalid/records'}};
}
for (const [name,reason,rec,opts,fixtureOpts] of [
  ['stale despite matching dates','stale_session',{}, {lateDays:1}],
  ['unknown freshness','incomplete_inputs',{}, {lateDays:null}],
  ['regressed earlier than the last record','regressed_session',{date:'2026-12-15'},{}],
  ['US pre-close recorded as final','session_not_final',{built:'2026-12-17T14:52:13.963Z'},{}],
  ['no contemporaneous market bar','incomplete_inputs',{}, {marketDate:'2026-12-16'}],
  ['96% dated names, below the existing 97% threshold','incomplete_inputs',{}, {sameDateNames:96}],
  ['no usable signal log','incomplete_inputs',{}, {signalsReady:false}],
  ['bad chain hash','existing_chain_bad',{}, {},{broken:true}],
  ['unpaired day and state','existing_chain_bad',{}, {},{unpaired:true}],
  ['mismatched day count','existing_chain_bad',{}, {},{badCount:true}],
]) test(name,t=>{
  const f=fixture(t,fixtureOpts); const bytes=fs.readFileSync(f.dayPath);
  const r=runGuardedRecord({recordInput:{...f.recordInput,...rec},resultPath:f.resultPath,evidence:{...base,...opts},update:()=>assert.fail('record write callback ran')});
  assert.equal(r.withheld,reason); assert.deepEqual(JSON.parse(fs.readFileSync(f.resultPath)),r);
  assert.deepEqual(fs.readFileSync(f.dayPath),bytes);
  for(const s of f.siteFixtures) assert.equal(fs.readFileSync(s,'utf8'),'{"unchanged":true}');
  assert.match(execFileSync('bash',['tools/record-state.sh',f.dir,'none','true','success',f.resultPath],{encoding:'utf8',stdio:['ignore','pipe','ignore']}), /^record_state=not_run/m);
  if (reason==='existing_chain_bad') assert.equal(healthChecks({record:r}).checks.find(x=>x.id==='record').status,'bad');
});
test('fresh covered session delegates unchanged input to the existing writer',t=>{
  const f=fixture(t);
  const r=runGuardedRecord({recordInput:f.recordInput,resultPath:f.resultPath,evidence:base,update:x=>{assert.equal(x,f.recordInput);return {days:2,chain:{ok:true}};}});
  assert.deepEqual(r,{days:2,chain:{ok:true}});
});

test('eligible null baseline is passed through to the actual append-only writer on a disposable fixture',t=>{
  const f=fixture(t); fs.rmSync(f.dayPath); fs.rmSync(f.statePath);
  const input={...f.recordInput,rows:[]};
  const out=runGuardedRecord({recordInput:input,resultPath:f.resultPath,evidence:base,update:updateRecord});
  assert.equal(out.chain.ok,true); assert.equal(out.days,1);
  assert.ok(fs.existsSync(path.join(f.dir,'state/2026-12-17.json')));
  assert.ok(fs.existsSync(path.join(f.dir,'days/2026/2026-12-17.ndjson')));
});
test('a missing or malformed result cannot be called already saved',t=>{
  const f=fixture(t);
  for(const text of [null,'not json','{"skipped":"error"}']) {
    if(text) fs.writeFileSync(f.resultPath,text);
    assert.match(execFileSync('bash',['tools/record-state.sh',f.dir,'none','true','success',f.resultPath],{encoding:'utf8',stdio:['ignore','pipe','ignore']}), /^record_state=not_run/m);
  }
});

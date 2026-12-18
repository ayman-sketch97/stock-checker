// Permanent-record-only write admission. No changes to the data or rules for any other output.
import fs from 'node:fs';
import path from 'node:path';
import { listDays, pairCheck, parseDay, verifyChain } from './records.js';
import { COVERAGE_OK } from './health.js';

const ny = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const valid = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;

export function recordWriteDecision({dir, date, builtAt, lateDays, marketDate, universeSize, sameDateNames, signalsReady}) {
  const no = (reason, detail = {}) => ({allow: false, withheld: reason, ...detail});
  let days = [], states = [], chain;
  try {
    days = listDays(dir).map(f => ({name: f.name, text: fs.readFileSync(f.file, 'utf8')}));
    const sd = path.join(dir, 'state');
    states = fs.existsSync(sd) ? fs.readdirSync(sd).filter(n => n.endsWith('.json')) : [];
    chain = verifyChain(days);
    if (chain.ok) chain = pairCheck(days.map(x => x.name), states);
    if (!chain.ok) return no('existing_chain_bad', {days:days.length, chain});
    for (const f of days) {
      const {head, events} = parseDay(f.text);
      const state = JSON.parse(fs.readFileSync(path.join(sd, f.name.replace(/\.ndjson$/, '.json')), 'utf8'));
      if (head.date !== f.name.slice(0,10) || state?.date !== head.date || !valid(head.date) || head.n !== events.length || !state.co || !state.sig || !state.picks) return no('existing_chain_bad', {days:days.length, chain:{ok:false, at:f.name, why:'unreadable'}});
    }
  } catch { return no('existing_chain_bad', {days:days.length, chain:{ok:false, at:null, why:'unreadable'}}); }
  const newest = days.at(-1)?.name.slice(0,10);
  if (!valid(date) || typeof builtAt !== 'string' || !/Z$/.test(builtAt) || !Number.isFinite(Date.parse(builtAt))) return no('incomplete_inputs');
  if (newest && date < newest) return no('regressed_session');
  const p = Object.fromEntries(ny.formatToParts(new Date(builtAt)).map(x => [x.type,x.value]));
  const nyDate = `${p.year}-${p.month}-${p.day}`;
  if (date > nyDate || (date === nyDate && Number(p.hour)*60+Number(p.minute) < 990)) return no('session_not_final');
  if (!Number.isInteger(lateDays)) return no('incomplete_inputs');
  if (lateDays !== 0) return no('stale_session');
  if (marketDate !== date || !signalsReady || !Number.isInteger(universeSize) || universeSize <= 0 || !Number.isInteger(sameDateNames) || sameDateNames > universeSize || sameDateNames / universeSize < COVERAGE_OK) return no('incomplete_inputs');
  return {allow:true};
}

export function runGuardedRecord({ recordInput, resultPath, evidence, update }) {
  const result = recordWriteDecision({dir:recordInput.dir, date:recordInput.date, builtAt:recordInput.built, ...evidence});
  const {allow, ...hold} = result;
  const out = allow ? update(recordInput) : { ...hold, url:recordInput.url };
  fs.writeFileSync(resultPath, JSON.stringify(out));
  return out;
}

export const reasons = {
  regressed_session: 'The input session is older than the last saved session.',
  session_not_final: 'The reported session had not cleared the close buffer when the build started.',
  stale_session: 'A completed-session update is missing.',
  incomplete_inputs: 'The dated price coverage, market bar or tracked signals could not be verified.',
};

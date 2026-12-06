// Read-only: prints the trades the Paper bot account TOOK (opens and closes) from the live signal log and screen.
// Same code as the page (lib/paperbot.js). Fetches two public files, writes nothing, touches no broker.
// Usage: node tools/paperbot-events.mjs [site-url]    Output: JSON {updated, skipped, trades:[{key,state,...}], keys:{open:[],closed:[]}}
import { pbRun } from '../lib/paperbot.js';
const SITE = (process.argv[2] || 'https://ayman-sketch97.github.io/stock-checker/').replace(/\/?$/, '/');
const get = async (p) => { const r = await fetch(SITE + p + '?t=' + Date.now()); if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); };
const [log, scr] = await Promise.all([get('data/signals.json'), get('data/screen.json')]);
const recs = log.records.map((r) => Object.fromEntries(log.fields.map((k, i) => [k, r[i]])));
const by = new Map(scr.rows.map((r) => { const o = Object.fromEntries(scr.fields.map((k, i) => [k, r[i]])); return [o.ticker, o]; }));
const R = pbRun(recs, { sectorOf: (t) => (by.get(t) || {}).sector || null, lastPx: (t) => (by.get(t) || {}).price ?? null, start: log.started, today: log.updated });
const key = (t) => `${t.ticker}|${t.fillDate}`;
const trades = R.trades.map((t) => ({ key: key(t), state: t.exitDate ? 'closed' : 'open', ticker: t.ticker, setup: t.setup, shariah: t.shariah, fillDate: t.fillDate, fillPx: t.fillPx, shares: t.shares, exitDate: t.exitDate || null, exitPx: t.exitPx ?? null, net: t.net, netR: t.netR }));
console.log(JSON.stringify({ updated: log.updated, value: R.value, skipped: R.skipped, trades, keys: { open: trades.filter((t) => t.state === 'open').map((t) => t.key), closed: trades.filter((t) => t.state === 'closed').map((t) => t.key) } }));

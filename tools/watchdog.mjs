// Freshness watchdog for the nightly site build. It judges the DATA DATE, not whether a run succeeded.
// Facts it compares: the price date the live site shows (data/health.json), the newest SPY daily bar Nasdaq
// publishes right now, and the session that should be in the data by now (New York, weekday, after 22:30).
// Rules (decide() below, tested in test/watchdog.test.mjs):
//   - an Update site run is queued or running                      -> wait
//   - the source has no newer bar than the live site               -> ok (a holiday or a source delay; a delay is logged)
//   - the source has a newer bar than the live site                -> start Update site, unless one started in the last 60 min
//   - the source could not be read and the site is behind          -> start Update site, unless one started in the last 3 h
// It never retries a failed run by itself and changes no code or data: the run it starts goes through the same
// checks, gate and live check as any other. Run: node tools/watchdog.mjs (needs GITHUB_TOKEN and GITHUB_REPOSITORY).
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const BUSY = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const MIN = 60000;

// The latest session that should be final in the data: the last weekday whose New York time has passed 22:30.
export function expectedSession(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  let d = new Date(`${p.year}-${p.month}-${p.day}T00:00:00Z`);
  if (Number(p.hour) * 60 + Number(p.minute) < 22 * 60 + 30) d = new Date(d.getTime() - 86400000);
  while ([0, 6].includes(d.getUTCDay())) d = new Date(d.getTime() - 86400000);
  return d.toISOString().slice(0, 10);
}

const dateOk = (s) => /^\d{4}-\d\d-\d\d$/.test(String(s || ''));

export function decide({ livePriceDate, sourceDate, expectedDate, runs = [], now = new Date() }) {
  const t = now.getTime();
  const started = runs.map((r) => Date.parse(r.created_at)).filter(Number.isFinite);
  const sinceLast = started.length ? (t - Math.max(...started)) / MIN : Infinity;
  if (runs.some((r) => BUSY.has(r.status))) return { action: 'wait', level: 'notice', reason: 'an Update site run is already queued or running' };
  if (!dateOk(livePriceDate)) {
    return sinceLast >= 180 ? { action: 'dispatch', level: 'warning', reason: 'the live site shows no price date' } : { action: 'wait', level: 'notice', reason: 'no live price date, but a run started less than 3 h ago' };
  }
  if (dateOk(sourceDate)) {
    if (sourceDate <= livePriceDate) {
      const late = dateOk(expectedDate) && expectedDate > livePriceDate;
      return late
        ? { action: 'none', level: 'warning', reason: `source delay: the site is at ${livePriceDate}, Nasdaq has not published ${expectedDate} yet (its newest bar is ${sourceDate}); this is a delay at the source, or a market holiday` }
        : { action: 'none', level: 'notice', reason: `fresh: the site shows ${livePriceDate}, the newest bar at the source is ${sourceDate}` };
    }
    return sinceLast >= 60
      ? { action: 'dispatch', level: 'warning', reason: `the source has ${sourceDate} but the site shows ${livePriceDate}` }
      : { action: 'wait', level: 'notice', reason: `the source has ${sourceDate}, the site ${livePriceDate}, but a run started ${Math.round(sinceLast)} min ago` };
  }
  // the source could not be read: judge by the calendar
  if (dateOk(expectedDate) && expectedDate > livePriceDate) {
    return sinceLast >= 180 ? { action: 'dispatch', level: 'warning', reason: `the source could not be read; the site shows ${livePriceDate} and ${expectedDate} is due` } : { action: 'wait', level: 'notice', reason: 'the source could not be read and a run started less than 3 h ago' };
  }
  return { action: 'none', level: 'notice', reason: `fresh by the calendar: the site shows ${livePriceDate}, ${expectedDate} is due` };
}

async function getJson(url, headers = {}, ms = 20000) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${url.split('?')[0]} -> HTTP ${r.status}`);
  return r.json();
}

// Newest SPY daily bar Nasdaq publishes (YYYY-MM-DD), or null if it cannot be read.
export async function sourceLatestDate(now = new Date(), fetchJson = getJson) {
  try {
    const from = new Date(now.getTime() - 12 * 86400000).toISOString().slice(0, 10);
    const to = now.toISOString().slice(0, 10);
    const j = await fetchJson(`https://api.nasdaq.com/api/quote/SPY/historical?assetclass=etf&fromdate=${from}&todate=${to}&limit=10`);
    const dates = (j?.data?.tradesTable?.rows || []).map((r) => /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(String(r.date || ''))).filter(Boolean).map((m) => `${m[3]}-${m[1]}-${m[2]}`);
    return dates.length ? dates.sort().pop() : null;
  } catch (e) {
    console.log('source read failed: ' + String(e.message || e).slice(0, 120));
    return null;
  }
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are needed');
  const [owner, name] = repo.split('/');
  const gh = (path, opt = {}) => fetch(`https://api.github.com/repos/${repo}${path}`, { ...opt, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', ...(opt.headers || {}) } });
  const now = new Date();
  let livePriceDate = null;
  try { livePriceDate = (await getJson(`https://${owner}.github.io/${name}/data/health.json?t=${Date.now()}`, { 'Cache-Control': 'no-cache' })).priceDate || null; } catch (e) { console.log('live health unreadable: ' + String(e.message || e).slice(0, 120)); }
  const sourceDate = await sourceLatestDate(now);
  const expectedDate = expectedSession(now);
  const rr = await gh('/actions/workflows/update-site.yml/runs?branch=main&per_page=20');
  if (!rr.ok) throw new Error('could not list Update site runs: HTTP ' + rr.status);
  const runs = ((await rr.json()).workflow_runs || []).filter((r) => r.event !== 'workflow_run');
  const d = decide({ livePriceDate, sourceDate, expectedDate, runs, now });
  console.log(JSON.stringify({ now: now.toISOString(), livePriceDate, sourceDate, expectedDate, lastRuns: runs.slice(0, 3).map((r) => `${r.created_at} ${r.event} ${r.status} ${r.conclusion}`), decision: d }));
  console.log(`::${d.level}::Watchdog: ${d.action}. ${d.reason}`);
  if (d.action === 'dispatch') {
    const x = await gh('/actions/workflows/update-site.yml/dispatches', { method: 'POST', body: JSON.stringify({ ref: 'main' }) });
    if (!x.ok) throw new Error('could not start Update site: HTTP ' + x.status);
    console.log('Update site started on main.');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error('::error::Watchdog failed: ' + String(e.message || e)); process.exit(1); });

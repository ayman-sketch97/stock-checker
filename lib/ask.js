// Ask the tool: a small rules-based answerer over the site's own data. No model, no network,
// no key: a question is matched to a known intent and answered from the screen rows, the
// watchlist changes and the alert history the page passes in. It cannot invent numbers or
// advice because it never sees anything else; what it cannot answer, it says so and offers
// the questions it can take. index.html carries the same text between the ask.js markers
// (without the export line), and test/ask.test.mjs checks they match character for character.

const ASK_VERSION = 1;

// filler words that carry no meaning for finding a company or an intent
const ASK_STOP = new Set(('the a an is are was were what whats about for my me of on in to and or today tonight now please tell show how does do did any it its this that ' +
  'standing status check look company companies stock stocks share shares price prices current currently really just some get give know think should would could can i you').split(' '));

// words that only steer the intent, never the company name
const ASK_INTENT_WORDS = new Set(('halal haram shariah sharia zoya musaffa verdict buy buying sell selling avoid hold strong strongest best top candidate candidates idea ideas pick picks changed changes change update updates new alert alerts alarm alarms month monthly money portfolio invest investing deposit plan screen screened').split(' '));

const askWords = (q) => String(q || '').toLowerCase().replace(/[^a-z0-9.\- ]/g, ' ').split(/\s+/).filter(Boolean);

const askContentWords = (q) => askWords(q).filter((w) => !ASK_STOP.has(w) && !ASK_INTENT_WORDS.has(w));

const askNameText = (r) => ' ' + String(r && r.name || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ') + ' ';

// the company the question names: an exact ticker wins; otherwise every content word must
// appear in the name. Several equal hits come back as matches so the page can ask which one.
function askFind(q, rows) {
  const ws = askContentWords(q);
  if (!ws.length) return { row: null, matches: [] };
  const up = new Set(ws.map((w) => w.toUpperCase()));
  const exact = rows.filter((r) => up.has(String(r.ticker).toUpperCase()));
  if (exact.length) return { row: exact[0], matches: exact.length > 1 ? exact : [] };
  const hits = rows.filter((r) => ws.every((w) => askNameText(r).includes(' ' + w) || askNameText(r).includes(' ' + w + 's')));
  if (!hits.length) return { row: null, matches: [] };
  hits.sort((a, b) => String(a.name).length - String(b.name).length);
  const best = hits.filter((r) => String(r.name).length <= String(hits[0].name).length + 12);
  return { row: hits[0], matches: best.length > 1 ? best.slice(0, 4) : [] };
}

const ASK_HAS = {
  halal: /\b(halal|haram|shariah|sharia|zoya|musaffa)\b/i,
  changes: /\b(changed|changes|change|tonight|update|updates|new today)\b/i,
  alerts: /\b(alerts?|alarms?)\b/i,
  best: /\b(best|top|strongest|candidates?|ideas?|picks?|buy today|what should i buy)\b/i,
  portfolio: /\b(month(ly)?s? money|monthly|deposit|this month|portfolio|rebalance|mix)\b/i,
};

function askIntent(q) {
  const s = String(q || '');
  if (ASK_HAS.halal.test(s)) return 'halal';
  if (ASK_HAS.changes.test(s)) return 'changes';
  if (ASK_HAS.alerts.test(s)) return 'alerts';
  if (ASK_HAS.best.test(s)) return 'best';
  if (ASK_HAS.portfolio.test(s)) return 'portfolio';
  return 'standing';
}

// today's candidates, ranked like the builder: strongest verdict, then cheapest against the
// tool's own fair value, then quality. Halal status is shown on each, never hidden.
const ASK_BUY = ['BUY_STRONG', 'BUY', 'CONTRARIAN'];
function askBest(rows, n) {
  const rank = (v) => ASK_BUY.indexOf(v);
  return rows.filter((r) => rank(r.verdict) >= 0)
    .sort((a, b) => (rank(a.verdict) - rank(b.verdict)) || ((b.upside || 0) - (a.upside || 0)) || ((b.quality || 0) - (a.quality || 0)))
    .slice(0, n)
    .map((r) => ({ ticker: r.ticker, name: r.name, verdict: r.verdict, shariah: r.shariah }));
}

// one answer for one question. ctx: { rows, priceDate, changes, alerts, watchCount } - only
// what the page already holds. Returns a small object the page renders with its own wording
// and tags; every text here is plain words, no figures beyond what the data itself carries.
function askAnswer(q, ctx) {
  const rows = (ctx && ctx.rows) || [];
  const intent = askIntent(q);

  if (intent === 'changes') {
    const items = (ctx && ctx.changes) || [];
    return { kind: 'changes', items, priceDate: (ctx && ctx.priceDate) || '', watchCount: (ctx && ctx.watchCount) || 0 };
  }
  if (intent === 'alerts') {
    return { kind: 'alerts', items: ((ctx && ctx.alerts) || []).slice(0, 5) };
  }
  if (intent === 'best') {
    return { kind: 'best', items: askBest(rows, 5), priceDate: (ctx && ctx.priceDate) || '' };
  }
  if (intent === 'portfolio') {
    return { kind: 'pointer', page: 'advisor', pageName: 'Portfolio' };
  }

  // halal and standing both need the company first
  const f = askFind(q, rows);
  if (f.row && (!f.matches || !f.matches.length)) {
    const r = f.row;
    return { kind: 'company', focus: intent === 'halal' ? 'halal' : 'standing', ticker: r.ticker, name: r.name, sector: r.sector || '', industry: r.industry || '', verdict: r.verdict, shariah: r.shariah, priceDate: (ctx && ctx.priceDate) || '' };
  }
  if (f.row && f.matches.length) {
    return { kind: 'which', matches: f.matches.map((r) => ({ ticker: r.ticker, name: r.name })) };
  }
  const named = askContentWords(q).join(' ');
  if (named) return { kind: 'uncovered', query: named };
  return { kind: 'unknown' };
}

export { ASK_VERSION, ASK_BUY, askWords, askContentWords, askFind, askIntent, askBest, askAnswer };

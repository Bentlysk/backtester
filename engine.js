(function (root) {
'use strict';

/* ---------- CSV ---------- */

function splitCSVLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',' || ch === ';' || ch === '\t') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

function parseTime(s) {
  if (s === '' || s == null) return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) { const n = +s; return n > 1e11 ? Math.round(n / 1000) : n; }
  let iso = s.replace(/\//g, '-');
  if (/^\d{4}-\d{2}-\d{2} \d/.test(iso)) iso = iso.replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d+)?)?$/.test(iso)) iso += (iso.length > 10 ? '' : 'T00:00:00') + 'Z';
  const t = Date.parse(iso);
  return isNaN(t) ? NaN : Math.round(t / 1000);
}

const ALIASES = { time: ['time', 'date', 'datetime', 'timestamp', 'date time', 'gmt time', 'local time'],
  open: ['open', 'o'], high: ['high', 'h'], low: ['low', 'l'], close: ['close', 'c', 'price'],
  volume: ['volume', 'vol', 'tick volume', 'tickvol', 'v'] };

function parseCSV(text, filename) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim() !== '');
  if (lines.length < 3) throw new Error('The file has fewer than 3 rows.');
  const header = splitCSVLine(lines[0]);
  const lower = header.map(h => h.toLowerCase().replace(/[<>]/g, '').trim());
  const find = key => lower.findIndex(h => ALIASES[key].includes(h));
  const idx = {}; for (const k of Object.keys(ALIASES)) idx[k] = find(k);
  for (const k of ['time', 'open', 'high', 'low', 'close'])
    if (idx[k] < 0) throw new Error('Missing a "' + k + '" column. Found: ' + header.join(', '));
  const used = new Set(Object.values(idx).filter(i => i >= 0));
  const extra = header.map((h, i) => ({ h, i })).filter(x => !used.has(x.i));
  const rows = [];
  for (let r = 1; r < lines.length; r++) {
    const f = splitCSVLine(lines[r]);
    const t = parseTime(f[idx.time]);
    const o = +f[idx.open], h = +f[idx.high], l = +f[idx.low], c = +f[idx.close];
    if (!isFinite(t) || !isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(c)) continue;
    rows.push({ t, o, h, l, c, v: idx.volume >= 0 ? (+f[idx.volume] || 0) : 0, x: extra.map(e => f[e.i] === '' ? NaN : +f[e.i]) });
  }
  if (rows.length < 3) throw new Error('Could not read enough valid rows (need time, open, high, low, close).');
  rows.sort((a, b) => a.t - b.t);
  const dedup = rows.filter((r, i) => i === 0 || r.t !== rows[i - 1].t);
  const n = dedup.length;
  const data = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n), cols: {} };
  dedup.forEach((r, i) => { data.t[i] = r.t; data.o[i] = r.o; data.h[i] = r.h; data.l[i] = r.l; data.c[i] = r.c; data.v[i] = r.v; });
  extra.forEach((e, j) => {
    const arr = new Float64Array(n); let ok = 0;
    dedup.forEach((r, i) => { arr[i] = r.x[j]; if (isFinite(r.x[j])) ok++; });
    if (ok > n * 0.5) data.cols[e.h] = arr;          // keep mostly-numeric columns only
  });
  data.barSec = detectBarSec(data.t);
  data.symbol = guessSymbol(filename || '');
  return data;
}

function detectBarSec(t) {
  const counts = {};
  for (let i = 1; i < Math.min(t.length, 2000); i++) { const d = t[i] - t[i - 1]; counts[d] = (counts[d] || 0) + 1; }
  return +Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

function guessSymbol(name) {
  const m = name.toUpperCase().match(/(EUR|GBP|USD|JPY|AUD|NZD|CAD|CHF|XAU|XAG)(EUR|GBP|USD|JPY|AUD|NZD|CAD|CHF)/);
  return m ? m[1] + m[2] : '';
}

function marketFor(symbol) {
  const s = (symbol || '').toUpperCase();
  if (s.startsWith('XAU')) return { pip: 0.1, lotSize: 100 };
  if (s.startsWith('XAG')) return { pip: 0.01, lotSize: 5000 };
  return { pip: s.endsWith('JPY') ? 0.01 : 0.0001, lotSize: 100000 };
}

/* ---------- time zones ---------- */

const offCache = new Map();
function tzOffsetMin(tz, sec) {                       // minutes to add to UTC to get local time
  const hourKey = tz + '|' + Math.floor(sec / 3600);
  if (offCache.has(hourKey)) return offCache.get(hourKey);
  const d = new Date(sec * 1000);
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(d).reduce((a, x) => (a[x.type] = x.value, a), {});
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  const off = Math.round((asUTC - d.getTime()) / 60000);
  offCache.set(hourKey, off);
  return off;
}
const hm = s => { const [a, b] = String(s || '0:0').split(':').map(Number); return (a || 0) * 60 + (b || 0); };

function localInfo(tz, sec, dayStartMin) {
  const lsec = sec + tzOffsetMin(tz, sec) * 60;
  const dayNo = Math.floor(lsec / 86400);
  const mins = Math.floor((lsec - dayNo * 86400) / 60);
  const dow = (dayNo + 4) % 7;                         // 1970-01-01 was a Thursday
  const tradeDay = Math.floor((lsec - dayStartMin * 60) / 86400);
  return { dayNo, mins, dow: (dow + 7) % 7, tradeDay };
}

/* ---------- resampling ---------- */

function resample(data, target, tz, dayStart) {
  const sec = { '1h': 3600, '4h': 14400, '1d': 86400 }[target];
  if (!sec || sec <= data.barSec) return data;
  const ds = hm(dayStart);
  const key = i => target === '1d' ? localInfo(tz, data.t[i], ds).tradeDay : Math.floor(data.t[i] / sec);
  const out = { t: [], o: [], h: [], l: [], c: [], v: [], cols: {} };
  const colNames = Object.keys(data.cols); colNames.forEach(k => out.cols[k] = []);
  let cur = null;
  for (let i = 0; i < data.t.length; i++) {
    const k = key(i);
    if (k !== cur) {
      cur = k; out.t.push(target === '1d' ? data.t[i] : k * sec); out.o.push(data.o[i]); out.h.push(data.h[i]); out.l.push(data.l[i]); out.c.push(data.c[i]); out.v.push(data.v[i]);
      colNames.forEach(n => out.cols[n].push(data.cols[n][i]));
    } else {
      const j = out.t.length - 1;
      out.h[j] = Math.max(out.h[j], data.h[i]); out.l[j] = Math.min(out.l[j], data.l[i]); out.c[j] = data.c[i]; out.v[j] += data.v[i];
      colNames.forEach(n => out.cols[n][j] = data.cols[n][i]);
    }
  }
  const r = { t: Float64Array.from(out.t), o: Float64Array.from(out.o), h: Float64Array.from(out.h), l: Float64Array.from(out.l), c: Float64Array.from(out.c), v: Float64Array.from(out.v), cols: {}, symbol: data.symbol };
  colNames.forEach(n => r.cols[n] = Float64Array.from(out.cols[n]));
  r.barSec = sec;
  return r;
}

function slice(data, fromSec, toSec) {
  let a = 0, b = data.t.length;
  if (fromSec != null) while (a < b && data.t[a] < fromSec) a++;
  if (toSec != null) while (b > a && data.t[b - 1] > toSec) b--;
  const r = { t: data.t.slice(a, b), o: data.o.slice(a, b), h: data.h.slice(a, b), l: data.l.slice(a, b), c: data.c.slice(a, b), v: data.v.slice(a, b), cols: {}, barSec: data.barSec, symbol: data.symbol };
  for (const k in data.cols) r.cols[k] = data.cols[k].slice(a, b);
  return r;
}

/* ---------- indicators ---------- */

function sma(src, p) { const n = src.length, out = new Float64Array(n).fill(NaN); let s = 0;
  for (let i = 0; i < n; i++) { s += src[i]; if (i >= p) s -= src[i - p]; if (i >= p - 1) out[i] = s / p; } return out; }
function ema(src, p) { const n = src.length, out = new Float64Array(n).fill(NaN), k = 2 / (p + 1); let s = 0;
  for (let i = 0; i < n; i++) { if (i < p) { s += src[i]; if (i === p - 1) out[i] = s / p; } else out[i] = src[i] * k + out[i - 1] * (1 - k); } return out; }
function rsi(c, p) { const n = c.length, out = new Float64Array(n).fill(NaN); let g = 0, l = 0;
  for (let i = 1; i < n; i++) { const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= p) { g += up; l += dn; if (i === p) { g /= p; l /= p; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } }
    else { g = (g * (p - 1) + up) / p; l = (l * (p - 1) + dn) / p; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } } return out; }
function atr(d, p) { const n = d.c.length, out = new Float64Array(n).fill(NaN); let a = 0;
  for (let i = 0; i < n; i++) { const tr = i === 0 ? d.h[i] - d.l[i] : Math.max(d.h[i] - d.l[i], Math.abs(d.h[i] - d.c[i - 1]), Math.abs(d.l[i] - d.c[i - 1]));
    if (i < p) { a += tr; if (i === p - 1) { a /= p; out[i] = a; } } else { a = (a * (p - 1) + tr) / p; out[i] = a; } } return out; }
function rolling(src, p, fn) { const n = src.length, out = new Float64Array(n).fill(NaN);
  for (let i = p - 1; i < n; i++) { let m = src[i]; for (let j = i - p + 1; j < i; j++) m = fn(m, src[j]); out[i] = m; } return out; }

/* ---------- context: sessions, ranges, previous day ---------- */

function buildContext(d, s) {
  const tz = s.session.tz, ds = hm(s.session.dayStart);
  const n = d.t.length, info = new Array(n);
  for (let i = 0; i < n; i++) info[i] = localInfo(tz, d.t[i], ds);
  const ranges = {};
  for (const r of (s.ranges || [])) {
    const st = hm(r.start), en = st + (+r.minutes || 0);
    const hi = new Float64Array(n).fill(NaN), lo = new Float64Array(n).fill(NaN);
    const barMin = d.barSec / 60;
    let day = null, H = -Infinity, L = Infinity, have = false;
    for (let i = 0; i < n; i++) {
      const I = info[i];
      if (I.dayNo !== day) { day = I.dayNo; H = -Infinity; L = Infinity; have = false; }
      if (I.mins >= st && I.mins + barMin <= en) { H = Math.max(H, d.h[i]); L = Math.min(L, d.l[i]); have = true; }
      if (have && I.mins + barMin >= en) { hi[i] = H; lo[i] = L; }        // usable once the window has closed
    }
    ranges[r.id] = { high: hi, low: lo, mid: hi.map((x, i) => (x + lo[i]) / 2) };
  }
  const pd = { high: new Float64Array(n).fill(NaN), low: new Float64Array(n).fill(NaN), close: new Float64Array(n).fill(NaN), open: new Float64Array(n).fill(NaN) };
  let curDay = null, cur = null, prev = null;
  for (let i = 0; i < n; i++) {
    const td = info[i].tradeDay;
    if (td !== curDay) { if (cur) prev = cur; curDay = td; cur = { open: d.o[i], high: d.h[i], low: d.l[i], close: d.c[i] }; }
    else { cur.high = Math.max(cur.high, d.h[i]); cur.low = Math.min(cur.low, d.l[i]); cur.close = d.c[i]; }
    if (prev) { pd.high[i] = prev.high; pd.low[i] = prev.low; pd.close[i] = prev.close; pd.open[i] = prev.open; }
  }
  return { info, ranges, prevDay: pd };
}

/* ---------- operands ---------- */

function makeSeries(d, ctx) {
  const cache = new Map();
  const field = f => ({ open: d.o, high: d.h, low: d.l, close: d.c })[f || 'close'] || d.c;
  return function series(op) {
    const key = JSON.stringify({ ...op, shift: 0 });
    if (cache.has(key)) return cache.get(key);
    let arr;
    switch (op.kind) {
      case 'price': arr = field(op.field); break;
      case 'value': arr = null; break;
      case 'sma': arr = sma(field(op.source), Math.max(1, op.period | 0)); break;
      case 'ema': arr = ema(field(op.source), Math.max(1, op.period | 0)); break;
      case 'rsi': arr = rsi(d.c, Math.max(2, op.period | 0)); break;
      case 'atr': arr = atr(d, Math.max(1, op.period | 0)); break;
      case 'highest': arr = rolling(field(op.field || 'high'), Math.max(1, op.period | 0), Math.max); break;
      case 'lowest': arr = rolling(field(op.field || 'low'), Math.max(1, op.period | 0), Math.min); break;
      case 'column': arr = d.cols[op.name]; if (!arr) throw new Error('The CSV has no column named "' + op.name + '".'); break;
      case 'range': { const r = ctx.ranges[op.id]; if (!r) throw new Error('No range named "' + op.id + '".'); arr = r[op.side || 'high']; break; }
      case 'prevDay': arr = ctx.prevDay[op.side || 'high']; break;
      default: throw new Error('Unknown operand "' + op.kind + '".');
    }
    cache.set(key, arr);
    return arr;
  };
}

function valueAt(series, op, i) {
  if (op.kind === 'value') return +op.value;
  const j = i - (op.shift | 0);
  if (j < 0) return NaN;
  return series(op)[j];
}

// One test of a value against another on bar i: the comparison used by conditions and flowchart branches.
function test(series, left, op, right, i, bars) {
  if (!left) return false;
  const a = valueAt(series, left, i);
  if (!isFinite(a)) return false;
  if (op === 'rising' || op === 'falling') {
    const a0 = valueAt(series, left, i - Math.max(1, bars | 0 || 1));
    return isFinite(a0) && (op === 'rising' ? a > a0 : a < a0);
  }
  if (!right) return false;
  const b = valueAt(series, right, i);
  if (!isFinite(b)) return false;
  switch (op) {
    case 'gt': return a > b; case 'lt': return a < b; case 'gte': return a >= b; case 'lte': return a <= b;
    case 'crossesAbove': case 'crossesBelow': {
      const a0 = valueAt(series, left, i - 1), b0 = valueAt(series, right, i - 1);
      if (!isFinite(a0) || !isFinite(b0)) return false;
      return op === 'crossesAbove' ? (a0 <= b0 && a > b) : (a0 >= b0 && a < b);
    }
    default: return false;
  }
}

/* ---------- flowchart spaces (format v2) ----------
   A space (shown as a "Conditions" block) holds bricks that each point at a parent ("space" for the
   top row, null when loose). An action's parent may also be a list: it fires when any of them is reached.
   indicator: holds a value; its children are branches that test that value.
   branch:    a test on the parent indicator's value (gt, crossesAbove, rising, other, ...).
   condition: an indicator and one test in one brick ("ATR rising over 3 bars").
   action:    buy, sell or close; ends the path.
   Each bar the engine follows every true branch; "other" is true when none of its sibling tests are. */
const TESTS = new Set(['branch', 'condition']);
// The bricks a brick hangs from (one parent, or several for an action).
function ups(b) { const p = b && b.parent; return Array.isArray(p) ? p : p != null ? [p] : []; }
function childMap(sp) {
  const kids = {};
  for (const [id, b] of Object.entries(sp.bricks || {})) for (const p of ups(b)) (kids[p] = kids[p] || []).push(id);
  return kids;
}
// Ids of bricks that hang off the space (directly or through other bricks); everything else is loose.
function connected(sp) {
  const kids = childMap(sp), out = new Set(), stack = (kids.space || []).slice();
  while (stack.length) { const id = stack.pop(); if (out.has(id) || !sp.bricks[id]) continue; out.add(id); stack.push(...(kids[id] || [])); }
  return out;
}
function compileSpace(sp, series, ctx) {
  const B = sp.bricks || {}, kids = childMap(sp), conn = connected(sp);
  const ids = Object.keys(B).filter(id => conn.has(id));
  const pr = sp.primary;
  let live = () => true;
  if (pr && pr.kind === 'range') { const r = ctx.ranges[pr.id]; if (!r) throw new Error('No range named "' + pr.id + '".'); live = i => isFinite(r.high[i]); }
  else if (pr && pr.kind && pr.kind !== 'value') live = i => isFinite(valueAt(series, pr, i));
  function own(id, i) {               // the brick's own test, ignoring whether its parent passed
    const b = B[id];
    if (b.type === 'branch') { const p = B[b.parent]; return !!p && p.type === 'indicator' && test(series, p.operand, b.op, b.right, i, b.bars); }
    if (b.type === 'condition') return test(series, b.operand, b.op, b.right, i, b.bars);
    return true;                      // indicators and actions pass straight through
  }
  // Which bricks did bar i reach? A brick is reached when one of its parents was and its own test is true.
  function at(i) {
    const out = { hits: [], actions: [] }; if (!live(i)) return out;
    const memo = { space: true }, mine = {};
    const ownOf = id => (id in mine ? mine[id] : (mine[id] = own(id, i)));
    const pass = id => {
      if (id in memo) return memo[id];
      const b = B[id]; if (!b) return false;
      memo[id] = false;               // guards against loops in hand-written files
      let ok = ups(b).some(pass);
      if (ok && b.type === 'other') ok = !(kids[b.parent] || []).some(k => TESTS.has(B[k].type) && ownOf(k));
      else if (ok) ok = ownOf(id);
      return (memo[id] = ok);
    };
    for (const id of ids) if (pass(id)) { out.hits.push(id); if (B[id].type === 'action') out.actions.push(id); }
    return out;
  }
  return { live, at, actionOf: id => B[id] && B[id].do };
}

// v1 (long/short condition lists) to v2 (one space). Conditions joined by "all" become a chain of
// condition bricks ending in the action; "any" puts each condition side by side, each with its own action.
function fromV1(s) {
  const e = s.entry || {}, rules = [['long', 'buy'], ['short', 'sell']].map(([k, act]) => [Object.assign({ match: 'all', conditions: [] }, e[k] || {}), act]);
  const bricks = {}; let n = 0;
  const add = b => { const id = 'b' + (++n); bricks[id] = b; return id; };
  for (const [r, act] of rules) {
    if (!r.conditions.length) continue;
    if (r.match === 'any') r.conditions.forEach(c => { const id = add({ type: 'condition', parent: 'space', operand: c.left, op: c.op, right: c.right }); add({ type: 'action', parent: id, do: act }); });
    else { let p = 'space'; r.conditions.forEach(c => { p = add({ type: 'condition', parent: p, operand: c.left, op: c.op, right: c.right }); }); add({ type: 'action', parent: p, do: act }); }
  }
  // Use an opening range as the space when every rule needs all its conditions and each one reads that range:
  // the conditions could not be true before the range closes anyway, so results stay the same.
  const uses = (c, id) => [c.left, c.right].some(o => o && o.kind === 'range' && o.id === id);
  const active = rules.filter(([r]) => r.conditions.length);
  const rg = (s.ranges || []).find(r => active.length && active.every(([x]) => x.match !== 'any' && x.conditions.some(c => uses(c, r.id))));
  return { id: 's1', title: rg ? rg.minutes + ' minute opening range' : 'Every bar', primary: rg ? { kind: 'range', id: rg.id } : null, bricks, layout: {} };
}

// Indicators always branch below: a condition brick ("ATR rising") becomes an indicator ("ATR") with one
// branch ("rising"), and the bricks under it move under the branch. Same trades. A condition with an
// "other" beside it is left alone, because "other" only looks at the tests beside it.
function splitConditions(x) {
  const B = x.bricks, kids = childMap(x);
  let n = 1; const fresh = () => { while (B['b' + n]) n++; return 'b' + n; }, made = [];
  for (const id of Object.keys(B)) {
    const b = B[id]; if (b.type !== 'condition') continue;
    const sibs = ups(b).flatMap(p => kids[p] || []);
    if (sibs.some(k => B[k] && B[k].type === 'other')) continue;
    const nb = fresh(), br = { type: 'branch', parent: id, op: b.op };
    if (b.right) br.right = b.right; if (b.bars != null) br.bars = b.bars;
    for (const k of kids[id] || []) { const c = B[k]; c.parent = Array.isArray(c.parent) ? c.parent.map(p => p === id ? nb : p) : nb; }
    b.type = 'indicator'; delete b.op; delete b.right; delete b.bars;
    B[nb] = br; made.push(id);
  }
  // Two split bricks that read the same value side by side ("Close crosses above Range high" and "Close crosses
  // below Range low") share one indicator, with both branches under it.
  for (const id of made) {
    const b = B[id]; if (!b || Array.isArray(b.parent) || b.parent == null) continue;
    const key = JSON.stringify(b.operand);
    const twin = Object.keys(B).find(k => k !== id && B[k].type === 'indicator' && B[k].parent === b.parent && JSON.stringify(B[k].operand) === key);
    if (!twin) continue;
    for (const c of Object.values(B)) if (c.parent === id) c.parent = twin;
    delete B[id]; delete (x.layout || {})[id];
  }
}
function normSpace(sp, i) {
  const x = Object.assign({ id: 's' + (i + 1), title: 'Every bar', primary: null, bricks: {}, layout: {} }, sp || {});
  for (const b of Object.values(x.bricks)) {
    if (b.parent === undefined) b.parent = null;
    if (Array.isArray(b.parent)) {        // several parents: only actions take them; one left becomes a plain parent
      const ps = [...new Set(b.parent.filter(p => p === 'space' || x.bricks[p]))];
      b.parent = b.type === 'action' && ps.length > 1 ? ps : ps[0] || null;
    }
  }
  splitConditions(x);
  return x;
}

/* ---------- simulation ---------- */

function run(rawData, strat) {
  const s = normalize(strat);
  const warnings = [];
  let d = rawData;
  if (s.timeframe && s.timeframe !== 'native') d = resample(d, s.timeframe, s.session.tz, s.session.dayStart);
  const n = d.t.length;
  if (n < 3) throw new Error('Not enough bars in the selected period.');
  const ctx = buildContext(d, s);
  const series = makeSeries(d, ctx);
  for (const r of s.ranges) if (r.minutes * 60 < d.barSec) warnings.push('Range "' + r.id + '" is ' + r.minutes + ' min, shorter than one bar (' + Math.round(d.barSec / 60) + ' min), so it can never form. Use finer data or a longer range.');
  const pip = s.market.pip, lot = s.market.lotSize;
  const spread = s.costs.spreadPips * pip, slip = s.costs.slippagePips * pip;
  const quote = (s.symbol || '').slice(3, 6), base = (s.symbol || '').slice(0, 3);
  const toUSD = (pnlQuote, price) => (quote === 'USD' || !quote) ? pnlQuote : (base === 'USD' ? pnlQuote / price : pnlQuote);
  if (quote && quote !== 'USD' && base !== 'USD') warnings.push('Profit is shown in ' + quote + ' (no conversion rate to USD is available for ' + s.symbol + ').');

  const spaces = s.spaces.map(sp => compileSpace(sp, series, ctx));
  const flow = { hits: {}, trades: {}, conflicts: 0, live: {} };
  const reach = new Set();
  s.spaces.forEach(sp => { const c = connected(sp); for (const id of c) if (sp.bricks[id].type === 'action') reach.add(sp.bricks[id].do); });
  const longOK = s.direction !== 'short' && reach.has('buy');
  const shortOK = s.direction !== 'long' && reach.has('sell');
  if (!longOK && !shortOK) warnings.push('No Buy or Sell brick is connected for the allowed trade direction.');
  const needStop = s.sizing.type === 'riskPct' || s.sizing.type === 'riskUsd';
  if (needStop && s.exit.stop.type === 'none') warnings.push('Risk-based sizing needs a stop loss; trades are sized at the minimum 0.01 lots instead.');
  if (s.exit.target.type === 'r' && s.exit.stop.type === 'none') warnings.push('An R-multiple target needs a stop loss, so no target is used.');

  const fromM = hm(s.session.from), toM = s.session.to === '24:00' ? 1440 : hm(s.session.to);
  const inWindow = m => fromM === toM ? true : fromM < toM ? (m >= fromM && m < toM) : (m >= fromM || m < toM);   // equal = all day; from > to wraps past midnight
  const scM = s.exit.sessionClose ? hm(s.exit.sessionClose) : null;

  let balance = s.account.balance, pos = null, pending = null;
  const trades = [], equity = new Float64Array(n), perDay = {};

  const level = (spec, dir, i, entry) => {
    if (!spec || spec.type === 'none') return NaN;
    const sgn = dir;   // +1 long, -1 short; stops sit at entry - sgn*dist
    switch (spec.type) {
      case 'pips': return spec.value * pip;
      case 'pct': return entry * spec.value / 100;
      case 'atr': { const a = valueAt(series, { kind: 'atr', period: spec.period || 14 }, i); return isFinite(a) ? a * (spec.mult || 1) : NaN; }
      case 'level': { const op = dir > 0 ? spec.long : spec.short; if (!op) return NaN;
        const v = valueAt(series, op, i); return isFinite(v) ? { abs: v - sgn * (spec.offsetPips || 0) * pip } : NaN; }   // stop just past, target just before the level
      default: return NaN;
    }
  };

  // Walk every space on bar i's close: which actions did the bar reach?
  function signal(i) {
    const buy = [], sell = []; let close = false;
    s.spaces.forEach((sp, k) => {
      const c = spaces[k];
      if (c.live(i)) flow.live[sp.id] = (flow.live[sp.id] || 0) + 1;
      const r = c.at(i);
      const h = flow.hits[sp.id] = flow.hits[sp.id] || {};
      for (const id of r.hits) h[id] = (h[id] || 0) + 1;
      for (const id of r.actions) { const a = c.actionOf(id), key = [sp.id, id]; if (a === 'buy' && longOK) buy.push(key); else if (a === 'sell' && shortOK) sell.push(key); else if (a === 'close') close = true; }
    });
    if (buy.length && sell.length) flow.conflicts++;
    const dir = buy.length && !sell.length ? 1 : sell.length && !buy.length ? -1 : 0;
    return { dir, close, from: dir > 0 ? buy : dir < 0 ? sell : [] };
  }

  function closeTrade(i, price, reason, atClose) {
    const dir = pos.dir;
    const pnlQuote = (price - pos.entry) * dir * pos.lots * lot;
    const pnl = toUSD(pnlQuote, price) - s.costs.commissionPerLot * pos.lots;
    balance += pnl;
    trades.push({ dir, entryTime: d.t[pos.i], entry: pos.entry, exitTime: atClose ? d.t[i] + d.barSec : d.t[i], intrabar: !atClose, exit: price, lots: pos.lots, stop: pos.stop0, target: pos.target,
      pips: (price - pos.entry) * dir / pip, pnl, r: pos.risk > 0 ? pnl / pos.risk : NaN, bars: i - pos.i + 1, reason, balance, entryIdx: pos.i, exitIdx: i });
    pos = null;
  }

  for (let i = 0; i < n; i++) {
    // 1) fill a pending entry at this bar's open
    if (pending && !pos) {
      const dir = pending.dir, I = ctx.info[i];
      const td = I.tradeDay, cnt = perDay[td] || 0;
      const allowed = inWindow(I.mins) && s.session.days.includes(I.dow) && (!s.session.maxTradesPerDay || cnt < s.session.maxTradesPerDay);
      if (allowed) {
        const entry = dir > 0 ? d.o[i] + spread + slip : d.o[i] - slip;
        const si = pending.sigIdx;
        let stopDist = level(s.exit.stop, dir, si, entry), stop = NaN;
        if (stopDist && stopDist.abs != null) stop = stopDist.abs; else if (isFinite(stopDist)) stop = entry - dir * stopDist;
        if (isFinite(stop) && (stop - entry) * dir >= 0) stop = NaN;      // stop on the wrong side: ignore it
        const riskDist = isFinite(stop) ? Math.abs(entry - stop) : NaN;
        let target = NaN;
        if (s.exit.target.type === 'r') { if (isFinite(riskDist)) target = entry + dir * riskDist * s.exit.target.value; }
        else { const t = level(s.exit.target, dir, si, entry); if (t && t.abs != null) target = t.abs; else if (isFinite(t)) target = entry + dir * t; }
        if (isFinite(target) && (target - entry) * dir <= 0) target = NaN;
        // size
        let lots;
        const pipVal = (base === 'USD' && quote !== 'USD') ? pip * lot / entry : pip * lot;
        if (s.sizing.type === 'lots') lots = s.sizing.value;
        else {
          const riskUsd = s.sizing.type === 'riskPct' ? balance * s.sizing.value / 100 : s.sizing.value;
          lots = isFinite(riskDist) && riskDist > 0 ? riskUsd / ((riskDist / pip) * pipVal) : 0.01;
        }
        lots = Math.max(0.01, Math.min(s.sizing.maxLots || 1e9, Math.floor(lots * 100 + 1e-9) / 100));
        const risk = isFinite(riskDist) ? (riskDist / pip) * pipVal * lots + s.costs.commissionPerLot * lots : NaN;
        pos = { dir, entry, stop, stop0: stop, target, lots, i, risk, best: entry };
        perDay[td] = cnt + 1;
        for (const [sid, id] of pending.from || []) { const t = flow.trades[sid] = flow.trades[sid] || {}; t[id] = (t[id] || 0) + 1; }
      }
      pending = null;
    }

    // 2) manage an open position through this bar
    if (pos) {
      const dir = pos.dir, o = d.o[i], h = d.h[i], l = d.l[i];
      const askH = h + spread, askL = l + spread, askO = o + spread;
      const exO = dir > 0 ? o : askO, exH = dir > 0 ? h : askH, exL = dir > 0 ? l : askL;   // prices we would exit at
      let exited = false;
      const stopHit = isFinite(pos.stop) && (dir > 0 ? exL <= pos.stop : exH >= pos.stop);
      const tgtHit = isFinite(pos.target) && (dir > 0 ? exH >= pos.target : exL <= pos.target);
      const gapStop = isFinite(pos.stop) && (dir > 0 ? exO <= pos.stop : exO >= pos.stop);
      const gapTgt = isFinite(pos.target) && (dir > 0 ? exO >= pos.target : exO <= pos.target);
      if (gapStop) { closeTrade(i, exO - dir * slip, 'stop (gap)'); exited = true; }
      else if (gapTgt) { closeTrade(i, exO, 'target (gap)'); exited = true; }
      else if (stopHit && tgtHit) {
        if (s.exit.sameBar === 'targetFirst') closeTrade(i, pos.target, 'target');
        else closeTrade(i, pos.stop - dir * slip, pos.stop !== pos.stop0 ? 'trailing stop' : 'stop');
        exited = true;
      } else if (stopHit) { closeTrade(i, pos.stop - dir * slip, pos.stop !== pos.stop0 ? 'trailing stop' : 'stop'); exited = true; }
      else if (tgtHit) { closeTrade(i, pos.target, 'target'); exited = true; }

      if (!exited) {
        const exC = dir > 0 ? d.c[i] : d.c[i] + spread;
        if (s.exit.maxBars > 0 && i - pos.i + 1 >= s.exit.maxBars) { closeTrade(i, exC, 'time limit', true); exited = true; }
        else if (scM != null && ctx.info[i].mins < scM && ctx.info[i].mins + d.barSec / 60 >= scM) { closeTrade(i, exC, 'session close', true); exited = true; }
      }
      // trailing stop update for the next bar
      if (!exited && s.exit.trail.type !== 'none') {
        pos.best = dir > 0 ? Math.max(pos.best, h) : Math.min(pos.best, l);
        let dist = NaN;
        if (s.exit.trail.type === 'pips') dist = s.exit.trail.value * pip;
        if (s.exit.trail.type === 'atr') { const a = valueAt(series, { kind: 'atr', period: s.exit.trail.period || 14 }, i); dist = a * (s.exit.trail.mult || 1); }
        if (isFinite(dist)) {
          const ns = dir > 0 ? pos.best - dist : pos.best + dist + spread;
          if (!isFinite(pos.stop) || (ns - pos.stop) * dir > 0) pos.stop = ns;
        }
      }
    }

    // 3) read signals on this bar's close
    if (i < n - 1) {
      const g = signal(i), sig = g.dir;
      if (pos && g.close) closeTrade(i, pos.dir > 0 ? d.c[i] : d.c[i] + spread, 'close brick', true);
      if (pos && s.exit.oppositeSignal && sig === -pos.dir) {
        closeTrade(i, pos.dir > 0 ? d.c[i] : d.c[i] + spread, 'opposite signal', true);
        pending = { dir: sig, sigIdx: i, from: g.from };
      } else if (!pos && sig !== 0) pending = { dir: sig, sigIdx: i, from: g.from };
    }

    // 4) mark equity to market at the close
    if (pos) { const px = pos.dir > 0 ? d.c[i] : d.c[i] + spread; equity[i] = balance + toUSD((px - pos.entry) * pos.dir * pos.lots * lot, px) - s.costs.commissionPerLot * pos.lots; }
    else equity[i] = balance;
  }
  if (pos) { const i = n - 1; closeTrade(i, pos.dir > 0 ? d.c[i] : d.c[i] + spread, 'end of data', true); equity[i] = balance; }

  if (flow.conflicts) warnings.push('On ' + flow.conflicts + ' bar' + (flow.conflicts === 1 ? '' : 's') + ' the flowchart reached both Buy and Sell, so no trade was opened.');
  return { trades, equity, stats: stats(trades, equity, s.account.balance, d), data: d, warnings, strategy: s, flow };
}

function stats(trades, equity, start, d) {
  const wins = trades.filter(t => t.pnl > 0), losses = trades.filter(t => t.pnl <= 0);
  const gw = wins.reduce((a, t) => a + t.pnl, 0), gl = -losses.reduce((a, t) => a + t.pnl, 0);
  let peak = start, mdd = 0, mddPct = 0;
  for (let i = 0; i < equity.length; i++) { const e = equity[i] || start; if (e > peak) peak = e; const dd = peak - e; if (dd > mdd) mdd = dd; if (peak > 0 && dd / peak > mddPct) mddPct = dd / peak; }
  let streak = 0, worst = 0; for (const t of trades) { streak = t.pnl <= 0 ? streak + 1 : 0; worst = Math.max(worst, streak); }
  const net = trades.reduce((a, t) => a + t.pnl, 0);
  const rs = trades.map(t => t.r).filter(isFinite);
  return {
    trades: trades.length, longs: trades.filter(t => t.dir > 0).length, shorts: trades.filter(t => t.dir < 0).length,
    net, returnPct: net / start * 100, end: start + net,
    winRate: trades.length ? wins.length / trades.length * 100 : NaN,
    profitFactor: gl > 0 ? gw / gl : (gw > 0 ? Infinity : NaN),
    avgWin: wins.length ? gw / wins.length : NaN, avgLoss: losses.length ? -gl / losses.length : NaN,
    expectancy: trades.length ? net / trades.length : NaN, avgR: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : NaN,
    maxDD: mdd, maxDDPct: mddPct * 100, worstStreak: worst,
    best: trades.length ? Math.max(...trades.map(t => t.pnl)) : NaN, worstTrade: trades.length ? Math.min(...trades.map(t => t.pnl)) : NaN,
    avgBars: trades.length ? trades.reduce((a, t) => a + t.bars, 0) / trades.length : NaN,
    pips: trades.reduce((a, t) => a + t.pips, 0), bars: d.t.length, barSec: d.barSec
  };
}

/* ---------- defaults ---------- */

function normalize(st) {
  const s = JSON.parse(JSON.stringify(st || {}));
  if (!Array.isArray(s.spaces) || !s.spaces.length) s.spaces = [fromV1(s)];
  delete s.entry;
  s.spaces = s.spaces.map(normSpace);
  const seen = new Set(); s.spaces.forEach(sp => { let id = sp.id, n = 1; while (seen.has(id)) id = 's' + (++n); sp.id = id; seen.add(id); });
  s.version = 2;
  s.market = Object.assign(marketFor(s.symbol), s.market || {});
  s.account = Object.assign({ balance: 10000 }, s.account || {});
  s.costs = Object.assign({ spreadPips: 0, commissionPerLot: 0, slippagePips: 0 }, s.costs || {});
  s.session = Object.assign({ tz: 'America/New_York', dayStart: '17:00', days: [0, 1, 2, 3, 4, 5, 6], from: '00:00', to: '24:00', maxTradesPerDay: 0 }, s.session || {});
  s.ranges = s.ranges || [];
  s.direction = s.direction || 'both';
  s.exit = Object.assign({ stop: { type: 'none' }, target: { type: 'none' }, trail: { type: 'none' }, maxBars: 0, sessionClose: null, oppositeSignal: false, sameBar: 'stopFirst' }, s.exit || {});
  s.sizing = Object.assign({ type: 'lots', value: 1, maxLots: 50 }, s.sizing || {});
  s.timeframe = s.timeframe || 'native';
  return s;
}

function mirror(rule) {
  const flipOp = { crossesAbove: 'crossesBelow', crossesBelow: 'crossesAbove', gt: 'lt', lt: 'gt', gte: 'lte', lte: 'gte' };
  const flipOperand = (o, other) => {
    const x = { ...o };
    if (x.kind === 'range' || x.kind === 'prevDay') x.side = { high: 'low', low: 'high' }[x.side] || x.side;
    if (x.kind === 'highest') { x.kind = 'lowest'; x.field = 'low'; } else if (x.kind === 'lowest') { x.kind = 'highest'; x.field = 'high'; }
    if (x.kind === 'value' && other && (other.kind === 'rsi' || (other.kind === 'column' && /rsi/i.test(other.name)))) x.value = 100 - x.value;
    return x;
  };
  return { match: rule.match, conditions: rule.conditions.map(c => ({ left: flipOperand(c.left, c.right), op: flipOp[c.op] || c.op, right: flipOperand(c.right, c.left) })) };
}

const API = { parseCSV, resample, slice, run, normalize, mirror, connected, childMap, ups, test, marketFor, detectBarSec, localInfo, tzOffsetMin, indicators: { sma, ema, rsi, atr } };
if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.BT = API;
})(typeof self !== 'undefined' ? self : this);

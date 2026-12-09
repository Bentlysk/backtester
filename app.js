{
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const fmtMoney = (v, sign) => !isFinite(v) ? '–' : (sign && v > 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtNum = (v, d = 2) => !isFinite(v) ? (v === Infinity ? '∞' : '–') : (v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
const fmtPct = (v, sign) => !isFinite(v) ? '–' : (sign && v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + '%';
const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';

const SAMPLE_FILE = 'sample_simulated_EURUSD_15m.csv', SAMPLE_NAME = 'Simulated sample, 15m (not real prices)';
let RAW = null, FILE = '', STRAT = null, LAST = null, focusTrade = -1;
let USER = null, CUR_ID = null, CUR_DS = null;          // signed-in user, open server strategy id, open saved file
const SV = { strategies: [], datasets: [], runs: [] };   // the user's saved items

/* ---------- presets ---------- */
const op = (kind, extra) => Object.assign({ kind }, extra || {});
const cond = (left, o, right) => ({ left, op: o, right });
const baseCosts = { spreadPips: 0.5, commissionPerLot: 5, slippagePips: 0 };
const PRESETS = {
  nyo: () => ({ name: 'NY open range breakout', costs: { ...baseCosts },
    session: { tz: 'America/New_York', dayStart: '17:00', days: [1, 2, 3, 4, 5], from: '08:15', to: '12:00', maxTradesPerDay: 1 },
    ranges: [{ id: 'r1', start: '08:00', minutes: 15 }],
    entry: { long: { match: 'all', conditions: [cond(op('price', { field: 'close' }), 'crossesAbove', op('range', { id: 'r1', side: 'high' }))] },
             short: { match: 'all', conditions: [cond(op('price', { field: 'close' }), 'crossesBelow', op('range', { id: 'r1', side: 'low' }))] } },
    exit: { stop: { type: 'level', long: op('range', { id: 'r1', side: 'low' }), short: op('range', { id: 'r1', side: 'high' }), offsetPips: 1 },
            target: { type: 'r', value: 2 }, trail: { type: 'none' }, maxBars: 0, sessionClose: '16:00', oppositeSignal: false, sameBar: 'stopFirst' },
    sizing: { type: 'riskPct', value: 1, maxLots: 50 } }),
  sma: () => ({ name: 'SMA 5 / 15 crossover', costs: { ...baseCosts },
    entry: { long: { match: 'all', conditions: [cond(op('sma', { period: 5, source: 'close' }), 'crossesAbove', op('sma', { period: 15, source: 'close' }))] },
             short: { match: 'all', conditions: [cond(op('sma', { period: 5, source: 'close' }), 'crossesBelow', op('sma', { period: 15, source: 'close' }))] } },
    exit: { stop: { type: 'none' }, target: { type: 'none' }, trail: { type: 'none' }, maxBars: 0, sessionClose: null, oppositeSignal: true, sameBar: 'stopFirst' },
    sizing: { type: 'lots', value: 1, maxLots: 50 } }),
  rsi: () => ({ name: 'RSI 30 / 70 reversal', costs: { ...baseCosts },
    entry: { long: { match: 'all', conditions: [cond(op('rsi', { period: 14 }), 'crossesAbove', op('value', { value: 30 }))] },
             short: { match: 'all', conditions: [cond(op('rsi', { period: 14 }), 'crossesBelow', op('value', { value: 70 }))] } },
    exit: { stop: { type: 'pips', value: 20 }, target: { type: 'r', value: 2 }, trail: { type: 'none' }, maxBars: 0, sessionClose: null, oppositeSignal: false, sameBar: 'stopFirst' },
    sizing: { type: 'riskPct', value: 1, maxLots: 50 } }),
  pull: () => ({ name: 'Trend pullback (EMA 50 + RSI)', costs: { ...baseCosts },
    entry: { long: { match: 'all', conditions: [cond(op('price', { field: 'close' }), 'gt', op('ema', { period: 50, source: 'close' })), cond(op('rsi', { period: 14 }), 'crossesAbove', op('value', { value: 40 }))] },
             short: { match: 'all', conditions: [cond(op('price', { field: 'close' }), 'lt', op('ema', { period: 50, source: 'close' })), cond(op('rsi', { period: 14 }), 'crossesBelow', op('value', { value: 60 }))] } },
    exit: { stop: { type: 'atr', period: 14, mult: 1.5 }, target: { type: 'r', value: 2 }, trail: { type: 'none' }, maxBars: 0, sessionClose: null, oppositeSignal: false, sameBar: 'stopFirst' },
    sizing: { type: 'riskPct', value: 1, maxLots: 50 } }),
  blank: () => ({ name: 'New strategy', costs: { ...baseCosts }, entry: { long: { match: 'all', conditions: [] }, short: { match: 'all', conditions: [] } }, sizing: { type: 'riskPct', value: 1, maxLots: 50 } })
};
const PRESET_NAMES = { nyo: 'NY open range breakout', sma: 'SMA 5 / 15 crossover', rsi: 'RSI 30 / 70 reversal', pull: 'Trend pullback (EMA 50 + RSI)', blank: 'Blank strategy' };
function fromPreset(k) { const s = BT.normalize(Object.assign({ symbol: (RAW && RAW.symbol) || 'EURUSD' }, PRESETS[k]())); s.market = BT.marketFor(s.symbol); return s; }

/* ---------- path helpers ---------- */
const keys = p => p.split('.').map(k => /^\d+$/.test(k) ? +k : k);
const getP = (o, p) => keys(p).reduce((a, k) => a == null ? a : a[k], o);
function setP(o, p, v) { const ks = keys(p); let a = o; for (let i = 0; i < ks.length - 1; i++) { if (a[ks[i]] == null) a[ks[i]] = {}; a = a[ks[i]]; } a[ks[ks.length - 1]] = v; }

/* ---------- operand + spec editors ---------- */
const KINDS = [['price', 'Price'], ['value', 'Number'], ['sma', 'SMA'], ['ema', 'EMA'], ['rsi', 'RSI'], ['atr', 'ATR'], ['highest', 'Highest high'], ['lowest', 'Lowest low'], ['range', 'Opening range'], ['prevDay', 'Previous day'], ['column', 'CSV column']];
const OPS = [['crossesAbove', 'crosses above'], ['crossesBelow', 'crosses below'], ['gt', 'is above'], ['lt', 'is below'], ['gte', 'is at or above'], ['lte', 'is at or below']];
const PRICE_F = ['open', 'high', 'low', 'close'];
function defOperand(kind) {
  switch (kind) {
    case 'price': return op('price', { field: 'close' });
    case 'value': return op('value', { value: 0 });
    case 'sma': case 'ema': return op(kind, { period: 20, source: 'close' });
    case 'rsi': case 'atr': return op(kind, { period: 14 });
    case 'highest': return op('highest', { period: 20, field: 'high' });
    case 'lowest': return op('lowest', { period: 20, field: 'low' });
    case 'range': return op('range', { id: (STRAT.ranges[0] || { id: 'r1' }).id, side: 'high' });
    case 'prevDay': return op('prevDay', { side: 'high' });
    case 'column': return op('column', { name: Object.keys((RAW && RAW.cols) || {})[0] || '' });
  }
}
const sel = (path, opts, val, extra = '') => `<select data-k="${path}" ${extra}>` + opts.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(val) ? ' selected' : ''}>${esc(t)}</option>`).join('') + '</select>';
const num = (path, val, label, step = 'any', min = '') => `<input type="number" data-k="${path}" value="${esc(val)}" step="${step}" ${min !== '' ? `min="${min}"` : ''} aria-label="${esc(label)}" title="${esc(label)}" placeholder="${esc(label)}">`;

// Indicators a strategy can pick up front (New strategy pop-up, or the Strategy section). Picked ones come
// first in the condition menus and seed new conditions; the engine itself ignores the list.
const IND = [['sma', 'SMA'], ['ema', 'EMA'], ['rsi', 'RSI'], ['atr', 'ATR'], ['highest', 'Highest high'], ['lowest', 'Lowest low'], ['range', 'Opening range'], ['prevDay', 'Previous day'], ['column', 'CSV columns']];
const hasCols = () => Object.keys(RAW ? RAW.cols : {}).length > 0;
const indList = () => IND.filter(i => i[0] !== 'column' || hasCols());
function kindSel(path, val) {
  const all = KINDS.filter(k => k[0] !== 'column' || hasCols()), mine = new Set((STRAT && STRAT.indicators) || []);
  const o = ([v, t]) => `<option value="${esc(v)}"${v === val ? ' selected' : ''}>${esc(t)}</option>`;
  let inner = all.map(o).join('');
  if (mine.size) {
    const basic = all.filter(k => k[0] === 'price' || k[0] === 'value'), a = all.filter(k => mine.has(k[0])), b = all.filter(k => !mine.has(k[0]) && !basic.includes(k));
    inner = `<optgroup label="Price and numbers">${basic.map(o).join('')}</optgroup>` + (a.length ? `<optgroup label="Your indicators">${a.map(o).join('')}</optgroup>` : '') + (b.length ? `<optgroup label="More">${b.map(o).join('')}</optgroup>` : '');
  }
  return `<select data-k="${path}" data-kind aria-label="Value type">${inner}</select>`;
}
// Every indicator kind a strategy already uses, in IND order.
function kindsIn(s) {
  const out = new Set(), walk = o => { if (!o || typeof o !== 'object') return; if (o.kind) out.add(o.kind); Object.values(o).forEach(walk); };
  walk(s.spaces); walk(s.exit);
  if (s.exit && [s.exit.stop, s.exit.target, s.exit.trail].some(x => x && x.type === 'atr')) out.add('atr');
  if (s.ranges && s.ranges.length) out.add('range');
  return IND.map(i => i[0]).filter(k => out.has(k));
}
function opndHTML(o, path) {
  let h = `<div class="opnd">` + kindSel(path + '.kind', o.kind);
  switch (o.kind) {
    case 'price': h += sel(path + '.field', PRICE_F.map(f => [f, f]), o.field, 'aria-label="Price field"'); break;
    case 'value': h += num(path + '.value', o.value, 'value'); break;
    case 'sma': case 'ema': h += num(path + '.period', o.period, 'period', 1, 1) + sel(path + '.source', PRICE_F.map(f => [f, 'of ' + f]), o.source || 'close', 'aria-label="Source"'); break;
    case 'rsi': case 'atr': case 'highest': case 'lowest': h += num(path + '.period', o.period, 'period', 1, 1); break;
    case 'range': h += sel(path + '.id', STRAT.ranges.map((r, i) => [r.id, 'Range ' + (i + 1) + ' (' + r.start + ')']), o.id, 'aria-label="Which range"') + sel(path + '.side', [['high', 'high'], ['low', 'low'], ['mid', 'middle']], o.side, 'aria-label="Side"'); break;
    case 'prevDay': h += sel(path + '.side', [['high', 'high'], ['low', 'low'], ['open', 'open'], ['close', 'close']], o.side, 'aria-label="Side"'); break;
    case 'column': h += sel(path + '.name', Object.keys(RAW ? RAW.cols : {}).map(c => [c, c]), o.name, 'aria-label="Column"'); break;
  }
  if (o.kind !== 'value') h += `<label class="ago">${num(path + '.shift', o.shift || 0, 'bars ago', 1, 0)}<span>bars ago</span></label>`;
  return h + '</div>';
}

const STOP_T = [['none', 'No stop'], ['pips', 'Pips'], ['atr', 'ATR multiple'], ['pct', '% of price'], ['level', 'At a level']];
const TGT_T = [['none', 'No target'], ['r', 'Multiple of risk (R)'], ['pips', 'Pips'], ['atr', 'ATR multiple'], ['pct', '% of price'], ['level', 'At a level']];
function specHTML(spec, path, types, label) {
  let h = `<label class="f span2">${label}${sel(path + '.type', types, spec.type, 'data-spec')}</label>`;
  switch (spec.type) {
    case 'pips': h += `<label class="f">Pips${num(path + '.value', spec.value, 'pips', 0.1, 0)}</label>`; break;
    case 'pct': h += `<label class="f">% of price${num(path + '.value', spec.value, 'percent', 0.01, 0)}</label>`; break;
    case 'r': h += `<label class="f">R multiple${num(path + '.value', spec.value, 'R multiple', 0.1, 0)}</label>`; break;
    case 'atr': h += `<label class="f">ATR period${num(path + '.period', spec.period, 'ATR period', 1, 1)}</label><label class="f">Multiplier${num(path + '.mult', spec.mult, 'multiplier', 0.1, 0)}</label>`; break;
    case 'level': h += `<div class="span2" style="grid-column:1/-1"><p class="hint" style="margin:0 0 4px">For longs</p>${opndHTML(spec.long, path + '.long')}<p class="hint" style="margin:8px 0 4px">For shorts</p>${opndHTML(spec.short, path + '.short')}</div>
      <label class="f span2">Offset in pips (${label.startsWith('Stop') ? 'beyond' : 'short of'} the level)${num(path + '.offsetPips', spec.offsetPips || 0, 'offset pips', 0.1, 0)}</label>`; break;
  }
  return h;
}
function defSpec(type, isTarget) {
  switch (type) {
    case 'pips': return { type, value: isTarget ? 40 : 20 };
    case 'pct': return { type, value: 0.5 };
    case 'r': return { type, value: 2 };
    case 'atr': return { type, period: 14, mult: isTarget ? 3 : 1.5 };
    case 'level': return { type, long: op('prevDay', { side: isTarget ? 'high' : 'low' }), short: op('prevDay', { side: isTarget ? 'low' : 'high' }), offsetPips: 1 };
    default: return { type: 'none' };
  }
}

const TZS = [['America/New_York', 'New York'], ['America/Chicago', 'Chicago'], ['America/Los_Angeles', 'Los Angeles'], ['Europe/London', 'London'], ['Europe/Berlin', 'Frankfurt'], ['Asia/Tokyo', 'Tokyo'], ['Australia/Sydney', 'Sydney'], ['UTC', 'UTC']];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function savedList() { try { return JSON.parse(localStorage.getItem('bt.saved') || '{}'); } catch (e) { return {}; } }

function saveHTML(s, saved) {
  if (USER) {
    const cur = SV.strategies.find(r => r.id === CUR_ID);
    return `<p class="hint">${cur ? 'Editing your saved strategy “' + esc(cur.name) + '”. Save changes to update it.' : 'Saved to your account, so they are there on any device.'}</p>
    <div class="row-actions"><button class="btn small primary" type="button" data-ssave>${cur ? 'Save changes' : 'Save “' + esc(s.name || 'strategy') + '”'}</button>
      ${cur ? '<button class="btn small" type="button" data-ssaveas>Save as new</button>' : ''}
      ${SV.strategies.length ? `<select id="srvSel" style="width:auto;min-height:34px" aria-label="Open a saved strategy"><option value="">Open saved…</option>${SV.strategies.map(r => `<option value="${esc(r.id)}"${r.id === CUR_ID ? ' selected' : ''}>${esc(r.name)}</option>`).join('')}</select>` : ''}
      ${cur ? '<button class="btn small" type="button" data-sdel>Delete this one</button>' : ''}</div>`;
  }
  return `<p class="hint">${Store.available() ? '<a href="/#signup">Create an account</a> to keep strategies, price files and results across devices. Until then, strategies stay in this browser.' : 'Strategies saved here stay in this browser.'}</p>
    <div class="row-actions"><button class="btn small" type="button" data-save>Save “${esc(s.name || 'strategy')}”</button>
      ${Object.keys(saved).length ? `<select id="savedSel" style="width:auto;min-height:34px"><option value="">Open saved…</option>${Object.keys(saved).map(k => `<option value="${esc(k)}">${esc(k)}</option>`).join('')}</select><button class="btn small" type="button" data-delsaved>Delete</button>` : ''}</div>`;
}

let REBUILDING = false;
// Every settings card starts open; one the user closes stays closed while the page is open.
const CLOSED = new Set();
const cardOpen = k => ` data-card="${k}"` + (CLOSED.has(k) ? '' : ' open');
// Settings cards pack like masonry: each card spans as many 4px grid rows as it is tall, so a
// closed card leaves no gap and the next card moves up into the space.
const packRO = typeof ResizeObserver === 'function' ? new ResizeObserver(() => requestAnimationFrame(packCards)) : null;
function packCards() {
  const b = $('#builder'); if (!b || getComputedStyle(b).display !== 'grid') { b && b.querySelectorAll('.savebar,details.sec').forEach(d => d.style.gridRowEnd = ''); return; }
  const gap = parseFloat(getComputedStyle(b).columnGap) || 20;
  b.querySelectorAll('.savebar,details.sec').forEach(d => { d.style.gridRowEnd = 'span ' + Math.ceil((d.getBoundingClientRect().height + gap) / 4); });
}
addEventListener('resize', () => requestAnimationFrame(packCards));
$('#builder').addEventListener('toggle', e => { const d = e.target; if (REBUILDING || !d.dataset || !d.dataset.card) return; d.open ? CLOSED.delete(d.dataset.card) : CLOSED.add(d.dataset.card); }, true);
function renderBuilder() {
  if (!STRAT) return;
  const s = STRAT, saved = savedList(), x = s.exit;
  REBUILDING = true;
  try { $('#builder').innerHTML = `  <details class="sec"${cardOpen('strategy')}><summary>Strategy</summary><div class="fields">
    <label class="f span2">Name<input type="text" data-k="name" value="${esc(s.name || '')}"></label>
    <label class="f">Start from a preset<select id="preset"><option value="">Choose…</option>${Object.entries(PRESET_NAMES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
    <label class="f">Trade direction${sel('direction', [['both', 'Long and short'], ['long', 'Long only'], ['short', 'Short only']], s.direction)}</label>
    <div class="f span2" style="grid-column:1/-1"><span>Indicators (listed first when you add bricks)</span><div class="pills" style="margin:4px 0 0">${indList().map(([k, l]) => `<label class="pill"><input type="checkbox" data-ind="${k}"${(s.indicators || []).includes(k) ? ' checked' : ''}>${esc(l)}</label>`).join('')}</div></div>
  </div></details>

  <details class="sec"${cardOpen('market')}><summary>Market and costs<span class="sum-note">${esc(s.symbol || '')} · ${fmtNum(s.costs.spreadPips, 1)} pip spread · $${fmtNum(s.costs.commissionPerLot, 2)}/lot</span></summary><div class="fields">
    <label class="f">Symbol<input type="text" data-k="symbol" data-rr value="${esc(s.symbol || '')}" maxlength="10"></label>
    <label class="f">Starting balance ($)${num('account.balance', s.account.balance, 'balance', 100, 0)}</label>
    <label class="f">Pip size${num('market.pip', s.market.pip, 'pip size', 'any', 0)}</label>
    <label class="f">Units per lot${num('market.lotSize', s.market.lotSize, 'units per lot', 1, 1)}</label>
    <label class="f">Spread (pips)${num('costs.spreadPips', s.costs.spreadPips, 'spread', 0.1, 0)}</label>
    <label class="f">Commission ($ per lot, round trip)${num('costs.commissionPerLot', s.costs.commissionPerLot, 'commission', 0.5, 0)}</label>
    <label class="f">Slippage (pips)${num('costs.slippagePips', s.costs.slippagePips, 'slippage', 0.1, 0)}</label>
  </div></details>

  <details class="sec"${cardOpen('session')}><summary>Session<span class="sum-note">${esc((TZS.find(t => t[0] === s.session.tz) || [0, s.session.tz])[1])} · ${s.session.from === s.session.to ? 'all day' : esc(s.session.from + '–' + s.session.to)}</span></summary><div class="fields">
    <label class="f">Time zone${sel('session.tz', TZS, s.session.tz, 'data-rr')}</label>
    <label class="f">Trading day starts${`<input type="time" data-k="session.dayStart" value="${esc(s.session.dayStart)}">`}</label>
    <label class="f">Take entries from<input type="time" data-k="session.from" value="${esc(s.session.from)}"></label>
    <label class="f">until<input type="time" data-k="session.to" value="${esc(s.session.to === '24:00' ? '00:00' : s.session.to)}"></label>
    <p class="hint span2" style="grid-column:1/-1;margin:0">Same start and end means all day. The window applies to the bar the trade fills on.</p>
    <div class="f span2" style="grid-column:1/-1"><span class="chip">Days</span><div class="days">${DAYS.map((d, i) => `<label><input type="checkbox" data-day="${i}" ${s.session.days.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div></div>
    <label class="f">Max trades per day (0 = no limit)${num('session.maxTradesPerDay', s.session.maxTradesPerDay, 'max trades per day', 1, 0)}</label>
  </div></details>

  <details class="sec"${cardOpen('ranges')}><summary>Opening ranges<span class="sum-note">${s.ranges.length || 'none'}</span></summary>
    <p class="hint">The high and low of the bars inside a time window each day. Use them in conditions, stops and targets once the window has closed.</p>
    ${s.ranges.map((r, i) => `<div class="rule"><div class="rule-top"><span class="chip">Range ${i + 1}</span><button class="btn x" type="button" data-del="ranges.${i}" aria-label="Remove range ${i + 1}">×</button></div>
      <div class="fields" style="padding:0"><label class="f">Starts at<input type="time" data-k="ranges.${i}.start" data-rr value="${esc(r.start)}"></label><label class="f">Length (minutes)${num('ranges.' + i + '.minutes', r.minutes, 'minutes', 1, 1)}</label></div></div>`).join('')}
    <div class="row-actions"><button class="btn small" type="button" data-addrange>+ Add range</button></div>
  </details>


  <details class="sec"${cardOpen('exits')}><summary>Exits</summary><div class="fields">
    ${specHTML(x.stop, 'exit.stop', STOP_T, 'Stop loss')}
    ${specHTML(x.target, 'exit.target', TGT_T, 'Take profit')}
    <label class="f span2">Trailing stop${sel('exit.trail.type', [['none', 'None'], ['pips', 'Pips behind the best price'], ['atr', 'ATR multiple behind the best price']], x.trail.type, 'data-spec')}</label>
    ${x.trail.type === 'pips' ? `<label class="f">Trail (pips)${num('exit.trail.value', x.trail.value, 'trail pips', 0.1, 0)}</label>` : ''}
    ${x.trail.type === 'atr' ? `<label class="f">ATR period${num('exit.trail.period', x.trail.period, 'ATR period', 1, 1)}</label><label class="f">Multiplier${num('exit.trail.mult', x.trail.mult, 'multiplier', 0.1, 0)}</label>` : ''}
    <label class="f">Close after N bars (0 = off)${num('exit.maxBars', x.maxBars, 'max bars', 1, 0)}</label>
    <label class="f">Close at session time<span style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-scl ${x.sessionClose ? 'checked' : ''} aria-label="Use a session close" style="width:18px;height:18px"><input type="time" data-k="exit.sessionClose" value="${esc(x.sessionClose || '16:00')}" ${x.sessionClose ? '' : 'disabled'}></span></label>
    <label class="check span2" style="grid-column:1/-1"><input type="checkbox" data-k="exit.oppositeSignal" ${x.oppositeSignal ? 'checked' : ''}>Close (and reverse, if allowed) on the opposite entry signal</label>
    <label class="f span2">If one bar hits both stop and target${sel('exit.sameBar', [['stopFirst', 'Assume the stop hit first (cautious)'], ['targetFirst', 'Assume the target hit first']], x.sameBar)}</label>
  </div></details>

  <details class="sec"${cardOpen('size')}><summary>Position size</summary><div class="fields">
    <label class="f span2">Size each trade by${sel('sizing.type', [['riskPct', '% of balance at risk'], ['riskUsd', 'Fixed $ at risk'], ['lots', 'Fixed lots']], s.sizing.type, 'data-rr')}</label>
    <label class="f">${s.sizing.type === 'riskPct' ? 'Risk per trade (%)' : s.sizing.type === 'riskUsd' ? 'Risk per trade ($)' : 'Lots'}${num('sizing.value', s.sizing.value, 'size', s.sizing.type === 'lots' ? 0.01 : 0.1, 0)}</label>
    <label class="f">Max lots${num('sizing.maxLots', s.sizing.maxLots, 'max lots', 0.01, 0.01)}</label>
  </div></details>

  <details class="sec"${cardOpen('save')}><summary>${USER ? 'Your strategies' : 'Save and share'}<span class="sum-note">${USER ? SV.strategies.length + ' saved' : ''}</span></summary>
    ${saveHTML(s, saved)}
    <label class="f">Strategy as JSON (the same format the AI will write)<textarea id="json" spellcheck="false"></textarea></label>
    <div class="row-actions" style="padding-top:8px"><button class="btn small" type="button" data-copyjson>Copy JSON</button><button class="btn small" type="button" data-applyjson>Apply pasted JSON</button></div>
  </details>`; } finally { REBUILDING = false; }
  if (packRO) { packRO.disconnect(); $('#builder').querySelectorAll('.savebar,details.sec').forEach(d => packRO.observe(d)); } packCards();
  $('#json').value = JSON.stringify(STRAT, null, 2);
  renderSaveBar();
  syncFlow();
}
// The flowchart lives above the builder. A newly opened strategy gets a fresh view (fit, empty undo);
// edits made here (ranges, indicators) only redraw it.
let FLOW_FOR = null;
function syncFlow() {
  if (!window.Flow || !STRAT) return;
  if (FLOW_FOR !== STRAT) { FLOW_FOR = STRAT; Flow.reset(); Flow.render(); } else Flow.redraw();
}

/* ---------- builder events ---------- */
let runTimer = 0;
function scheduleRun() { clearTimeout(runTimer); runTimer = setTimeout(runNow, 220); const j = $('#json'); if (j && document.activeElement !== j) j.value = JSON.stringify(STRAT, null, 2); persist(); }
function persist() { try { localStorage.setItem('bt.current', JSON.stringify(STRAT)); localStorage.setItem('bt.curId', CUR_ID || ''); } catch (e) {} autosave(); }

/* ---------- saving: a clear Save button, then every later edit saves itself ---------- */
const LOAD_ERR = {};
// Storage meter: how much of the account's CSV allowance is used. The database (setup.sql) holds the
// real quota; until it has been updated, the meter adds up the file sizes against the same 100 MB.
const QUOTA_FALLBACK = 100 * 1024 * 1024;
let STORE_Q = null;   // { used, quota } from the database
function storageUse() {
  const sum = SV.datasets.reduce((n, r) => n + (+r.size_bytes || 0), 0);
  const quota = STORE_Q && +STORE_Q.quota || QUOTA_FALLBACK, used = STORE_Q ? Math.max(0, +STORE_Q.used || 0) : sum;
  return { used, quota, pct: used / quota * 100 };
}
function fetchStorage() {
  if (!USER) { STORE_Q = null; return Promise.resolve(); }
  return Store.storageUsage().then(q => { STORE_Q = q && typeof q === 'object' ? q : null; renderHome(); }, () => {});
}
const fmtBytes = v => !v ? '0 MB' : v >= 1073741824 ? (v / 1073741824).toFixed(1).replace(/\.0$/, '') + ' GB' : v >= 1048576 ? (v / 1048576).toFixed(1).replace(/\.0$/, '') + ' MB' : Math.max(1, Math.round(v / 1024)) + ' KB';
const qPct = p => p > 0 && p < 1 ? 'under 1%' : Math.min(100, Math.round(p)) + '%';
function quotaHTML() {
  const { used, quota, pct } = storageUse(), full = used >= quota, high = pct >= 90, mid = !high && pct >= 75;
  const msg = full ? 'Storage is full. Delete files to upload more.' : high ? 'Almost full. Delete files you no longer need to make room.' : '';
  return `<div class="quota${high ? ' high' : mid ? ' mid' : ''}"><div class="q-top"><span id="q-l">Storage used</span><span class="q-n">${fmtBytes(used)} of ${fmtBytes(quota)} · ${qPct(pct)}</span></div>
    <div class="q-bar" role="meter" aria-labelledby="q-l" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, Math.round(pct))}" aria-valuetext="${qPct(pct)} of ${fmtBytes(quota)} used"><i style="transform:scaleX(${(Math.min(100, pct > 0 ? Math.max(pct, 1.5) : 0) / 100).toFixed(3)})"></i></div>
    ${msg ? `<p class="q-msg">${msg}</p>` : ''}</div>`;
}
let GUEST_CUR = null, saveT = 0, SAVING = false, SAVE_ERR = '';
const sameSpec = (a, b) => { try { return JSON.stringify(BT.normalize(clone(a))) === JSON.stringify(BT.normalize(clone(b))); } catch (e) { return false; } };
function savedRow() { return USER && CUR_ID ? SV.strategies.find(r => r.id === CUR_ID) || null : null; }
function rowSpec(r) { const x = clone(r.spec); x.name = r.name; return x; }
function saveState() {
  if (!STRAT) return 'none';
  if (SAVING) return 'saving';
  if (USER) { const r = savedRow(); return !r ? 'new' : sameSpec(rowSpec(r), STRAT) ? 'saved' : 'dirty'; }
  const all = savedList(); return GUEST_CUR && all[GUEST_CUR] ? (sameSpec(all[GUEST_CUR], STRAT) ? 'saved' : 'dirty') : 'new';
}
function renderSaveBar() {
  const bar = document.getElementById('saveBar'); if (!bar || !STRAT) return;
  const st = saveState(), where = USER ? 'to your account' : 'in this browser';
  const label = SAVE_ERR ? 'Not saved: ' + SAVE_ERR : { saved: 'Saved ' + where, saving: 'Saving…', dirty: 'Saving changes…', new: 'Not saved yet' }[st];
  const html = `<span class="save-dot ${SAVE_ERR ? 'err' : st}" aria-hidden="true"></span><span class="save-state" role="status">${esc(label)}</span>
    ${st === 'new' || SAVE_ERR ? `<button class="btn small primary" type="button" data-savenow>${USER ? 'Save' : 'Save in browser'}</button>` : `<button class="btn small" type="button" data-savenew title="Keep this one and save a copy">Save a copy</button>`}`;
  // only touch the DOM when something changed, so a click on Save is never swallowed by a re-render
  if (bar.dataset.html !== html) { bar.innerHTML = html; bar.dataset.html = html; }
}
function autosave() {
  clearTimeout(saveT);
  if (saveState() !== 'dirty') return renderSaveBar();
  renderSaveBar(); saveT = setTimeout(() => saveNow(false, true), 900);
}
async function saveNow(asNew = false, quiet = false) {
  clearTimeout(saveT); if (!STRAT) return;
  const name = (STRAT.name || 'Strategy').slice(0, 120); SAVE_ERR = '';
  if (!USER) {
    const all = savedList();
    if (!asNew && GUEST_CUR && GUEST_CUR !== name && all[GUEST_CUR]) { delete all[GUEST_CUR]; if (G.place['s:' + GUEST_CUR]) { G.place['s:' + name] = G.place['s:' + GUEST_CUR]; delete G.place['s:' + GUEST_CUR]; gSave(); } }
    let key = name; if (asNew) { let n = 2; while (all[key]) key = name + ' (' + n++ + ')'; STRAT.name = key; }
    all[key] = clone(STRAT); GUEST_CUR = key;
    try { localStorage.setItem('bt.saved', JSON.stringify(all)); } catch (e) { SAVE_ERR = 'this browser blocked saving'; }
    if (quiet) renderSaveBar(); else renderBuilder(); renderHome(); if (!quiet && !SAVE_ERR) toast('Saved “' + key + '” in this browser.'); return;
  }
  SAVING = true; renderSaveBar();
  try {
    const row = await Store.saveStrategy(asNew ? null : CUR_ID, asNew ? name + ' (copy)' : name, STRAT);
    SV.strategies = [row].concat(SV.strategies.filter(r => r.id !== row.id)); CUR_ID = row.id; if (asNew) STRAT.name = row.name; persist();
    if (!quiet) toast('Saved “' + row.name + '” to your account.');
  } catch (err) { SAVE_ERR = err.message; console.error('Saving the strategy failed:', err); toast('Could not save: ' + err.message); }
  SAVING = false; if (asNew) renderBuilder(); else renderSaveBar(); renderHome();
}
addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && VIEW === 'work') { e.preventDefault(); saveNow(false); } });

function onField(e) {
  const el = e.target;
  if (REBUILDING || !el.isConnected) return;   // a field being replaced (e.g. by choosing a preset) must not write into the new strategy
  if (el.id === 'preset' && el.value) { STRAT = fromPreset(el.value); CUR_ID = null; GUEST_CUR = null; focusTrade = -1; renderBuilder(); scheduleRun(); return; }
  if (el.id === 'srvSel') { const r = SV.strategies.find(x => x.id === el.value); if (r) { STRAT = BT.normalize(r.spec); STRAT.name = r.name; CUR_ID = r.id; focusTrade = -1; renderBuilder(); scheduleRun(); toast('Opened “' + r.name + '”.'); } return; }
  if (el.id === 'savedSel' && el.value) { const s = savedList()[el.value]; if (s) { STRAT = BT.normalize(s); CUR_ID = null; GUEST_CUR = el.value; renderBuilder(); scheduleRun(); } return; }
  if (el.dataset.ind != null) { const on = new Set(STRAT.indicators || []); el.checked ? on.add(el.dataset.ind) : on.delete(el.dataset.ind); STRAT.indicators = IND.map(i => i[0]).filter(k => on.has(k)); renderBuilder(); scheduleRun(); return; }
  if (el.dataset.day != null) { const d = +el.dataset.day, days = new Set(STRAT.session.days); el.checked ? days.add(d) : days.delete(d); STRAT.session.days = [...days].sort(); scheduleRun(); return; }
  if (el.dataset.scl != null) { STRAT.exit.sessionClose = el.checked ? (el.nextElementSibling.value || '16:00') : null; el.nextElementSibling.disabled = !el.checked; scheduleRun(); return; }
  const k = el.dataset.k; if (!k) return;
  if (el.dataset.spec != null) { const base = k.replace(/\.type$/, ''); setP(STRAT, base, base === 'exit.trail' ? (el.value === 'pips' ? { type: 'pips', value: 15 } : el.value === 'atr' ? { type: 'atr', period: 14, mult: 2 } : { type: 'none' }) : defSpec(el.value, base === 'exit.target')); renderBuilder(); scheduleRun(); return; }
  if (el.dataset.kind != null) { setP(STRAT, k.replace(/\.kind$/, ''), defOperand(el.value)); renderBuilder(); scheduleRun(); return; }
  let v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (el.value === '' ? 0 : +el.value) : el.value;
  if (k === 'symbol') { v = String(v).toUpperCase().replace(/[^A-Z0-9]/g, ''); if (e.type === 'change') { STRAT.market = BT.marketFor(v); } }
  if (k === 'session.to' && v === '00:00') v = '24:00';
  setP(STRAT, k, v);
  if (el.dataset.rr != null && e.type === 'change') renderBuilder();
  scheduleRun();
}
// The save state and button sit in the header, next to the page tabs.
$('#saveBar').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.savenow != null) saveNow(false); else if (b.dataset.savenew != null) saveNow(true); });
$('#builder').addEventListener('input', e => { if (e.target.tagName !== 'SELECT' && e.target.type !== 'checkbox') onField(e); });
$('#builder').addEventListener('change', onField);
$('#builder').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.del) { const ks = b.dataset.del.split('.'), i = +ks.pop(); getP(STRAT, ks.join('.')).splice(i, 1); renderBuilder(); scheduleRun(); }
  else if (b.dataset.addrange != null) { let n = 1; while (STRAT.ranges.some(r => r.id === 'r' + n)) n++; STRAT.ranges.push({ id: 'r' + n, start: '08:00', minutes: 60 }); renderBuilder(); scheduleRun(); }
  else if (b.dataset.save != null || b.dataset.savenow != null) saveNow(false);
  else if (b.dataset.savenew != null) saveNow(true);
  else if (b.dataset.delsaved != null) { const k = $('#savedSel').value; if (!k) return toast('Choose a saved strategy first.'); const all = savedList(); delete all[k]; try { localStorage.setItem('bt.saved', JSON.stringify(all)); } catch (err) {} renderBuilder(); toast('Deleted “' + k + '”.'); }
  else if (b.dataset.ssave != null) saveNow(false);
  else if (b.dataset.ssaveas != null) saveNow(true);
  else if (b.dataset.sdel != null) confirmClick(b, () => {
    const id = CUR_ID, nm = (SV.strategies.find(r => r.id === id) || {}).name;
    Store.deleteStrategy(id).then(() => { SV.strategies = SV.strategies.filter(r => r.id !== id); CUR_ID = null; renderBuilder(); toast('Deleted “' + nm + '”.'); }, err => toast('Could not delete: ' + err.message));
  });
  else if (b.dataset.copyjson != null) copy(JSON.stringify(STRAT, null, 2), 'Strategy JSON copied.');
  else if (b.dataset.applyjson != null) { try { STRAT = BT.normalize(JSON.parse($('#json').value)); CUR_ID = null; GUEST_CUR = null; renderBuilder(); scheduleRun(); toast('Strategy applied.'); } catch (err) { toast('That JSON could not be read: ' + err.message); } }
});

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'));
function busy(b, on) { b.disabled = on; b.style.opacity = on ? .6 : ''; }
function confirmClick(b, fn) {
  if (b.dataset.armed) { delete b.dataset.armed; fn(); return; }
  b.dataset.armed = '1'; const old = b.textContent; b.textContent = 'Click again to delete';
  setTimeout(() => { if (b.isConnected && b.dataset.armed) { delete b.dataset.armed; b.textContent = old; } }, 3000);
}
function copy(text, msg) { navigator.clipboard.writeText(text).then(() => toast(msg), () => toast('Copying was blocked by the browser.')); }
let toastT = 0;
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }

/* ---------- data bar ---------- */
const TF_SEC = { '1h': 3600, '4h': 14400, '1d': 86400 };
const tfLabel = s => s >= 86400 ? (s / 86400) + 'd' : s >= 3600 ? (s / 3600) + 'h' : (s / 60) + 'm';
function isoDay(sec) { return new Date(sec * 1000).toISOString().slice(0, 10); }
function setupDataBar() {
  const t = RAW.t, a = isoDay(t[0]), b = isoDay(t[t.length - 1]);
  for (const id of ['#from', '#to']) { $(id).min = a; $(id).max = b; }
  $('#from').value = a; $('#to').value = b;
  const opts = [['native', 'As uploaded (' + tfLabel(RAW.barSec) + ')']].concat(Object.entries(TF_SEC).filter(([, s]) => s > RAW.barSec).map(([k]) => [k, k]));
  if (!opts.some(o => o[0] === STRAT.timeframe)) STRAT.timeframe = 'native';
  $('#tf').innerHTML = opts.map(([v, l]) => `<option value="${v}"${v === STRAT.timeframe ? ' selected' : ''}>${esc(l)}</option>`).join('');
  updateChip();
}
function updateChip(r) {
  const d = r ? r.data : RAW;
  if (!d || !d.t.length) return;
  const f = s => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  $('#dataChip').textContent = d.t.length.toLocaleString() + ' bars';
  $('#dataChip').title = f(d.t[0]) + ' to ' + f(d.t[d.t.length - 1]);
  renderDataSel();
}
function dsLabel(r) { return r.name + (r.symbol ? ' · ' + r.symbol : '') + (r.bar_seconds ? ' · ' + tfLabel(r.bar_seconds) : '') + (r.bar_count ? ' · ' + r.bar_count.toLocaleString() + ' bars' : ''); }
function renderDataSel() {
  const b = $('#dataPick'); if (!b) return;
  const sym = STRAT && (STRAT.symbol || (RAW && RAW.symbol)), tf = RAW ? tfLabel(RAW.barSec) : '';
  b.innerHTML = (sym ? '<b>' + esc(sym) + (tf ? ' ' + esc(tf) : '') + '</b>, ' : '') + esc(FILE === SAMPLE_NAME ? 'simulated sample (not real prices)' : FILE || 'no data');
  b.title = 'Choose which price file this strategy runs on';
}
// Where a CSV came from, guessed from its name and header: TradingView names exports
// "EXCHANGE_SYMBOL, 15.csv"; MetaTrader puts <DATE> style tags in the header; Dukascopy uses "Gmt time".
function detectSource(text, name) {
  const head = String(text).slice(0, 400).split(/\r?\n/)[0].toLowerCase(), m = /^([A-Z0-9]+)_([A-Z0-9.!:]+),\s*(\d+[A-Za-z]?)/.exec(name || '');
  if (m) return 'TradingView (' + m[1] + ')';
  if (/<date>|<dtyyyymmdd>|<ticker>|<tickvol>/.test(head)) return 'MetaTrader';
  if (/gmt time/.test(head)) return 'Dukascopy';
  if (/^time,open,high,low,close/.test(head)) return 'TradingView';
  return null;
}
// Load a CSV into the backtester. Used by the data picker and the file details pop-up.
function useDataset(id) {
  if (id === 'sample') { if (FILE === SAMPLE_NAME) return Promise.resolve(); return fetch(SAMPLE_FILE).then(r => r.text()).then(t => { useData(BT.parseCSV(t, SAMPLE_FILE), SAMPLE_NAME, null); toast('Using the simulated sample.'); }).catch(() => toast('Could not load the sample.')); }
  if (USER) { const row = SV.datasets.find(r => r.id === id); if (!row) return Promise.resolve(); if (CUR_DS && CUR_DS.id === id) return Promise.resolve();
    toast('Opening ' + row.name + '…');
    return Store.downloadDataset(row).then(t => { useData(BT.parseCSV(t, row.name), row.name, row); toast('Using ' + row.name + '.'); }, err => toast('Could not open that file: ' + err.message)); }
  const f = GUEST_FILES.find(x => x.id === id); if (f) useData(f.data, f.name, null); return Promise.resolve();
}
function openDataPicker() {
  const fs = folders('datasets'), its = items('datasets'), known = new Set(fs.map(f => f.id)), rows = [];
  const fileBtn = (it, depth) => `<li><button type="button" data-use="${esc(it.id)}" class="${it.cur ? 'on' : ''}" style="padding-left:${12 + depth * 20}px"><span class="ic">${I.file}</span>${esc(it.name)}<span class="meta">${esc(it.meta)}</span></button></li>`;
  const mine = stratFiles();
  if (mine.length > 1) {
    rows.push(`<li class="grp">Picked for “${esc(STRAT.name || 'this strategy')}”</li>`);
    mine.forEach(c => rows.push(fileBtn({ id: c.id, name: c.name, meta: c.meta, cur: c.id === curDsId() }, 0)));
    rows.push('<li class="grp">All files</li>');
  }
  if (!sampleHidden()) rows.push(fileBtn({ id: 'sample', name: 'Sample: simulated EURUSD, 15m', meta: 'not real prices', cur: FILE === SAMPLE_NAME }, 0));
  const walk = (parent, depth) => {
    fs.filter(f => (known.has(f.parent_id) ? f.parent_id : null) === parent).sort(byName).forEach(f => { rows.push(`<li class="grp" style="padding-left:${12 + depth * 20}px"><span class="ic">${I.folder}</span>${esc(f.name)}</li>`); walk(f.id, depth + 1); });
    its.filter(i => (known.has(i.folder) ? i.folder : null) === parent).sort(byName).forEach(i => rows.push(fileBtn(i, depth)));
  };
  walk(null, 0);
  if (sampleHidden()) rows.push(`<li><button type="button" data-restoresample style="padding-left:12px"><span class="ic">${I.file}</span>Bring back the simulated sample<span class="meta">not real prices</span></button></li>`);
  if (!its.length) rows.push(`<li class="grp">${USER ? 'No uploaded files yet.' : 'Files you upload stay until you close the tab. An account keeps them.'}</li>`);
  $('#dataList').innerHTML = rows.join(''); $('#dataDlg').showModal();
}
$('#dataPick').addEventListener('click', openDataPicker);
$('#dataList').addEventListener('click', e => { if (e.target.closest('[data-restoresample]')) { $('#dataDlg').close(); return setSampleHidden(false); } const b = e.target.closest('[data-use]'); if (!b) return; $('#dataDlg').close(); frontDataset(b.dataset.use); useDataset(b.dataset.use); });
$('#dataUpload').addEventListener('click', () => { $('#dataDlg').close(); $('#file').click(); });

// File details pop-up: what the file is, where it came from, and renaming it.
let FILE_OPEN = null;
function fileInfo(id) {
  if (id === 'sample') return { id, name: 'Sample: simulated EURUSD, 15m', fixed: true, source: 'Built in (simulated, not real prices)', symbol: 'EURUSD', bar_seconds: 900, bar_count: SAMPLE_META && SAMPLE_META.n, first_bar: SAMPLE_META && SAMPLE_META.a, last_bar: SAMPLE_META && SAMPLE_META.b };
  if (USER) { const r = SV.datasets.find(x => x.id === id); return r && Object.assign({}, r, { source: r.source || detectSource('', r.name) }); }
  const f = GUEST_FILES.find(x => x.id === id); if (!f) return null;
  return { id, name: f.name, guest: true, source: f.source, symbol: f.data.symbol, bar_seconds: f.data.barSec, bar_count: f.data.t.length, first_bar: f.data.t[0] * 1000, last_bar: f.data.t[f.data.t.length - 1] * 1000, size_bytes: f.size, created_at: f.added };
}
function folderPath(id) { const out = []; let f = folderById(id), n = 0; while (f && n++ < 64) { out.unshift(f.name); f = folderById(f.parent_id); } return out.join(' / '); }
function openFileDetails(id) {
  const x = fileInfo(id); if (!x) return; FILE_OPEN = id;
  const day = v => v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–';
  const size = v => !v ? '–' : v > 1048576 ? (v / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(v / 1024)) + ' KB';
  const it = items('datasets').find(i => i.id === id);
  const facts = [['Source', x.source || 'Not detected'], ['Ticker / pair', x.symbol || 'Not detected'], ['Timeframe', x.bar_seconds ? tfLabel(x.bar_seconds) + ' bars' : '–'],
    ['Covers', x.first_bar ? day(x.first_bar) + ' – ' + day(x.last_bar) : '–'], ['Bars', x.bar_count ? x.bar_count.toLocaleString() : '–'], ['File size', size(x.size_bytes)],
    ['Added', x.fixed ? 'Built in' : x.guest ? day(x.created_at) + ' (this visit only)' : day(x.created_at)], ['Folder', it && it.folder ? folderPath(it.folder) : 'Top level']];
  if (x.fixed) facts.pop();
  $('#fileTitle').textContent = x.name; $('#fileName').value = x.name; $('#fileName').disabled = !!x.fixed; $('#fileSave').hidden = !!x.fixed;
  $('#fileForm').hidden = !!x.fixed;
  $('#fileFacts').innerHTML = facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  $('#fileUse').textContent = (USER ? CUR_DS && CUR_DS.id === id : id === 'sample' ? FILE === SAMPLE_NAME : it && it.cur) ? 'Open in the backtester' : 'Use in the backtester';
  $('#fileDel').hidden = !!x.fixed && id !== 'sample'; $('#fileDel').textContent = id === 'sample' ? 'Remove sample' : 'Delete file'; delete $('#fileDel').dataset.armed;
  $('#fileDlg').showModal();
}
$('#fileForm').addEventListener('submit', async e => {
  e.preventDefault(); const id = FILE_OPEN, name = $('#fileName').value.trim().slice(0, 200); if (!id || !name) return;
  if (USER) { const row = SV.datasets.find(r => r.id === id); if (!row || row.name === name) return;
    try { await Store.renameDataset(id, name); } catch (err) { return toast('Could not rename: ' + err.message); }
    if (CUR_DS && CUR_DS.id === id) { FILE = name; CUR_DS.name = name; } row.name = name; }
  else { const f = GUEST_FILES.find(x => x.id === id); if (!f) return; if (FILE === f.name && RAW === f.data) FILE = name; f.name = name; }
  $('#fileTitle').textContent = name; renderDataSel(); if (LAST) updateChip(LAST); renderHome(); toast('Renamed to ' + name + '.');
});
$('#fileUse').addEventListener('click', () => { const id = FILE_OPEN; $('#fileDlg').close(); useDataset(id).then(() => showView('work')); });
$('#fileDel').addEventListener('click', e => confirmClick(e.currentTarget, () => { $('#fileDlg').close(); deleteItem('datasets', FILE_OPEN); }));
for (const id of ['#fileDlg', '#dataDlg', '#newDlg', '#stratDlg', '#saveDlg']) {
  $(id).querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => $(id).close()));
  $(id).addEventListener('click', e => { const d = e.currentTarget; if (e.target !== d) return; const r = d.querySelector('.card').getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); });
}
$('#from').addEventListener('change', scheduleRun);
$('#to').addEventListener('change', scheduleRun);
$('#tf').addEventListener('change', e => { STRAT.timeframe = e.target.value; focusTrade = -1; scheduleRun(); });
$('#file').addEventListener('change', e => { const f = e.target.files[0]; if (f) loadFile(f); e.target.value = ''; });
let dragN = 0;
addEventListener('dragenter', e => { if ([...(e.dataTransfer.types || [])].includes('Files')) { dragN++; $('#drop').classList.add('on'); } });
addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('#drop').classList.remove('on'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); dragN = 0; $('#drop').classList.remove('on'); const f = e.dataTransfer.files[0]; if (f) loadFile(f); });

function useData(d, name, row) {
  RAW = d; FILE = name; CUR_DS = row || null; focusTrade = -1;
  if (d.symbol && d.symbol !== STRAT.symbol) { STRAT.symbol = d.symbol; STRAT.market = BT.marketFor(d.symbol); }
  setupDataBar(); renderBuilder(); renderDataSel(); runNow();
}
function loadFile(f) {
  if (f.size > 50 * 1024 * 1024) return toast('That file is over 50 MB. Split it into smaller date ranges.');
  const rd = new FileReader();
  rd.onload = () => {
    let d;
    try { d = BT.parseCSV(String(rd.result), f.name); } catch (err) { return toast('Could not read that file: ' + err.message); }
    useData(d, f.name, null);
    const src = detectSource(rd.result, f.name);
    if (!USER) addGuestFile(f.name, d, { source: src, size: f.size });
    renderHome();
    if (!USER) return toast('Loaded ' + d.t.length.toLocaleString() + ' bars from ' + f.name + '.' + (Store.available() ? ' An account keeps files.' : ''));
    const q = storageUse();
    if (q.used + f.size > q.quota) return toast('Loaded, but not saved to your account: it would go over your ' + fmtBytes(q.quota) + ' of storage (' + fmtBytes(q.used) + ' used). Delete some files to make room.');
    toast('Loaded ' + d.t.length.toLocaleString() + ' bars. Saving to your account…');
    Store.uploadDataset(f, { name: f.name.slice(0, 200), symbol: (d.symbol || '').slice(0, 20) || null, bar_seconds: d.barSec, bar_count: d.t.length,
      first_bar: new Date(d.t[0] * 1000).toISOString(), last_bar: new Date(d.t[d.t.length - 1] * 1000).toISOString(), size_bytes: f.size, source: src })
      .then(row => { SV.datasets.unshift(row); if (STORE_Q) STORE_Q.used = +STORE_Q.used + f.size; if (RAW === d) CUR_DS = row; renderDataSel(); renderHome(); fetchStorage(); toast('Saved ' + f.name + ' to your account.'); },
            err => toast('Loaded, but not saved to your account: ' + err.message));
  };
  rd.onerror = () => toast('Could not read that file.');
  rd.readAsText(f);
}

/* ---------- run + results ---------- */
function runNow() {
  if (!RAW) return;
  const a = $('#from').value, b = $('#to').value;
  const fromSec = a ? Date.parse(a + 'T00:00:00Z') / 1000 : null, toSec = b ? Date.parse(b + 'T23:59:59Z') / 1000 : null;
  try {
    const d = BT.slice(RAW, fromSec, toSec);
    LAST = BT.run(d, STRAT);
    if (focusTrade >= LAST.trades.length) focusTrade = -1;
    renderResults(LAST);
    updateChip(LAST);
    renderSumBar(LAST);
    if (window.Flow) Flow.setCounts(LAST.flow);
  } catch (err) {
    LAST = null;
    if (window.Flow) Flow.setCounts(null);
    renderSumBar(null, err.message);
    $('#results').innerHTML = `<div class="warn"><p>${esc(err.message)}</p></div>`;
  }
}

// The strip under the Strategy page: how the strategy does right now, with a way over to Results.
function renderSumBar(r, err) {
  const bar = $('#sumBar'); if (!bar) return;
  if (!r) { bar.innerHTML = `<span class="sb-msg">${esc(err || 'No results yet')}</span><button class="btn small" type="button" data-toresults>See results</button>`; return; }
  const st = r.stats;
  bar.innerHTML = `<span class="sb-net ${cls(st.net)}">${st.trades ? fmtMoney(st.net, true) : 'No trades'}</span>
    <span class="sb-k">${plural(st.trades, 'trade')}</span>${st.trades ? `<span class="sb-k">${fmtPct(st.winRate)} win rate</span><span class="sb-k">PF ${fmtNum(st.profitFactor)}</span><span class="sb-k">Max DD ${fmtPct(-st.maxDDPct)}</span>` : ''}
    ${r.warnings.length ? `<span class="sb-warn">${plural(r.warnings.length, 'warning')}</span>` : ''}
    <button class="btn small primary" type="button" data-toresults>See results</button>`;
  if (bar.style.position !== 'fixed') pinSum();
}
function tzFmt(sec, opts) { return new Date(sec * 1000).toLocaleString('en-GB', Object.assign({ timeZone: STRAT.session.tz, hour12: false }, opts)); }
const fmtWhen = sec => tzFmt(sec, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const priceDigits = () => Math.max(2, Math.round(-Math.log10(STRAT.market.pip)) + 1);

function renderResults(r) {
  const s = r.stats, tzName = (TZS.find(t => t[0] === STRAT.session.tz) || [0, STRAT.session.tz])[1];
  const warn = r.warnings.length ? `<div class="warn">${r.warnings.map(w => `<p>${esc(w)}</p>`).join('')}</div>` : '';
  if (!s.trades) {
    $('#results').innerHTML = warn + `<h2>No trades</h2><p class="empty">No Buy or Sell brick in the flowchart was reached in this period with these filters. Try a wider session window, more days, or a different period.</p>
      <div class="panel-title"><h2>Price</h2></div><div class="fig" id="pxFig"></div>${runsHTML()}`;
    drawPrice(r); bindRuns();
    return;
  }
  const kpi = (label, val, c = '') => `<div class="kpi"><span>${label}</span><b class="${c}">${val}</b></div>`;
  $('#results').innerHTML = warn + `
    <div class="headline"><span class="big ${cls(s.net)}">${fmtMoney(s.net, true)}</span>
      <span class="chip">${fmtPct(s.returnPct, true)} on ${fmtMoney(STRAT.account.balance)} · ${s.trades} trade${s.trades === 1 ? '' : 's'} · ${esc(STRAT.name || '')}</span>
      ${USER ? '<button class="btn small" type="button" id="saveRun" style="margin-left:auto" title="Keeps these numbers in Saved results below, and saves the strategy too">Save this result</button>' : ''}</div>
    <div class="kpis">
      ${kpi('Trades (long / short)', s.trades + ' <span style="font-size:13px;color:var(--mute);font-weight:400">(' + s.longs + ' / ' + s.shorts + ')</span>')}
      ${kpi('Win rate', fmtPct(s.winRate))}
      ${kpi('Profit factor', fmtNum(s.profitFactor), cls(s.profitFactor - 1))}
      ${kpi('Max drawdown', fmtMoney(-s.maxDD) + ' <span style="font-size:13px;font-weight:400">(' + fmtPct(-s.maxDDPct) + ')</span>', s.maxDD > 0 ? 'neg' : '')}
      ${kpi('Average per trade', fmtMoney(s.expectancy, true), cls(s.expectancy))}
      ${kpi('Average R', isFinite(s.avgR) ? fmtNum(s.avgR) + 'R' : '–', cls(s.avgR))}
    </div>
    <div class="panel-title"><h2>Balance</h2><span class="chip">Marked to market at each bar's close; drawdown below</span></div>
    <div class="fig" id="eqFig"></div><div class="fig small" id="ddFig" style="margin-top:6px"></div>
    <div class="panel-title"><h2>Price and trades</h2><span class="chip" id="pxNote"></span></div>
    <div class="fig" id="pxFig" style="min-height:320px"></div>
    <div class="panel-title"><h2>Details</h2></div>
    <div class="stats">
      <div><span>Ending balance</span><b class="num">${fmtMoney(s.end)}</b></div>
      <div><span>Total pips</span><b class="num ${cls(s.pips)}">${fmtNum(s.pips, 1)}</b></div>
      <div><span>Average win</span><b class="num pos">${fmtMoney(s.avgWin)}</b></div>
      <div><span>Average loss</span><b class="num neg">${fmtMoney(s.avgLoss)}</b></div>
      <div><span>Best trade</span><b class="num ${cls(s.best)}">${fmtMoney(s.best, true)}</b></div>
      <div><span>Worst trade</span><b class="num ${cls(s.worstTrade)}">${fmtMoney(s.worstTrade, true)}</b></div>
      <div><span>Longest losing streak</span><b class="num">${s.worstStreak}</b></div>
      <div><span>Average bars held</span><b class="num">${fmtNum(s.avgBars, 1)}</b></div>
    </div>
    <div class="panel-title"><h2>Trades</h2><span><span class="chip">Times in ${esc(tzName)} · click a row to see it on the chart</span> <button class="btn small" type="button" id="copyTrades">Copy as CSV</button></span></div>
    <div class="scroll" style="max-height:480px"><table><thead><tr><th class="n">#</th><th>Side</th><th>Entry</th><th class="n">Price</th><th>Exit</th><th class="n">Price</th><th>Reason</th><th class="n">Lots</th><th class="n">Pips</th><th class="n">R</th><th class="n">P&amp;L</th><th class="n">Balance</th></tr></thead>
    <tbody id="tradeRows">${r.trades.slice(0, 2000).map((t, i) => `<tr data-i="${i}"${i === focusTrade ? ' class="sel"' : ''}><td class="n">${i + 1}</td><td>${t.dir > 0 ? 'Long' : 'Short'}</td><td>${esc(fmtWhen(t.entryTime))}</td><td class="n">${t.entry.toFixed(priceDigits())}</td><td>${esc(fmtWhen(t.exitTime))}${t.intrabar ? ' bar' : ''}</td><td class="n">${t.exit.toFixed(priceDigits())}</td><td>${esc(t.reason)}</td><td class="n">${t.lots.toFixed(2)}</td><td class="n ${cls(t.pips)}">${fmtNum(t.pips, 1)}</td><td class="n">${isFinite(t.r) ? fmtNum(t.r) : '–'}</td><td class="n ${cls(t.pnl)}">${fmtMoney(t.pnl, true)}</td><td class="n">${fmtMoney(t.balance)}</td></tr>`).join('')}</tbody></table></div>
    ${r.trades.length > 2000 ? `<p class="hint">Showing the first 2,000 of ${r.trades.length.toLocaleString()} trades. Copy as CSV includes all of them.</p>` : ''}
    <p class="foot">Signals are read on each bar's close and filled at the next bar's open, so the test never uses future prices. Prices are treated as bid: longs pay the spread on entry, shorts on exit. Slippage is charged on entries and stop exits. Bars only show open, high, low and close, so when one bar touches both the stop and the target the order inside the bar is unknown; the setting under Exits decides it. Past results do not predict future returns, and this is not financial advice.</p>${runsHTML()}`;
  $('#tradeRows').addEventListener('click', e => { const tr = e.target.closest('tr'); if (!tr) return; const i = +tr.dataset.i; focusTrade = focusTrade === i ? -1 : i; document.querySelectorAll('#tradeRows tr.sel').forEach(x => x.classList.remove('sel')); if (focusTrade >= 0) tr.classList.add('sel'); drawPrice(LAST); $('#pxFig').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
  $('#copyTrades').addEventListener('click', () => copy(['n,side,entry_time_utc,entry,exit_time_utc,exit,reason,lots,pips,r,pnl,balance'].concat(r.trades.map((t, i) => [i + 1, t.dir > 0 ? 'long' : 'short', new Date(t.entryTime * 1000).toISOString(), t.entry, new Date(t.exitTime * 1000).toISOString(), t.exit, t.reason, t.lots, t.pips.toFixed(1), isFinite(t.r) ? t.r.toFixed(3) : '', t.pnl.toFixed(2), t.balance.toFixed(2)].join(','))).join('\n'), 'Trades copied as CSV.'));
  drawEquity(r); drawPrice(r); bindRuns();
  const sr = document.getElementById('saveRun');
  if (sr) sr.addEventListener('click', () => {
    const st = r.stats, keep = ['trades', 'longs', 'shorts', 'net', 'returnPct', 'winRate', 'profitFactor', 'maxDD', 'maxDDPct', 'expectancy', 'avgR', 'pips', 'bars', 'barSec'];
    const stats = {}; keep.forEach(k => stats[k] = isFinite(st[k]) ? st[k] : (st[k] === Infinity ? 'inf' : null));
    busy(sr, true);
    // A result is only useful with its strategy, so save (or update) the strategy first.
    const first = saveState() === 'saved' ? Promise.resolve() : saveNow(false, true).then(() => { if (SAVE_ERR) throw new Error(SAVE_ERR); });
    first.then(() => Store.saveRun({ strategy_name: (STRAT.name || 'Strategy').slice(0, 120), strategy: STRAT, dataset_id: CUR_DS ? CUR_DS.id : null, dataset_name: String(FILE).slice(0, 200),
      period_from: $('#from').value || null, period_to: $('#to').value || null, stats })
      .then(row => { SV.runs.unshift(row); renderResults(LAST); toast('Saved this result and the strategy “' + (STRAT.name || 'Strategy') + '” to your account.'); }, err => { busy(sr, false); toast('Could not save the result: ' + err.message); }));
  });
}

function runsHTML() {
  if (!USER) return '';
  if (!SV.runs.length) return `<div class="panel-title"><h2>Saved results</h2></div><p class="hint">Results you save appear here, so you can compare strategies and periods side by side.</p>`;
  const pf = v => v === 'inf' ? '∞' : fmtNum(v);
  return `<div class="panel-title"><h2>Saved results</h2><span class="chip">${SV.runs.length} saved · Open loads the rules and file back in</span></div>
  <div class="scroll"><table class="runs"><thead><tr><th>Saved</th><th>Strategy</th><th>Data</th><th>Period</th><th class="n">Trades</th><th class="n">Net</th><th class="n">Return</th><th class="n">Win rate</th><th class="n">Profit factor</th><th class="n">Max DD</th><th></th></tr></thead><tbody>
  ${SV.runs.map(x => { const t = x.stats || {}; return `<tr data-run="${esc(x.id)}"><td>${esc(new Date(x.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}</td><td>${esc(x.strategy_name)}</td><td>${esc(x.dataset_name || '')}</td>
    <td>${esc((x.period_from || '') + (x.period_to ? ' – ' + x.period_to : ''))}</td><td class="n">${esc(t.trades ?? '–')}</td><td class="n ${cls(t.net)}">${fmtMoney(t.net, true)}</td><td class="n ${cls(t.returnPct)}">${fmtPct(t.returnPct, true)}</td>
    <td class="n">${fmtPct(t.winRate)}</td><td class="n">${pf(t.profitFactor)}</td><td class="n">${fmtPct(-t.maxDDPct)}</td>
    <td><button class="btn link" type="button" data-openrun>Open</button><button class="btn x" type="button" data-delrun aria-label="Delete this result">×</button></td></tr>`; }).join('')}
  </tbody></table></div>`;
}
function bindRuns() {
  const tb = document.querySelector('table.runs'); if (!tb) return;
  tb.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const id = b.closest('tr').dataset.run, run = SV.runs.find(x => x.id === id); if (!run) return;
    if (b.dataset.delrun != null) return confirmClick(b, () => Store.deleteRun(id).then(() => { SV.runs = SV.runs.filter(x => x.id !== id); renderResults(LAST); toast('Result deleted.'); }, err => toast('Could not delete: ' + err.message)));
    if (b.dataset.openrun != null) {
      STRAT = BT.normalize(run.strategy); CUR_ID = (SV.strategies.find(x => x.name === run.strategy_name) || {}).id || null; focusTrade = -1;
      const setDates = () => { if (run.period_from) $('#from').value = run.period_from; if (run.period_to) $('#to').value = run.period_to; };
      const ds = run.dataset_id && SV.datasets.find(x => x.id === run.dataset_id);
      if (ds && (!CUR_DS || CUR_DS.id !== ds.id)) Store.downloadDataset(ds).then(t => { useData(BT.parseCSV(t, ds.name), ds.name, ds); setDates(); runNow(); toast('Opened the saved result.'); }, err => toast('Could not open its file: ' + err.message));
      else { renderBuilder(); setDates(); runNow(); toast(run.dataset_id && !ds ? 'Opened the rules; its price file was deleted.' : 'Opened the saved result.'); }
      scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
}

/* ---------- accounts ---------- */
function renderAccount() {
  // Signing in and creating an account happen on the landing page only. The top bar here holds the
  // account links, and on the home page the tour and the Continue button (the home page has no header).
  const a = $('#acct'), home = VIEW === 'home';
  const go = home ? `<button class="btn link" type="button" id="tourBtn">Take the tour</button>` : '';
  const cont = home ? `<button class="btn primary" type="button" id="openWork">${STRAT && STRAT.name ? 'Continue “' + esc(STRAT.name) + '”' : 'Open the backtester'}</button>` : '';
  const who = !Store.available() ? `<span class="acct-note">Saved in this browser only</span>`
    : USER ? `<button class="btn link" type="button" id="acctBtn" title="Account settings">${esc(USER.email || 'Account')}</button><button class="btn small" type="button" id="signOut">Sign out</button>`
    : `<span class="acct-note">Saved in this browser only</span>`;
  a.innerHTML = who + go + cont;
}
$('#acct').addEventListener('click', e => {
  if (e.target.id === 'acctBtn') openAuth('account');
  if (e.target.id === 'signOut') Store.signOut().then(leaveToLanding, err => toast(err.message));
  if (e.target.id === 'tourBtn') tourStart();
  if (e.target.id === 'openWork') showView('work');
});
// After signing out, fade to black and go back to the landing page, which fades in from black.
function leaveToLanding(to = '/') {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.classList.remove('arrive'); document.documentElement.classList.add('leave');
  setTimeout(() => { location.href = to; }, reduce ? 0 : 350);
}
let AUTH_MODE = 'account';
const AUTH = {
  newpw: { title: 'Choose a new password', lead: 'Enter a new password for your account.', go: 'Save password', links: [] },
  account: { title: 'Your account', lead: '', go: 'Change password', links: [['delete', 'Delete my account']] },
  delete: { title: 'Delete your account', lead: 'This permanently deletes your account and everything saved to it: strategies, price files and results. It cannot be undone. Enter your password to confirm.', go: 'Delete my account', links: [['account', 'Cancel']] }
};
function openAuth(mode, msg) {
  AUTH_MODE = mode; const m = AUTH[mode], dlg = $('#authDlg');
  $('#authTitle').textContent = m.title; $('#authLead').textContent = m.lead; $('#authGo').textContent = m.go; $('#authGo').disabled = false;
  const noEmail = mode === 'newpw' || mode === 'account' || mode === 'delete';
  $('#emailRow').style.display = noEmail ? 'none' : ''; $('#authEmail').required = !noEmail;
  $('#pwRow').style.display = mode === 'reset' || mode === 'account' ? 'none' : ''; $('#authPw').required = mode !== 'reset' && mode !== 'account';
  $('#pwLabel').firstChild.textContent = mode === 'delete' ? 'Your password' : mode === 'newpw' ? 'New password' : 'Password';
  $('#authPw').autocomplete = mode === 'in' || mode === 'delete' ? 'current-password' : 'new-password'; $('#authPw').value = '';
  if (mode === 'account') $('#authLead').textContent = 'Signed in as ' + (USER ? USER.email : '') + '. ' + plural(SV.strategies.length, 'strategy', 'strategies') + ', ' + plural(SV.datasets.length, 'price file') + ' and ' + plural(SV.runs.length, 'saved result') + '. Storage: ' + fmtBytes(storageUse().used) + ' of ' + fmtBytes(storageUse().quota) + ' used (' + qPct(storageUse().pct) + ').';
  $('#authGo').classList.toggle('danger', mode === 'delete');
  $('#legal').style.display = mode === 'up' ? '' : 'none';
  $('#authLinks').innerHTML = m.links.map(([k, t]) => `<button class="btn link" type="button" data-mode="${k}">${esc(t)}</button>`).join('');
  const am = $('#authMsg'); am.textContent = msg || ''; am.className = 'dlg-msg';
  if (!dlg.open || dlg._closing) dlg.showModal();
  (mode === 'newpw' || mode === 'delete' ? $('#authPw') : mode === 'account' ? $('#authGo') : $('#authEmail')).focus();
}
$('#authLinks').addEventListener('click', e => { const b = e.target.closest('[data-mode]'); if (b) openAuth(b.dataset.mode); });
$('#authClose').addEventListener('click', () => $('#authDlg').close());
$('#authGo').addEventListener('animationend', e => e.currentTarget.classList.remove('nope'));
// Clicking the dimmed backdrop closes the pop-up, as on the landing page.
$('#authDlg').addEventListener('click', e => { const d = e.currentTarget; if (e.target !== d) return;
  const r = d.querySelector('.card').getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); });
$('#authForm').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('#authEmail').value.trim(), pw = $('#authPw').value, msg = $('#authMsg'), go = $('#authGo');
  const say = (t, ok) => { msg.textContent = t; msg.className = 'dlg-msg'; void msg.offsetWidth; msg.className = 'dlg-msg ' + (ok ? 'good' : 'bad');
    if (!ok) { go.classList.remove('nope'); void go.offsetWidth; go.classList.add('nope'); } };
  go.disabled = true;
  try {
    if (AUTH_MODE === 'newpw') { await Store.updatePassword(pw); $('#authDlg').close(); toast('Password updated.'); }
    else if (AUTH_MODE === 'account') { openAuth('newpw'); go.disabled = false; return; }
    else if (AUTH_MODE === 'delete') {
      say('Deleting your files and account…', true);
      await Store.deleteAccount(pw);
      USER = null; renderAccount(); await refreshAll(); $('#authDlg').close(); toast('Your account and everything saved to it have been deleted.');
    }
  } catch (err) { say(err.message, false); }
  go.disabled = false;
});
// Coming back home re-reads strategies and files, so home always shows what the database holds.
let refreshing = null;
function refreshLists() {
  if (!USER || refreshing) return refreshing;
  refreshing = Promise.allSettled([Store.listStrategies(), Store.listDatasets()]).then(([a, b]) => {
    if (a.status === 'fulfilled') { SV.strategies = a.value || []; LOAD_ERR.strategies = ''; } else LOAD_ERR.strategies = a.reason.message;
    if (b.status === 'fulfilled') { SV.datasets = b.value || []; LOAD_ERR.datasets = ''; } else LOAD_ERR.datasets = b.reason.message;
    refreshing = null; renderHome(); fetchStorage();
  });
  return refreshing;
}
async function refreshAll() {
  if (!USER) { SV.strategies = []; SV.datasets = []; SV.runs = []; SV.folders = []; CUR_ID = null; CUR_DS = null; STORE_Q = null; G = gState(); }
  else {
    // Folders need the latest setup.sql; until it has been run the home page simply works without them.
    const fl = Store.listFolders().then(r => { FOLDERS_OK = true; return r || []; }, () => { FOLDERS_OK = false; return []; });
    // Each list loads on its own, so one failing (say, saved results) can't blank the others.
    const [a, b, c, d] = await Promise.allSettled([Store.listStrategies(), Store.listDatasets(), Store.listRuns(), fl]);
    const val = (r, key) => { if (r.status === 'fulfilled') { LOAD_ERR[key] = ''; return r.value || []; } LOAD_ERR[key] = (r.reason && r.reason.message) || String(r.reason); console.error('Loading ' + key + ' failed:', r.reason); return SV[key] || []; };
    SV.strategies = val(a, 'strategies'); SV.datasets = val(b, 'datasets'); SV.runs = val(c, 'runs'); SV.folders = val(d, 'folders');
    if (LOAD_ERR.strategies || LOAD_ERR.datasets) toast('Could not load your saved items: ' + (LOAD_ERR.strategies || LOAD_ERR.datasets));
    if (!CUR_ID) { let k = ''; try { k = localStorage.getItem('bt.curId') || ''; } catch (e) {} if (SV.strategies.some(r => r.id === k)) CUR_ID = k; }
  }
  renderBuilder(); renderDataSel(); renderHome(); if (LAST) renderResults(LAST);
  fetchStorage();
  if (sampleHidden() && FILE === SAMPLE_NAME) noData();
  if (!RAW && SAMPLE_META) { const c = (sampleHidden() ? dataChoices() : [{ id: 'sample' }])[0]; if (c) useDataset(c.id); }
}
function onAuth(event, user) {
  const changed = (user && user.id) !== (USER && USER.id);
  USER = user; renderAccount(); renderHome();
  if (event === 'PASSWORD_RECOVERY') openAuth('newpw');
  if (changed) refreshAll();
}


/* ---------- charts ---------- */
const NS = 'http://www.w3.org/2000/svg';
const observers = {};
function mountChart(id, draw) {
  const fig = document.getElementById(id); if (!fig) return;
  fig.innerHTML = `<svg role="img"></svg><div class="tip"></div>`;
  const svg = fig.querySelector('svg'), tip = fig.querySelector('.tip');
  const go = () => { const W = fig.clientWidth, H = fig.clientHeight; if (W > 0 && H > 0) draw(svg, tip, W, H); };
  if (observers[id]) observers[id].disconnect();
  observers[id] = new ResizeObserver(go); observers[id].observe(fig);
  go();
}
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim() || '#888';
function axisLabels(minV, maxV, H, padT, padB, fmt, W) {
  let out = ''; const steps = 4;
  for (let k = 0; k <= steps; k++) { const v = minV + (maxV - minV) * k / steps, y = H - padB - (H - padT - padB) * k / steps;
    out += `<line x1="0" x2="${W}" y1="${y}" y2="${y}" stroke="var(--line)" stroke-width="1"/><text x="${W - 4}" y="${k === steps ? y + 12 : y - 4}" text-anchor="end" font-size="11" fill="var(--mute)">${esc(fmt(v))}</text>`; }
  return out;
}
function dateTicks(t, a, b, x, H, W) {
  const n = b - a + 1, want = Math.max(2, Math.floor(W / 120)); let out = '';
  for (let k = 0; k < want; k++) { const i = Math.round(a + (n - 1) * (k + 0.5) / want);
    const short = t[b] - t[a] < 2.5 * 86400, label = short ? tzFmt(t[i], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : tzFmt(t[i], { day: 'numeric', month: 'short' });
    out += `<text x="${x(i)}" y="${H - 4}" text-anchor="middle" font-size="11" fill="var(--mute)">${esc(label)}</text>`; }
  return out;
}

function drawEquity(r) {
  const eq = r.equity, t = r.data.t, n = eq.length, start = STRAT.account.balance;
  mountChart('eqFig', (svg, tip, W, H) => {
    const padT = 18, padB = 20, padR = 64, cw = W - padR;
    let lo = Math.min(start, ...eq), hi = Math.max(start, ...eq); if (hi === lo) { hi += 1; lo -= 1; } const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const x = i => (i / Math.max(1, n - 1)) * (cw - 1), y = v => padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo));
    let d = ''; for (let i = 0; i < n; i++) d += (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(eq[i]).toFixed(1);
    const end = eq[n - 1];
    svg.innerHTML = axisLabels(lo, hi, H, padT, padB, v => '$' + Math.round(v).toLocaleString(), W)
      + `<line x1="0" x2="${cw}" y1="${y(start)}" y2="${y(start)}" stroke="var(--mute)" stroke-dasharray="4 4"/>`
      + `<path d="${d}" fill="none" stroke="${end >= start ? 'var(--up)' : 'var(--down)'}" stroke-width="2"/>` + dateTicks(t, 0, n - 1, x, H, cw)
      + `<line id="eqx" y1="${padT}" y2="${H - padB}" stroke="var(--mute)" opacity="0"/>`;
    svg.setAttribute('aria-label', 'Balance from ' + fmtMoney(start) + ' to ' + fmtMoney(end));
    svg.onpointermove = e => { const b = svg.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round((e.clientX - b.left) / cw * (n - 1))));
      const ln = svg.querySelector('#eqx'); ln.setAttribute('x1', x(i)); ln.setAttribute('x2', x(i)); ln.setAttribute('opacity', 1);
      tip.textContent = fmtWhen(t[i]) + ' · ' + fmtMoney(eq[i]); tip.style.opacity = 1; tip.style.left = Math.min(W - tip.offsetWidth - 4, Math.max(4, x(i) + 8)) + 'px'; tip.style.top = '8px'; };
    svg.onpointerleave = () => { tip.style.opacity = 0; const ln = svg.querySelector('#eqx'); if (ln) ln.setAttribute('opacity', 0); };
  });
  mountChart('ddFig', (svg, tip, W, H) => {
    let peak = start; const dd = Array.from(eq, v => { peak = Math.max(peak, v); return peak > 0 ? (v - peak) / peak * 100 : 0; });
    const lo = Math.min(-0.01, ...dd), x = i => (i / Math.max(1, n - 1)) * (W - 1), y = v => 4 + (H - 8) * (v / lo);
    let d = 'M0,' + y(0); for (let i = 0; i < n; i++) d += 'L' + x(i).toFixed(1) + ',' + y(dd[i]).toFixed(1); d += 'L' + x(n - 1) + ',' + y(0) + 'Z';
    svg.innerHTML = `<path d="${d}" fill="var(--down)" opacity=".22"/><text x="${W - 4}" y="${H - 6}" text-anchor="end" font-size="11" fill="var(--mute)">deepest ${esc(fmtPct(lo))}</text><text x="4" y="14" font-size="11" fill="var(--mute)">Drawdown</text>`;
    svg.setAttribute('aria-label', 'Deepest drawdown ' + fmtPct(lo));
  });
}

function drawPrice(r) {
  const d = r.data, n = d.t.length, tr = r.trades;
  let a = 0, b = n - 1;
  if (focusTrade >= 0 && tr[focusTrade]) { const T = tr[focusTrade], span = Math.max(30, (T.exitIdx - T.entryIdx) * 3); a = Math.max(0, T.entryIdx - span); b = Math.min(n - 1, T.exitIdx + span); }
  const note = document.getElementById('pxNote');
  if (note) note.innerHTML = focusTrade >= 0 ? `Trade ${focusTrade + 1} · <button class="btn link" type="button" id="showAll">Show all bars</button>` : 'All bars · ▲ long entry, ▼ short entry, ● exit';
  const sa = document.getElementById('showAll'); if (sa) sa.onclick = () => { focusTrade = -1; document.querySelectorAll('#tradeRows tr.sel').forEach(x => x.classList.remove('sel')); drawPrice(LAST); };
  mountChart('pxFig', (svg, tip, W, H) => {
    const padT = 18, padB = 20, padR = 58, cw = W - padR;
    let lo = Infinity, hi = -Infinity; for (let i = a; i <= b; i++) { lo = Math.min(lo, d.l[i]); hi = Math.max(hi, d.h[i]); }
    const F = focusTrade >= 0 ? tr[focusTrade] : null;
    if (F) for (const v of [F.stop, F.target]) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = (hi - lo) * 0.06 || 0.001; lo -= pad; hi += pad;
    const cnt = b - a + 1, x = i => ((i - a + 0.5) / cnt) * cw, y = v => padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo));
    const dg = priceDigits();
    let g = axisLabels(lo, hi, H, padT, padB, v => v.toFixed(dg), W);
    if (cnt <= 260) {
      const bw = Math.max(1, cw / cnt * 0.65);
      for (let i = a; i <= b; i++) { const up = d.c[i] >= d.o[i], col = up ? 'var(--up)' : 'var(--ink)';
        g += `<line x1="${x(i)}" x2="${x(i)}" y1="${y(d.h[i])}" y2="${y(d.l[i])}" stroke="${col}" stroke-width="1" opacity=".75"/><rect x="${x(i) - bw / 2}" y="${Math.min(y(d.o[i]), y(d.c[i]))}" width="${bw}" height="${Math.max(1, Math.abs(y(d.o[i]) - y(d.c[i])))}" fill="${up ? 'var(--bg)' : col}" stroke="${col}" stroke-width="1"/>`; }
    } else {
      let p = ''; for (let i = a; i <= b; i++) p += (i === a ? 'M' : 'L') + x(i).toFixed(1) + ',' + y(d.c[i]).toFixed(1);
      g += `<path d="${p}" fill="none" stroke="var(--ink)" stroke-width="1.2" opacity=".8"/>`;
    }
    if (F) {
      const x1 = x(F.entryIdx), x2 = x(F.exitIdx);
      if (isFinite(F.stop)) g += `<line x1="${x1}" x2="${x2}" y1="${y(F.stop)}" y2="${y(F.stop)}" stroke="var(--down)" stroke-dasharray="5 4"/><text x="${x2 + 4}" y="${y(F.stop) + 4}" font-size="11" fill="var(--down)">stop</text>`;
      if (isFinite(F.target)) g += `<line x1="${x1}" x2="${x2}" y1="${y(F.target)}" y2="${y(F.target)}" stroke="var(--up)" stroke-dasharray="5 4"/><text x="${x2 + 4}" y="${y(F.target) + 4}" font-size="11" fill="var(--up)">target</text>`;
    }
    tr.forEach((T, k) => {
      if (T.exitIdx < a || T.entryIdx > b) return;
      const col = T.pnl > 0 ? 'var(--up)' : 'var(--down)', ex = x(T.entryIdx), ey = y(T.entry), xx = x(T.exitIdx), xy = y(T.exit), s = k === focusTrade ? 8 : 6;
      g += `<line x1="${ex}" x2="${xx}" y1="${ey}" y2="${xy}" stroke="${col}" stroke-width="${k === focusTrade ? 2 : 1.2}" stroke-dasharray="3 3"/>`;
      g += T.dir > 0 ? `<path d="M${ex},${ey - s} L${ex - s},${ey + s} L${ex + s},${ey + s}Z" fill="${col}" data-t="${k}"/>` : `<path d="M${ex},${ey + s} L${ex - s},${ey - s} L${ex + s},${ey - s}Z" fill="${col}" data-t="${k}"/>`;
      g += `<circle cx="${xx}" cy="${xy}" r="${s * 0.6}" fill="var(--bg)" stroke="${col}" stroke-width="2" data-t="${k}"/>`;
    });
    g += dateTicks(d.t, a, b, x, H, cw);
    svg.innerHTML = g;
    svg.setAttribute('aria-label', 'Price chart with ' + tr.length + ' trades');
    svg.onpointermove = e => { const el = e.target.closest('[data-t]'); if (!el) { tip.style.opacity = 0; return; } const T = tr[+el.dataset.t];
      tip.textContent = `#${+el.dataset.t + 1} ${T.dir > 0 ? 'Long' : 'Short'} · ${fmtMoney(T.pnl, true)} · ${T.reason}`; tip.style.opacity = 1;
      const bb = svg.getBoundingClientRect(); tip.style.left = Math.min(W - tip.offsetWidth - 4, e.clientX - bb.left + 10) + 'px'; tip.style.top = Math.max(4, e.clientY - bb.top - 30) + 'px'; };
    svg.onpointerleave = () => tip.style.opacity = 0;
    svg.onclick = e => { const el = e.target.closest('[data-t]'); if (!el) return; focusTrade = +el.dataset.t; document.querySelectorAll('#tradeRows tr').forEach(rw => rw.classList.toggle('sel', +rw.dataset.i === focusTrade)); drawPrice(LAST); };
  });
}

/* ---------- home: strategies and CSV uploads, sorted into folders ---------- */
// Signed in, folders live in the `folders` table and each strategy / CSV row has a folder_id.
// As a guest, folders and where strategies sit are kept in this browser; CSVs last for the visit.
const SECS = { strategies: { title: 'Strategies', one: 'strategy', many: 'strategies' }, datasets: { title: 'CSV uploads', one: 'file', many: 'files' } };
const svgI = (d, s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const FOLDER_D = '<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/>';
const I = {
  folder: svgI(FOLDER_D), addf: svgI(FOLDER_D + '<path d="M12 11v5M9.5 13.5h5"/>'),
  file: svgI('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>'),
  strat: svgI('<path d="M4 19h16"/><path d="M5 15l4-5 4 3 6-7"/>'),
  chev: svgI('<path d="M6 9l6 6 6-6"/>', 16), pen: svgI('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  move: svgI('<path d="M5 12h14M13 6l6 6-6 6"/>'), trash: svgI('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'),
  top: svgI('<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>')
};
SV.folders = [];
let FOLDERS_OK = true;                 // false when signed in but setup.sql has not added the folders table yet
const GUEST_FILES = [], GFILE_PLACE = {};
let SAMPLE_META = null, gfN = 0, EDITING = null, VIEW = document.documentElement.classList.contains('view-work') ? 'work' : 'home';
const GKEY = 'bt.folders', SHUT_KEY = 'bt.shut';
function gState() { try { const g = JSON.parse(localStorage.getItem(GKEY) || 'null'); if (g && Array.isArray(g.folders)) return { folders: g.folders, place: g.place || {} }; } catch (e) {} return { folders: [], place: {} }; }
function gSave() { try { localStorage.setItem(GKEY, JSON.stringify(G)); } catch (e) { toast('This browser blocked saving folders.'); } }
let G = gState();
let SHUT = new Set(); try { SHUT = new Set(JSON.parse(localStorage.getItem(SHUT_KEY) || '[]')); } catch (e) {}
const saveShut = () => { try { localStorage.setItem(SHUT_KEY, JSON.stringify([...SHUT])); } catch (e) {} };
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const shortDate = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const dsMeta = r => [r.symbol, r.bar_seconds && tfLabel(r.bar_seconds), r.bar_count && r.bar_count.toLocaleString() + ' bars'].filter(Boolean).join(' · ');

function allFolders() { return USER ? SV.folders : G.folders; }
function folders(sec) { return allFolders().filter(f => f.section === sec); }
function folderById(id) { return id ? allFolders().find(f => f.id === id) || null : null; }
function items(sec) {
  if (sec === 'strategies') {
    if (USER) return SV.strategies.map(r => ({ id: r.id, name: r.name, folder: r.folder_id || null, meta: 'Edited ' + shortDate(r.updated_at), cur: r.id === CUR_ID }));
    return Object.keys(savedList()).map(k => ({ id: k, name: k, folder: G.place['s:' + k] || null, meta: 'In this browser' }));
  }
  if (USER) return SV.datasets.map(r => ({ id: r.id, name: r.name, folder: r.folder_id || null, meta: dsMeta(r), cur: !!(CUR_DS && CUR_DS.id === r.id) }));
  return GUEST_FILES.map(f => ({ id: f.id, name: f.name, folder: GFILE_PLACE[f.id] || null, meta: dsMeta(f.meta) + ' · this visit only', cur: RAW === f.data }));
}
// true when folder `fid` is `anc` or sits somewhere inside it
function isInside(fid, anc) { let p = fid, n = 0; while (p && n++ < 64) { if (p === anc) return true; const f = folderById(p); p = f ? f.parent_id : null; } return false; }

const ib = (act, label, icon) => `<button class="ib" type="button" data-act="${act}" aria-label="${esc(label)}" title="${esc(label)}">${icon}</button>`;
function tree(sec, parent, fs, its) {
  const known = new Set(fs.map(f => f.id)), at = id => known.has(id) ? id : null;
  return fs.filter(f => at(f.parent_id) === parent).sort(byName).map(f => folderNode(sec, f, fs, its)).join('') +
         its.filter(i => at(i.folder) === parent).sort(byName).map(i => itemRow(sec, i)).join('');
}
function countIn(id, fs, its, n = 0) { if (n > 64) return 0; return its.filter(i => i.folder === id).length + fs.filter(f => f.parent_id === id).reduce((s, f) => s + countIn(f.id, fs, its, n + 1), 0); }
function folderNode(sec, f, fs, its) {
  const shut = SHUT.has(f.id), n = countIn(f.id, fs, its), S = SECS[sec];
  return `<li class="node${shut ? ' shut' : ''}" role="treeitem" aria-expanded="${!shut}">
    <div class="row folder" draggable="true" data-kind="folder" data-id="${esc(f.id)}" data-sec="${sec}">
      <button class="tw" type="button" data-act="toggle" aria-label="${shut ? 'Open' : 'Close'} ${esc(f.name)}">${I.chev}</button><span class="ic">${I.folder}</span>
      ${EDITING === f.id ? `<input class="ren" type="text" value="${esc(f.name)}" maxlength="80" aria-label="Folder name">` : `<button class="nm" type="button" data-act="toggle">${esc(f.name)}</button>`}
      <span class="meta">${n ? plural(n, S.one, S.many) : 'Empty'}</span>
      <span class="acts">${ib('sub', 'New folder inside', I.addf)}${ib('rename', 'Rename', I.pen)}${ib('move', 'Move to…', I.move)}${ib('del', 'Delete folder', I.trash)}</span>
    </div>
    <ul role="group">${tree(sec, f.id, fs, its) || `<li class="empty-note">Empty. Drag ${S.many} or folders here.</li>`}</ul></li>`;
}
function itemRow(sec, it) {
  return `<li role="treeitem"><div class="row item${it.cur ? ' cur' : ''}"${it.fixed ? '' : ' draggable="true"'} data-kind="item" data-id="${esc(it.id)}" data-sec="${sec}" data-folder="${esc(it.folder || '')}">
    <span class="tw none"></span><span class="ic">${sec === 'strategies' ? I.strat : I.file}</span>
    <button class="nm" type="button" data-act="open" title="${sec === 'datasets' ? 'Details for' : 'Open'} ${esc(it.name)}">${esc(it.name)}</button><span class="meta">${esc(it.meta)}</span>
    <span class="acts">${it.fixed ? (it.id === 'sample' ? ib('del', 'Remove the sample', I.trash) : '') : (sec === 'datasets' ? ib('details', 'Details and rename', I.pen) : '') + ib('move', 'Move to…', I.move) + ib('del', 'Delete', I.trash)}</span></div></li>`;
}
function secHTML(sec) {
  const S = SECS[sec], its = items(sec), fs = folders(sec), canFold = !USER || FOLDERS_OK;
  const tools = (canFold ? `<button class="btn small" type="button" data-act="newfolder" data-sec="${sec}">New folder</button>` : '') +
    (sec === 'strategies' ? '<button class="btn small" type="button" data-act="newstrat">New strategy</button>' : '<button class="btn small" type="button" data-act="upload">Upload CSV</button>');
  const note = (USER && LOAD_ERR[sec] ? `<p class="box-note err">Could not load your ${S.many}: ${esc(LOAD_ERR[sec])}</p>` : '') +
    (sec === 'datasets' && sampleHidden() ? '<p class="box-note">The simulated sample is removed. <button class="btn link" type="button" data-act="restoresample" style="min-height:0">Bring it back</button></p>' : '') +
    (USER && !FOLDERS_OK ? '<p class="box-note">Folders switch on once the database has been updated with the latest setup.sql.</p>' : '');
  const sample = sec === 'datasets' && !sampleHidden() ? itemRow(sec, { id: 'sample', name: 'Sample: simulated EURUSD, 15m', meta: 'Built in · not real prices', cur: FILE === SAMPLE_NAME, fixed: true }) : '';
  const local = sec === 'strategies' && USER ? Object.keys(savedList()).length : 0;
  const imp = local ? `<p class="box-note">${plural(local, 'strategy is', 'strategies are')} saved only in this browser. <button class="btn link" type="button" data-act="import" style="min-height:0">Add ${local === 1 ? 'it' : 'them'} to your account</button></p>` : '';
  const empty = its.length || fs.length ? '' : `<li class="empty-note">${sec === 'strategies'
    ? 'No saved strategies yet. Press New strategy to start from a preset, or Continue to keep building the sample. Saved ones appear here' + (USER ? ', and folders keep them tidy.' : '.')
    : 'No CSVs yet. Upload one, or drop a file anywhere on this page.'}</li>`;
  const quota = sec === 'datasets' && USER ? quotaHTML() : '';
  return `<section class="box" id="sec-${sec}" data-sec="${sec}" aria-labelledby="h-${sec}"><div class="box-head"><h2 id="h-${sec}">${S.title}</h2><span class="count">${plural(its.length, S.one, S.many)}</span><div class="tools">${tools}</div></div>${quota}${note}${imp}
    <ul class="tree" role="tree" aria-labelledby="h-${sec}">${sample}${tree(sec, null, fs, its)}${empty}</ul></section>`;
}
function renderHome() {
  const h = $('#home'); if (!h || VIEW !== 'home') return;
  renderAccount();
  h.innerHTML = `<div class="home-main"><h2 class="sr-only" id="homeTitle">${USER ? 'Your workspace' : 'Your workspace, saved in this browser'}</h2>
    <div class="cols">${secHTML('strategies')}${secHTML('datasets')}</div></div>${statsHTML()}`;
  fillStats();
  const r = h.querySelector('input.ren'); if (r) { r.focus(); r.select(); }
}

// The backtester has three pages: Strategy (#backtest: the flowchart), Trade settings (#settings: the
// settings cards) and Results (#results).
const TAB_HASH = { strategy: '#backtest', settings: '#settings', results: '#results' };
const hashTab = h => Object.keys(TAB_HASH).find(k => TAB_HASH[k] === h);
let TAB = hashTab(location.hash) || 'strategy';
const tabHash = () => TAB_HASH[TAB];
let VIEW_WAS = VIEW, WORKED = false, TI = -1; // TI: the tour's step, -1 when the tour is not running
function showView(v, push = true, tab) {
  VIEW = v; if (tab) TAB = tab; const de = document.documentElement;
  de.classList.toggle('view-home', v === 'home'); de.classList.toggle('view-work', v === 'work');
  de.classList.toggle('tab-results', v === 'work' && TAB === 'results');
  de.classList.toggle('tab-settings', v === 'work' && TAB === 'settings');
  const want = v === 'work' ? tabHash() : '';
  if (push && location.hash !== want) history.pushState(null, '', want || location.pathname + location.search);
  document.title = v === 'home' ? 'Caffeine · Home' : 'Caffeine · ' + { strategy: 'Strategy', settings: 'Trade settings', results: 'Results' }[TAB];
  document.querySelectorAll('#workTabs [data-tab]').forEach(b => b.setAttribute('aria-current', b.dataset.tab === TAB ? 'page' : 'false'));
  slideTabs();
  const left = VIEW_WAS === 'work' && v === 'home'; VIEW_WAS = v;
  if (v === 'work' && TI < 0) WORKED = true;   // a backtest the tour did not open
  renderAccount();
  if (v === 'home') { renderHome(); if (USER && push) refreshLists(); }
  if (left) maybeAskToSave();
  if (v === 'work' && TAB === 'strategy' && window.Flow) Flow.shown();
  if (v === 'work' && TAB === 'settings') requestAnimationFrame(packCards);
  pinSum();
  scrollTo(0, 0);
}
const showTab = (t, push = true) => showView('work', push, t);
// The dark highlight behind the current page's name slides between the three pages.
function slideTabs() {
  const nav = $('#workTabs'), b = nav && nav.querySelector(`[data-tab="${TAB}"]`); if (!b || !b.offsetWidth) return;
  nav.style.setProperty('--tx', b.offsetLeft + 'px'); nav.style.setProperty('--tw', b.offsetWidth + 'px');
  if (!nav.classList.contains('ready')) requestAnimationFrame(() => nav.classList.add('ready'));
}
// On Trade settings the results pill stays exactly where it sits on the Strategy page: lay the Strategy
// page out for a moment (it is never painted), measure the pill there, and pin it to that spot.
function pinSum() {
  const bar = $('#sumBar'), de = document.documentElement; if (!bar) return;
  bar.style.position = bar.style.top = bar.style.bottom = bar.style.left = bar.style.margin = bar.style.transform = '';
  if (VIEW !== 'work' || TAB !== 'settings') return;
  de.classList.remove('tab-settings'); if (window.Flow && Flow.sizeNow) Flow.sizeNow();
  bar.style.position = 'static'; const r = bar.getBoundingClientRect(), y = r.top + scrollY, h = r.height;
  de.classList.add('tab-settings');
  if (!h) { bar.style.position = ''; return; }
  Object.assign(bar.style, { position: 'fixed', bottom: 'auto', top: Math.round(Math.min(y, innerHeight - 12 - h)) + 'px', left: '50%', margin: '0', transform: 'translateX(-50%)' });
}
addEventListener('resize', () => requestAnimationFrame(pinSum));
addEventListener('resize', slideTabs); if (document.fonts) document.fonts.ready.then(slideTabs);
addEventListener('popstate', () => { const h = location.hash; showView(hashTab(h) ? 'work' : 'home', false, hashTab(h) || 'strategy'); });
document.querySelectorAll('#workTabs [data-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
$('#sumBar').addEventListener('click', e => { if (e.target.closest('[data-toresults]')) showTab('results'); });
$('#results').addEventListener('click', e => { if (e.target.closest('[data-tostrategy]')) showTab('strategy'); });
$('#homeLink').addEventListener('click', e => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); showView('home'); });

async function newFolder(sec, parent) {
  const taken = new Set(folders(sec).filter(f => (f.parent_id || null) === parent).map(f => f.name));
  let name = 'New folder', n = 2; while (taken.has(name)) name = 'New folder ' + n++;
  if (parent) { SHUT.delete(parent); saveShut(); }
  let f;
  if (USER) { try { f = await Store.createFolder(sec, name, parent); } catch (err) { return toast('Could not make a folder: ' + err.message); } SV.folders.push(f); }
  else { f = { id: 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), section: sec, name, parent_id: parent }; G.folders.push(f); gSave(); }
  EDITING = f.id; renderHome();
}
function commitRename(input, keep) {
  if (!EDITING) return;
  const f = folderById(EDITING), name = input.value.trim().slice(0, 80); EDITING = null;
  if (!f || !keep || !name || name === f.name) return renderHome();
  const old = f.name; f.name = name; renderHome();
  if (USER) Store.updateFolder(f.id, { name }).catch(err => { f.name = old; renderHome(); toast('Could not rename: ' + err.message); });
  else gSave();
}
function moveTo(kind, sec, id, to) {
  to = to || null;
  const where = to ? '“' + folderById(to).name + '”' : 'the top level';
  if (kind === 'folder') {
    const f = folderById(id); if (!f || (f.parent_id || null) === to) return;
    if (to && isInside(to, id)) return toast('A folder cannot go inside itself.');
    const old = f.parent_id; f.parent_id = to; if (to) { SHUT.delete(to); saveShut(); } renderHome(); toast('Moved “' + f.name + '” to ' + where + '.');
    if (USER) Store.updateFolder(id, { parent_id: to }).catch(err => { f.parent_id = old; renderHome(); toast('Could not move: ' + err.message); });
    else gSave();
    return;
  }
  const it = items(sec).find(i => i.id === id); if (!it || (folderById(it.folder) ? it.folder : null) === to) return;
  if (to) { SHUT.delete(to); saveShut(); }
  if (USER) {
    const row = (sec === 'strategies' ? SV.strategies : SV.datasets).find(r => r.id === id), old = row.folder_id;
    row.folder_id = to;
    Store.moveItem(sec, id, to).catch(err => { row.folder_id = old; renderHome(); toast('Could not move: ' + err.message); });
  } else {
    const pl = sec === 'strategies' ? G.place : GFILE_PLACE, k = sec === 'strategies' ? 's:' + id : id;
    if (to) pl[k] = to; else delete pl[k];
    if (sec === 'strategies') gSave();
  }
  renderHome(); toast('Moved “' + it.name + '” to ' + where + '.');
}
async function deleteFolder(sec, id) {
  const f = folderById(id); if (!f) return; const up = f.parent_id || null;
  if (USER) {
    try { await Store.deleteFolder(id, sec, up); } catch (err) { return toast('Could not delete the folder: ' + err.message); }
    (sec === 'strategies' ? SV.strategies : SV.datasets).forEach(r => { if (r.folder_id === id) r.folder_id = up; });
  } else {
    const pl = sec === 'strategies' ? G.place : GFILE_PLACE;
    for (const k in pl) if (pl[k] === id) { if (up) pl[k] = up; else delete pl[k]; }
  }
  allFolders().forEach(x => { if (x.parent_id === id) x.parent_id = up; });
  if (USER) SV.folders = SV.folders.filter(x => x.id !== id); else { G.folders = G.folders.filter(x => x.id !== id); gSave(); }
  SHUT.delete(id); saveShut(); renderHome(); toast('Deleted the folder “' + f.name + '”. Anything inside moved up a level.');
}
function deleteItem(sec, id) {
  if (sec === 'datasets' && id === 'sample') return setSampleHidden(true);
  if (sec === 'strategies' && USER) return Store.deleteStrategy(id).then(() => { const nm = (SV.strategies.find(r => r.id === id) || {}).name; SV.strategies = SV.strategies.filter(r => r.id !== id); if (CUR_ID === id) CUR_ID = null; renderBuilder(); renderHome(); toast('Deleted “' + nm + '”.'); }, err => toast('Could not delete: ' + err.message));
  if (sec === 'strategies') { const all = savedList(); delete all[id]; try { localStorage.setItem('bt.saved', JSON.stringify(all)); } catch (e) {} delete G.place['s:' + id]; gSave(); renderBuilder(); renderHome(); return toast('Deleted “' + id + '”.'); }
  if (USER) { const row = SV.datasets.find(r => r.id === id); if (!row) return;
    return Store.deleteDataset(row).then(() => { SV.datasets = SV.datasets.filter(r => r.id !== id); if (STORE_Q) STORE_Q.used = Math.max(0, STORE_Q.used - (+row.size_bytes || 0)); fetchStorage(); if (CUR_DS && CUR_DS.id === id) { CUR_DS = null; FILE = row.name + ' (deleted from account)'; updateChip(LAST); } renderDataSel(); renderHome(); toast('Deleted ' + row.name + ' from your account.'); }, err => toast('Could not delete: ' + err.message)); }
  const i = GUEST_FILES.findIndex(f => f.id === id); if (i >= 0) { const [f] = GUEST_FILES.splice(i, 1); delete GFILE_PLACE[id]; renderHome(); toast('Removed ' + f.name + '.'); }
}
function openStrategy(spec, name, id, gkey) { STRAT = BT.normalize(spec); if (name) STRAT.name = name; CUR_ID = id || null; GUEST_CUR = gkey || null; focusTrade = -1; renderBuilder(); scheduleRun(); showView('work', true, 'strategy'); loadStratData(STRAT); }
function openItem(sec, id) {
  if (sec === 'strategies') {
    return openStratDetails(id);
  }
  openFileDetails(id);
}
function addGuestFile(name, d, extra) { GUEST_FILES.unshift(Object.assign({ id: 'g' + (++gfN), name, data: d, added: Date.now(), meta: { symbol: d.symbol, bar_seconds: d.barSec, bar_count: d.t.length } }, extra || {})); }

const homeEl = $('#home');
homeEl.addEventListener('click', e => {
  const b = e.target.closest('button'), row = e.target.closest('.row');
  if (row && row.querySelector('input.ren')) return;
  const act = b ? b.dataset.act : row ? (row.dataset.kind === 'folder' ? 'toggle' : 'open') : null; if (!act) return;
  if (act === 'newstrat') return openNewStrategy();
  if (act === 'upload') return $('#file').click();
  if (act === 'restoresample') return setSampleHidden(false);
  if (act === 'import') return importLocal(b);
  if (act === 'stats-edit') { STATS_EDIT = !STATS_EDIT; return renderHome(); }
  if (act === 'stats-open') { const k = b.dataset.id; if (k === '__cur') return showView('work'); return openItem('strategies', k); }
  if (act === 'newfolder') return newFolder(b.dataset.sec, null);
  if (!row) return;
  const { kind, id, sec } = row.dataset;
  if (act === 'toggle') { const li = row.parentElement, shut = !li.classList.contains('shut'); li.classList.toggle('shut', shut); li.setAttribute('aria-expanded', !shut); shut ? SHUT.add(id) : SHUT.delete(id); saveShut(); const tw = row.querySelector('.tw'); tw.setAttribute('aria-label', (shut ? 'Open ' : 'Close ') + row.querySelector('.nm').textContent); }
  else if (act === 'open') openItem(sec, id);
  else if (act === 'sub') newFolder(sec, id);
  else if (act === 'rename') { EDITING = id; renderHome(); }
  else if (act === 'details') openFileDetails(id);
  else if (act === 'move') openMove(kind, sec, id);
  else if (act === 'del') kind === 'folder' ? deleteFolder(sec, id) : confirmClick(b, () => deleteItem(sec, id));
});
homeEl.addEventListener('change', e => {
  const el = e.target; if (!el.dataset.pick) return;
  const cfg = statsCfg(); if (!cfg.strats) cfg.strats = statsPicked().map(p => p.id);
  const list = el.dataset.pick === 's' ? cfg.strats : cfg.stats, v = el.value, at = list.indexOf(v);
  if (el.checked) { if (at < 0) list.push(v); } else if (at >= 0) list.splice(at, 1);
  if (el.dataset.pick === 's' && cfg.strats.length > 6) { el.checked = false; cfg.strats.pop(); return toast('Compare up to 6 strategies at a time.'); }
  saveStatsCfg(cfg); renderHome();
});
homeEl.addEventListener('keydown', e => { if (e.target.classList.contains('ren')) { if (e.key === 'Enter') { e.preventDefault(); commitRename(e.target, true); } else if (e.key === 'Escape') commitRename(e.target, false); } });
homeEl.addEventListener('focusout', e => { if (e.target.classList && e.target.classList.contains('ren')) commitRename(e.target, true); });

// Drag a row onto a folder to move it in, or onto empty space in the section to move it to the top level.
let DRAG = null, openT = 0;
const clearOver = () => homeEl.querySelectorAll('.over').forEach(x => x.classList.remove('over'));
function dropTarget(e) {
  const box = e.target.closest && e.target.closest('.box'); if (!DRAG || !box || box.dataset.sec !== DRAG.sec) return null;
  const row = e.target.closest('.row'); let to = null, el = box;
  if (row && row.dataset.kind === 'folder') { to = row.dataset.id; el = row; }
  else if (row && row.dataset.folder) { to = row.dataset.folder; el = box.querySelector(`.row.folder[data-id="${CSS.escape(to)}"]`) || box; }
  else if (!row) { const ul = e.target.closest('.node > ul'); if (ul) { el = ul.parentElement.querySelector(':scope > .row'); to = el.dataset.id; } }
  if (DRAG.kind === 'folder' && to && isInside(to, DRAG.id)) return { bad: true };
  return { to, el };
}
homeEl.addEventListener('dragstart', e => {
  const row = e.target.closest && e.target.closest('.row[draggable]'); if (!row || EDITING) return;
  DRAG = { kind: row.dataset.kind, id: row.dataset.id, sec: row.dataset.sec, el: row };
  e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', row.querySelector('.nm').textContent); } catch (err) {}
  requestAnimationFrame(() => row.classList.add('dragging'));
});
homeEl.addEventListener('dragend', () => { if (DRAG) DRAG.el.classList.remove('dragging'); DRAG = null; clearTimeout(openT); clearOver(); });
homeEl.addEventListener('dragover', e => {
  if (!DRAG) return; const t = dropTarget(e);
  if (!t || t.bad) { e.dataTransfer.dropEffect = 'none'; clearOver(); return; }
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  if (!t.el.classList.contains('over')) {
    clearOver(); t.el.classList.add('over'); clearTimeout(openT);
    const li = t.el.parentElement; if (t.el.classList.contains('folder') && li.classList.contains('shut')) openT = setTimeout(() => { li.classList.remove('shut'); li.setAttribute('aria-expanded', true); SHUT.delete(t.to); saveShut(); }, 650);
  }
});
homeEl.addEventListener('dragleave', e => { if (DRAG && !homeEl.contains(e.relatedTarget)) clearOver(); });
homeEl.addEventListener('drop', e => {
  if (!DRAG) return; e.preventDefault(); e.stopPropagation();
  const t = dropTarget(e), d = DRAG; clearOver(); if (t && !t.bad) moveTo(d.kind, d.sec, d.id, t.to);
});

// "Move to…" pop-up: the same moves without dragging, for phones and keyboards.
let MOVING = null;
function openMove(kind, sec, id) {
  const fs = folders(sec), known = new Set(fs.map(f => f.id));
  const self = kind === 'folder' ? folderById(id) : items(sec).find(i => i.id === id); if (!self) return;
  const here = known.has(kind === 'folder' ? self.parent_id : self.folder) ? (kind === 'folder' ? self.parent_id : self.folder) : null;
  MOVING = { kind, sec, id };
  $('#moveTitle').textContent = 'Move “' + self.name + '”';
  $('#moveLead').textContent = fs.length ? 'Choose where it should go.' : 'There are no folders here yet. Use New folder to make one.';
  const tag = on => on ? ' <span class="chip">· here now</span>' : '';
  const rows = [`<li><button type="button" data-to=""${here === null ? ' disabled' : ''}><span class="ic">${I.top}</span>Top level${tag(here === null)}</button></li>`];
  const walk = (parent, depth) => fs.filter(f => (known.has(f.parent_id) ? f.parent_id : null) === parent).sort(byName).forEach(f => {
    const bad = kind === 'folder' && isInside(f.id, id);
    rows.push(`<li><button type="button" data-to="${esc(f.id)}" style="padding-left:${12 + depth * 20}px"${bad || f.id === here ? ' disabled' : ''}><span class="ic">${I.folder}</span>${esc(f.name)}${tag(f.id === here)}</button></li>`);
    if (!bad) walk(f.id, depth + 1);
  });
  walk(null, 1);
  $('#moveList').innerHTML = rows.join('');
  $('#moveDlg').showModal();
}
$('#moveList').addEventListener('click', e => { const b = e.target.closest('[data-to]'); if (!b || !MOVING) return; $('#moveDlg').close(); moveTo(MOVING.kind, MOVING.sec, MOVING.id, b.dataset.to || null); });
$('#moveDlg [data-close]').addEventListener('click', () => $('#moveDlg').close());
$('#moveDlg').addEventListener('click', e => { const d = e.currentTarget; if (e.target !== d) return; const r = d.querySelector('.card').getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); });


/* ---------- statistics panel on home: pick the strategies and the numbers to compare ---------- */
const STAT_DEFS = [
  ['net', 'Net P&L', s => fmtMoney(s.net, true), s => cls(s.net)],
  ['returnPct', 'Return', s => fmtPct(s.returnPct, true), s => cls(s.returnPct)],
  ['trades', 'Trades', s => String(s.trades)],
  ['winRate', 'Win rate', s => fmtPct(s.winRate)],
  ['profitFactor', 'Profit factor', s => fmtNum(s.profitFactor), s => cls(s.profitFactor - 1)],
  ['maxDDPct', 'Max drawdown', s => fmtPct(-s.maxDDPct), s => s.maxDDPct > 0 ? 'neg' : ''],
  ['expectancy', 'Average per trade', s => fmtMoney(s.expectancy, true), s => cls(s.expectancy)],
  ['avgR', 'Average R', s => isFinite(s.avgR) ? fmtNum(s.avgR) + 'R' : '–', s => cls(s.avgR)],
  ['pips', 'Total pips', s => fmtNum(s.pips, 1), s => cls(s.pips)],
  ['worstStreak', 'Longest losing streak', s => String(s.worstStreak)]
];
const STATS_KEY = 'bt.stats';
let STATS_EDIT = false;
const statsCache = new Map();
function statsCfg() {
  let c = null; try { c = JSON.parse(localStorage.getItem(STATS_KEY) || 'null'); } catch (e) {}
  if (!c || !Array.isArray(c.strats) || !Array.isArray(c.stats)) c = { strats: null, stats: ['net', 'winRate', 'profitFactor', 'maxDDPct', 'trades'] };
  return c;
}
function saveStatsCfg(c) { try { localStorage.setItem(STATS_KEY, JSON.stringify(c)); } catch (e) {} }
// Every strategy that can be compared: the one open in the backtester, then the saved ones.
function statsPool() {
  const pool = [];
  if (STRAT) pool.push({ id: '__cur', name: 'Open now: ' + (STRAT.name || 'Strategy'), spec: STRAT, ver: JSON.stringify(STRAT) });
  if (USER) SV.strategies.forEach(r => pool.push({ id: r.id, name: r.name, spec: rowSpec(r), ver: r.updated_at + r.name }));
  else Object.entries(savedList()).forEach(([k, v]) => pool.push({ id: k, name: k, spec: Object.assign(clone(v), { name: k }), ver: JSON.stringify(v) }));
  return pool;
}
function statsPicked() {
  const pool = statsPool(), c = statsCfg();
  if (!c.strats) return pool.filter(p => p.id !== '__cur').slice(0, 3).concat(pool.length === 1 ? pool : []);
  return c.strats.map(id => pool.find(p => p.id === id)).filter(Boolean);
}
function statsHTML() {
  const c = statsCfg(), pool = statsPool(), picked = statsPicked(), ids = new Set(picked.map(p => p.id));
  if (!c.strats) { c.strats = picked.map(p => p.id); }
  const chip = (kind, v, label, on) => `<label class="pill"><input type="checkbox" data-pick="${kind}" value="${esc(v)}"${on ? ' checked' : ''}>${esc(label)}</label>`;
  const edit = STATS_EDIT ? `<div class="pick">
      <p class="pick-l">Strategies to compare</p><div class="pills">${pool.map(p => chip('s', p.id, p.id === '__cur' ? p.name : p.name, ids.has(p.id))).join('') || '<span class="hint">Save a strategy first.</span>'}</div>
      <p class="pick-l">Numbers to show</p><div class="pills">${STAT_DEFS.map(([k, l]) => chip('k', k, l, c.stats.includes(k))).join('')}</div></div>` : '';
  const data = FILE ? esc(FILE === SAMPLE_NAME ? 'the simulated sample' : FILE) : 'no data yet';
  const cards = picked.length ? picked.map(p => `<article class="scard" data-stat="${esc(p.id)}"><div class="scard-h"><button class="btn link nm" type="button" data-act="stats-open" data-id="${esc(p.id)}" title="Open in the backtester">${esc(p.name)}</button></div>
      <div class="spark" aria-hidden="true"></div><dl class="sdl"><div class="hint">Running…</div></dl></article>`).join('')
    : `<p class="hint" style="padding:8px 4px">Choose up to six strategies to compare side by side.</p>`;
  return `<aside class="box stats-box" id="sec-stats" aria-labelledby="h-stats"><div class="box-head"><h2 id="h-stats">Statistics</h2><div class="tools"><button class="btn small${STATS_EDIT ? ' primary' : ''}" type="button" data-act="stats-edit" aria-expanded="${STATS_EDIT}">${STATS_EDIT ? 'Done' : 'Pick strategies'}</button></div></div>
    <p class="box-note">Each one is run on all of ${data}.</p>${edit}<div class="scards">${cards}</div></aside>`;
}
function spark(eq) {
  const n = eq.length; if (n < 2) return '';
  const step = Math.max(1, Math.floor(n / 120)), pts = []; for (let i = 0; i < n; i += step) pts.push(eq[i] || eq[0]); pts.push(eq[n - 1]);
  let lo = Math.min(...pts), hi = Math.max(...pts); if (hi === lo) { hi += 1; lo -= 1; }
  const d = pts.map((v, i) => (i ? 'L' : 'M') + (i / (pts.length - 1) * 100).toFixed(2) + ' ' + (36 - (v - lo) / (hi - lo) * 32 - 2).toFixed(2)).join(' ');
  return `<svg viewBox="0 0 100 36" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="var(--accent)" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}
let statsJob = 0;
function fillStats() {
  if (!RAW) return;
  const job = ++statsJob, picked = statsPicked(), keys = statsCfg().stats, defs = STAT_DEFS.filter(d => keys.includes(d[0]));
  // run one strategy per frame so the page stays responsive on big files
  const step = i => {
    if (job !== statsJob || i >= picked.length) return;
    const p = picked[i], card = document.querySelector(`.scard[data-stat="${CSS.escape(p.id)}"]`);
    if (card) {
      const key = p.id + '|' + p.ver + '|' + FILE + '|' + RAW.t.length;
      let r = statsCache.get(key);
      if (!r) {
        try { const spec = BT.normalize(clone(p.spec)); if (RAW.symbol && RAW.symbol !== spec.symbol) { spec.symbol = RAW.symbol; spec.market = BT.marketFor(RAW.symbol); } const out = BT.run(RAW, spec); r = { s: out.stats, eq: out.equity }; }
        catch (err) { r = { err: err.message }; }
        statsCache.set(key, r);
      }
      card.querySelector('.spark').innerHTML = r.err ? '' : spark(r.eq);
      card.querySelector('.sdl').innerHTML = r.err ? `<div class="hint">${esc(r.err)}</div>` : !defs.length ? '<div class="hint">Choose some numbers to show.</div>'
        : defs.map(([, l, f, c]) => `<div><dt>${esc(l)}</dt><dd class="num ${c ? c(r.s) : ''}">${esc(f(r.s))}</dd></div>`).join('');
    }
    requestAnimationFrame(() => step(i + 1));
  };
  requestAnimationFrame(() => step(0));
}
async function importLocal(b) {
  const all = savedList(), names = Object.keys(all); if (!names.length) return;
  busy(b, true); let ok = 0;
  for (const k of names) {
    try { const row = await Store.saveStrategy(null, k.slice(0, 120), BT.normalize(all[k])); SV.strategies.unshift(row); delete all[k]; ok++; }
    catch (err) { toast('Could not add “' + k + '”: ' + err.message); break; }
  }
  try { localStorage.setItem('bt.saved', JSON.stringify(all)); } catch (e) {}
  renderHome(); if (ok) toast('Added ' + plural(ok, 'strategy', 'strategies') + ' to your account.');
}

/* ---------- New strategy pop-up: name, starting point, indicators and which price files ---------- */
const SAMPLE_LABEL = 'Sample: simulated EURUSD, 15m';
// The built-in sample can be removed. It is only hidden (it ships with the site), remembered in this browser
// and, when signed in, on the account, and it can be brought back from Your price data or the file picker.
const SAMPLE_KEY = 'caffeine.sample.hidden';
function sampleHidden() { try { if (localStorage.getItem(SAMPLE_KEY) === '1') return true; } catch (e) {} return !!(USER && USER.user_metadata && USER.user_metadata.sample_hidden); }
function setSampleHidden(on) {
  try { on ? localStorage.setItem(SAMPLE_KEY, '1') : localStorage.removeItem(SAMPLE_KEY); } catch (e) {}
  if (USER) { USER.user_metadata = Object.assign({}, USER.user_metadata, { sample_hidden: on }); Store.setPrefs({ sample_hidden: on }); }
  if (on && FILE === SAMPLE_NAME) { const next = dataChoices()[0]; if (next) useDataset(next.id); else noData(); }
  if (!on && !RAW) useDataset('sample');
  renderDataSel(); renderHome();
  toast(on ? 'Removed the simulated sample. You can bring it back under Your price data.' : 'The simulated sample is back.');
}
// Nothing to test on: no sample and no file picked yet.
function noData() {
  RAW = null; FILE = ''; LAST = null;
  $('#dataChip').textContent = 'Upload a CSV to begin';
  $('#results').innerHTML = '<h2>Upload price data</h2><p class="empty">Drop a CSV with time, open, high, low and close columns anywhere on this page, or use Upload CSV. TradingView, MetaTrader and most broker exports work.</p>';
  renderSumBar(null, 'No price data yet'); if (window.Flow) Flow.setCounts(null);
}
// The file open in the backtester right now, by the id the pickers use.
function curDsId() { if (FILE === SAMPLE_NAME) return 'sample'; if (USER) return CUR_DS ? CUR_DS.id : null; const f = GUEST_FILES.find(x => x.data === RAW); return f ? f.id : null; }
function dataChoices() {
  return (sampleHidden() ? [] : [{ id: 'sample', name: SAMPLE_LABEL, meta: 'Built in · not real prices' }])
    .concat(items('datasets').map(i => ({ id: i.id, name: i.name, meta: [i.folder ? folderPath(i.folder) : '', i.meta].filter(Boolean).join(' · ') })));
}
// The files a strategy was set up with that are still around. A guest's file ids only last one visit, so they must match by name too.
function stratFiles(s = STRAT) {
  const all = dataChoices();
  return ((s && s.datasets) || []).map(d => all.find(c => c.id === d.id && (USER || c.id === 'sample' || c.name === d.name))).filter(Boolean);
}
function frontDataset(id) { if (!STRAT || !Array.isArray(STRAT.datasets)) return; const i = STRAT.datasets.findIndex(d => d.id === id); if (i > 0) STRAT.datasets.unshift(STRAT.datasets.splice(i, 1)[0]); }
function loadStratData(s) { const f = stratFiles(s)[0]; if (f && f.id !== curDsId()) useDataset(f.id); }
function mineList() {
  if (USER) return SV.strategies.map(r => ({ id: r.id, name: r.name, spec: rowSpec(r) }));
  return Object.entries(savedList()).map(([k, v]) => ({ id: k, name: k, spec: Object.assign(clone(v), { name: k }) }));
}
function uniqueName(name) { const taken = new Set(mineList().map(m => m.name.toLowerCase())); let n = 2, out = name; while (taken.has(out.toLowerCase())) out = name + ' (' + n++ + ')'; return out; }
let NEW_NAMED = false;
function newFrom() { const r = $('#newFrom input:checked'); return r ? r.value : 'scratch'; }
function newBase() {
  const f = newFrom();
  if (f === 'template') return fromPreset($('#newTpl').value);
  if (f === 'copy') { const m = mineList().find(x => x.id === $('#newCopy').value); if (m) return BT.normalize(clone(m.spec)); }
  return fromPreset('blank');
}
// Picking a template or a strategy to copy fills in its name and the indicators it uses (until the user types a name of their own).
function newSync() {
  const f = newFrom();
  $('#newTplRow').hidden = f !== 'template'; $('#newCopyRow').hidden = f !== 'copy';
  const base = f === 'scratch' ? null : newBase();
  if (!NEW_NAMED) $('#newName').value = uniqueName(!base ? 'New strategy' : f === 'copy' ? base.name + ' copy' : base.name);
  const on = new Set(base ? Array.from(new Set([...(base.indicators || []), ...kindsIn(base)])) : []);
  $('#newInds').querySelectorAll('input').forEach(i => { i.checked = on.has(i.value); });
}
function openNewStrategy() {
  const mine = mineList(), cur = curDsId(), m = $('#newMsg'); m.textContent = ''; NEW_NAMED = false; NEW_ORDER.length = 0;
  $('#newFrom').innerHTML = [['scratch', 'From scratch'], ['template', 'From a template']].concat(mine.length ? [['copy', 'Copy one of mine']] : [])
    .map(([v, l], i) => `<label class="pill"><input type="radio" name="newFrom" value="${v}"${i ? '' : ' checked'}>${esc(l)}</label>`).join('');
  $('#newTpl').innerHTML = Object.entries(PRESET_NAMES).filter(([k]) => k !== 'blank').map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  $('#newCopy').innerHTML = mine.slice().sort(byName).map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
  $('#newInds').innerHTML = indList().map(([k, l]) => `<label class="pill"><input type="checkbox" value="${k}">${esc(l)}</label>`).join('');
  const files = dataChoices();
  $('#newData').innerHTML = files.map(c => `<li><label><input type="checkbox" value="${esc(c.id)}"${c.id === cur || (!cur && c.id === 'sample') ? ' checked' : ''}><span class="nm">${esc(c.name)}</span><span class="meta">${esc(c.meta)}</span></label></li>`).join('');
  $('#newDataHint').textContent = files.length > 1 ? 'Pick one or more. The backtester opens on the first one you tick, and the data picker keeps the rest close by.'
    : USER ? 'Only the sample so far. Upload a CSV from the home page to use your own prices.' : 'Only the sample so far. Upload a CSV to use your own prices; files last until you close the tab unless you sign in.';
  newSync();
  $('#newDlg').showModal();
  const n = $('#newName'); n.focus(); n.select();
}
$('#newName').addEventListener('input', () => { NEW_NAMED = true; });
$('#newFrom').addEventListener('change', newSync);
$('#newTpl').addEventListener('change', newSync);
$('#newCopy').addEventListener('change', newSync);
// Keep the order files were ticked in, so "the first one you tick" is true.
const NEW_ORDER = [];
$('#newData').addEventListener('change', e => { const v = e.target.value, i = NEW_ORDER.indexOf(v); if (i >= 0) NEW_ORDER.splice(i, 1); if (e.target.checked) NEW_ORDER.push(v); });
$('#newForm').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('#newName').value.trim().slice(0, 120), msg = $('#newMsg'), all = dataChoices();
  const ticked = [...$('#newData').querySelectorAll('input:checked')].map(i => i.value);
  // the file that came pre-ticked counts as ticked first, then the rest in the order they were ticked
  const ids = ticked.filter(v => !NEW_ORDER.includes(v)).concat(NEW_ORDER.filter(v => ticked.includes(v)));
  const bad = !name ? '#newName' : !ids.length ? '#newData' : null;
  if (bad) { msg.textContent = !name ? 'Give the strategy a name.' : 'Pick at least one price file.'; const el = $(bad); el.classList.remove('nope'); void el.offsetWidth; el.classList.add('nope'); if (!name) el.focus(); return; }
  msg.textContent = '';
  const spec = newBase();
  spec.name = uniqueName(name);
  spec.indicators = [...$('#newInds').querySelectorAll('input:checked')].map(i => i.value);
  spec.datasets = ids.map(id => ({ id, name: (all.find(c => c.id === id) || {}).name || id }));
  if (newFrom() === 'scratch' && spec.indicators.includes('range') && !spec.ranges.length) spec.ranges.push({ id: 'r1', start: '08:00', minutes: 60 });
  NEW_ORDER.length = 0;
  $('#newDlg').close();
  STRAT = BT.normalize(spec); CUR_ID = null; GUEST_CUR = null; focusTrade = -1;
  renderBuilder(); scheduleRun(); showView('work', true, 'strategy');
  Promise.resolve(saveNow(false, true)).then(() => { if (!SAVE_ERR) toast('Created “' + STRAT.name + '”' + (USER ? ' and saved it to your account.' : ' and saved it in this browser.')); });
  if (ids[0] !== curDsId()) useDataset(ids[0]);
});
['#newName', '#newData'].forEach(id => $(id).addEventListener('animationend', e => e.currentTarget.classList.remove('nope')));

/* ---------- Strategy details pop-up: what a saved strategy does and how it fares on the open data ---------- */
let STRAT_OPEN = null;
const opName = Object.fromEntries(OPS);
function opText(o) {
  if (!o) return '?';
  const ago = o.shift ? ' (' + plural(o.shift, 'bar') + ' ago)' : '';
  switch (o.kind) {
    case 'price': return 'Price ' + o.field + ago;
    case 'value': return String(o.value);
    case 'sma': case 'ema': return o.kind.toUpperCase() + ' ' + o.period + (o.source && o.source !== 'close' ? ' of ' + o.source : '') + ago;
    case 'rsi': case 'atr': return o.kind.toUpperCase() + ' ' + o.period + ago;
    case 'highest': return 'Highest high ' + o.period + ago;
    case 'lowest': return 'Lowest low ' + o.period + ago;
    case 'range': return 'Opening range ' + ({ high: 'high', low: 'low', mid: 'middle' }[o.side] || o.side) + ago;
    case 'prevDay': return 'Previous day ' + o.side + ago;
    case 'column': return 'Column ' + o.name + ago;
  }
  return o.kind;
}
function specText(x, isStop) {
  switch (x && x.type) {
    case 'pips': return x.value + ' pips'; case 'pct': return x.value + '% of price'; case 'r': return x.value + 'R';
    case 'atr': return x.mult + ' × ATR ' + x.period; case 'level': return 'At ' + opText(x.long).toLowerCase() + ' (longs)';
  }
  return isStop ? 'No stop' : 'None';
}
function openStratDetails(id) {
  const m = mineList().find(x => x.id === id); if (!m) return;
  STRAT_OPEN = id;
  const s = BT.normalize(clone(m.spec)), it = items('strategies').find(i => i.id === id), row = USER ? SV.strategies.find(r => r.id === id) : null;
  $('#stratTitle').textContent = m.name;
  $('#stratMeta').textContent = [row ? 'Edited ' + shortDate(row.updated_at) : 'Saved in this browser', it && it.folder ? 'In ' + folderPath(it.folder) : '', (TZS.find(t => t[0] === s.session.tz) || [0, s.session.tz])[1] + (s.session.from === s.session.to ? ', all day' : ', ' + s.session.from + '–' + s.session.to)].filter(Boolean).join(' · ');
  // run it on the open data, the same way the statistics panel does
  let r = null, err = '';
  if (RAW) { try { const sp = clone(s); if (RAW.symbol && RAW.symbol !== sp.symbol) { sp.symbol = RAW.symbol; sp.market = BT.marketFor(RAW.symbol); } r = BT.run(RAW, sp); } catch (e) { err = e.message; } }
  $('#stratSpark').innerHTML = r ? spark(r.equity) : '';
  const st = r && r.stats, data = FILE === SAMPLE_NAME ? 'the simulated sample' : FILE || 'no data';
  $('#stratStats').innerHTML = st ? [['Net P&L', fmtMoney(st.net, true), cls(st.net)], ['Trades', String(st.trades)], ['Win rate', fmtPct(st.winRate)], ['Profit factor', fmtNum(st.profitFactor), cls(st.profitFactor - 1)], ['Max drawdown', fmtPct(-st.maxDDPct), st.maxDDPct > 0 ? 'neg' : '']]
      .map(([k, v, c]) => `<dt>${esc(k)}</dt><dd class="num ${c || ''}">${esc(v)}</dd>`).join('') + `<dt>Run on</dt><dd>${esc(data)}</dd>`
    : `<dt>Results</dt><dd>${esc(err || 'Load some price data to see how it does.')}</dd>`;
  const acts = { buy: 'Buy', sell: 'Sell', close: 'Close' };
  const flowLines = s.spaces.map((sp, i) => {
    const ps = Flow.paths(sp).filter(p => (p.act !== 'buy' || s.direction !== 'short') && (p.act !== 'sell' || s.direction !== 'long'));
    const head = `<li><span>${s.spaces.length > 1 ? 'Conditions ' + (i + 1) : 'Conditions'}</span>${esc(sp.title || Flow.spaceTitle(sp, s))}</li>`;
    if (!ps.length) return head + `<li class="none"><span>Paths</span>No Buy or Sell connected</li>`;
    return head + ps.slice(0, 8).map(p => `<li><span>${acts[p.act] || esc(p.act)}</span><div>${p.steps.length ? p.steps.map(esc).join('<br>then ') : 'Every live bar'}</div></li>`).join('') + (ps.length > 8 ? `<li class="none"><span></span>and ${ps.length - 8} more paths</li>` : '');
  }).join('');
  const x = s.exit, sz = s.sizing, files = stratFiles(s), inds = (s.indicators && s.indicators.length ? s.indicators : kindsIn(s)).map(k => (IND.find(i => i[0] === k) || [0, k])[1]);
  $('#stratRules').innerHTML = `<h3>Flowchart</h3><ul class="rules-l">${flowLines}</ul>
    <h3>Exits and size</h3><ul class="rules-l"><li><span>Stop</span>${esc(specText(x.stop, true))}</li><li><span>Target</span>${esc(specText(x.target))}</li>${x.trail.type !== 'none' ? `<li><span>Trail</span>${esc(specText(x.trail))}</li>` : ''}
      <li><span>Size</span>${esc(sz.type === 'riskPct' ? sz.value + '% of balance at risk' : sz.type === 'riskUsd' ? '$' + sz.value + ' at risk' : plural(sz.value, 'lot'))}</li></ul>
    <h3>Uses</h3><ul class="rules-l"><li><span>Indicators</span>${esc(inds.join(', ') || 'Price only')}</li>${files.length ? `<li><span>Data</span>${esc(files.map(f => f.name).join(', '))}</li>` : ''}</ul>`;
  $('#stratDel').textContent = 'Delete strategy'; delete $('#stratDel').dataset.armed;
  $('#stratDlg').showModal();
}
// The Open button turns black and grows over the whole screen, the backtester opens underneath, then the black fades away.
$('#stratOpen').addEventListener('click', e => {
  const id = STRAT_OPEN, m = mineList().find(x => x.id === id), dlg = $('#stratDlg'), f = $('#stratFill'), b = e.currentTarget; if (!m) return;
  const go = () => openStrategy(m.spec, USER ? m.name : null, USER ? id : null, USER ? null : id);
  if (reduceMotion()) { dlg._instant = true; dlg.close(); return go(); }
  // A dark shape the size of the button grows to cover the screen (clip-path, so nothing reflows).
  const r = b.getBoundingClientRect();
  f.className = 'fill'; f.style.clipPath = `inset(${r.top}px ${innerWidth - r.right}px ${innerHeight - r.bottom}px ${r.left}px round ${r.height / 2}px)`;
  f.style.opacity = '1'; void f.offsetWidth; f.classList.add('on'); f.style.opacity = '';
  f.style.clipPath = 'inset(0px 0px 0px 0px round 0px)';
  setTimeout(() => {
    // fully black: hand the cover over to the page curtain, close the pop-up under it, open the backtester, then fade
    const de = document.documentElement; de.classList.remove('arrive'); void de.offsetWidth;
    de.classList.add('arrive'); dlg._instant = true; dlg.close(); f.className = 'fill'; go();
    setTimeout(() => de.classList.remove('arrive'), 1100);
  }, 650);
});
$('#stratDel').addEventListener('click', e => confirmClick(e.currentTarget, () => { $('#stratDlg').close(); deleteItem('strategies', STRAT_OPEN); }));

// About opens the landing page's About pop-up right here instead of leaving the backtester.
$('#aboutLink').addEventListener('click', e => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); $('#aboutDlg').showModal(); });
$('#aboutDlg [data-close]').addEventListener('click', () => $('#aboutDlg').close());
$('#aboutDlg').addEventListener('click', e => { const d = e.currentTarget; if (e.target !== d) return; const r = d.querySelector('.card').getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); });

/* ---------- guest: offer an account after the first real backtest ---------- */
// A guest who leaves their first backtest that the tour did not open (back to home) is asked once to
// create an account. Accounts are made on the landing page, so the button goes there; the strategy
// they were working on stays in this browser and is picked up after signing in.
const ASKED_KEY = 'caffeine.save.asked';
function maybeAskToSave() {
  if (USER || !Store.available() || !WORKED || TI >= 0) return;
  try { if (localStorage.getItem(ASKED_KEY)) return; localStorage.setItem(ASKED_KEY, '1'); } catch (e) { return; }
  $('#saveFiles').hidden = !GUEST_FILES.length;
  $('#saveDlg').showModal(); $('#saveGo').focus();
}
$('#saveGo').addEventListener('click', e => { e.preventDefault(); $('#saveDlg').close(); leaveToLanding('/#signup'); });

/* ---------- first-visit tour ---------- */
const TOUR_KEY = 'caffeine.tour.done';
const TOUR = [
  { view: 'home', t: 'Welcome to Caffeine', b: 'This is your home page, the first thing you see after signing in. Here is a quick look around. It takes under a minute.' },
  { view: 'home', el: '#sec-strategies', t: 'Your strategies', b: 'Everything you save from the backtester lands here. Make folders, then drag strategies into them. Folders can go inside other folders too.' },
  { view: 'home', el: '#sec-datasets', t: 'Your price data', b: 'Upload CSVs exported from TradingView, MetaTrader or your broker, and sort them into folders the same way. A simulated sample is always here to practise on.' },
  { view: 'home', el: '#sec-stats', t: 'Compare at a glance', b: 'Pick which strategies and which numbers to show here. Each one is run on the price data you have open, so you can compare them side by side.' },
  { view: 'home', el: '#openWork', t: 'Open the backtester', b: 'Pick up where you left off, or click a strategy to open it. Clicking a CSV shows its details, where you can rename it or use it.' },
  { view: 'work', tab: 'strategy', el: '#flow', t: 'Build the flowchart', b: 'Conditions start from a primary, like an opening range. Inside, connect bricks top to bottom: an indicator, branches such as above 50, and an action like Buy. Several branches can wire into one Buy. Click + under any brick to add the next one, drag bricks to move them, and use + Add conditions for another block.' },
  { view: 'work', tab: 'settings', el: '#builder', t: 'Trade settings', b: 'Session, costs, stops, targets and position size live on this page. Every change re-runs the test, and the bar at the bottom shows how it does.' },
  { view: 'work', tab: 'results', el: '#results', t: 'Read the results', b: 'Balance and drawdown, every trade on the price chart, and the full trade list. Signed in, you can save a result to compare it later.' },
  { view: 'work', el: '#homeLink', t: 'Back home any time', b: 'Click Caffeine to come back to your home page. You can replay this tour from there with Take the tour, at the top.' }
];

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function tourSeen() { try { if (localStorage.getItem(TOUR_KEY)) return true; } catch (e) {} return !!(USER && USER.user_metadata && USER.user_metadata.tour_done); }
function tourStart() { TI = 0; TPOS = null; $('#tour').hidden = false; tourShow(); }
function tourEnd() {
  if (TI < 0) return; TI = -1; $('#tour').hidden = true;
  try { localStorage.setItem(TOUR_KEY, '1'); } catch (e) {}
  Store.markTourSeen();
  if (VIEW !== 'home') showView('home');
  const tb = $('#tourBtn'); if (tb) tb.focus();
}
function tourShow() {
  const s = TOUR[TI]; if (VIEW !== s.view || (s.tab && s.tab !== TAB)) showView(s.view, true, s.tab);
  $('#tourStep').textContent = (TI + 1) + ' of ' + TOUR.length; $('#tourTitle').textContent = s.t; $('#tourBody').textContent = s.b;
  $('#tourBack').style.visibility = TI ? '' : 'hidden'; $('#tourNext').textContent = TI === TOUR.length - 1 ? 'Done' : 'Next';
  const el = s.el && document.querySelector(s.el);
  // jump the page instantly, then let the highlight travel to the new spot
  if (el) { const r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: r.height > innerHeight * .8 ? 'start' : 'center', behavior: 'auto' }); }
  tourAnimate();
  $('#tourNext').focus({ preventScroll: true });
}
// Where the highlight (hole) and the card should sit for the current step, in viewport pixels.
function tourTarget() {
  const s = TOUR[TI], el = s.el && document.querySelector(s.el), card = $('#tourCard');
  const vw = document.documentElement.clientWidth, vh = innerHeight, cw = card.offsetWidth, ch = card.offsetHeight, m = 16, pad = 8;
  if (!el) return { i: TI, h: { l: vw / 2, t: vh * .45, w: 0, h: 0 }, c: { l: (vw - cw) / 2, t: Math.max(m, (vh - ch) / 2) } };
  const r = el.getBoundingClientRect(), L = Math.max(r.left - pad, 4), T = Math.max(r.top - pad, 4), R = Math.min(r.right + pad, vw - 4), B = Math.min(r.bottom + pad, vh - 4);
  const clampY = y => Math.min(Math.max(m, y), vh - ch - m), clampX = x => Math.min(Math.max(m, x), vw - cw - m);
  let top, left;
  if (vh - B >= ch + m + 12) top = B + 12;
  else if (T >= ch + m + 12) top = T - ch - 12;
  else if (vw - R >= cw + 2 * m) { left = R + 16; top = clampY(T); }
  else if (L >= cw + 2 * m) { left = L - cw - 16; top = clampY(T); }
  else top = vh - ch - m;
  return { i: TI, h: { l: L, t: T, w: Math.max(0, R - L), h: Math.max(0, B - T) }, c: { l: left == null ? clampX(L) : left, t: top } };
}
let TPOS = null, TANIM = 0;
function tourApply(p) {
  Object.assign($('#tourHole').style, { left: p.h.l + 'px', top: p.h.t + 'px', width: p.h.w + 'px', height: p.h.h + 'px', boxShadow: p.h.w < 4 ? '0 0 0 200vmax var(--scrim-strong)' : '' });
  Object.assign($('#tourCard').style, { left: p.c.l + 'px', top: p.c.t + 'px' });
}
function tourPlace() { if (TI < 0 || TANIM) return; TPOS = tourTarget(); tourApply(TPOS); }
// Slow in, slow out.
const easeInOut = u => u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
// The path from a to b: a quadratic curve whose control point sits off the straight line by a
// fraction of the distance, bulging up ('up') or down ('down'), or a straight line ('none').
// Short hops stay straight.
function arcPath(a, b, bend) {
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), k = bend === 'none' || d < 60 ? 0 : 0.28;
  let cx = (a.x + b.x) / 2 - dy * k, cy = (a.y + b.y) / 2 + dx * k;
  if ((cy > (a.y + b.y) / 2) === (bend !== 'down')) { cx = (a.x + b.x) / 2 + dy * k; cy = (a.y + b.y) / 2 - dx * k; }
  return u => ({ x: (1 - u) * (1 - u) * a.x + 2 * (1 - u) * u * cx + u * u * b.x, y: (1 - u) * (1 - u) * a.y + 2 * (1 - u) * u * cy + u * u * b.y });
}
function tourAnimate() {
  cancelAnimationFrame(TANIM); TANIM = 0;
  const to = tourTarget(), from = TPOS;
  if (!from || reduceMotion()) { TPOS = to; return tourApply(to); }
  const ctr = h => ({ x: h.l + h.w / 2, y: h.t + h.h / 2 });
  // Only two moves arc, in either direction: step 4 to 5 bulges up, and 5 to 6 bulges down so it
  // stays on screen. Every other move travels in a straight line.
  const pair = Math.min(from.i, to.i) + '-' + Math.max(from.i, to.i), bend = pair === '3-4' ? 'up' : pair === '4-5' ? 'down' : 'none';
  const holeArc = arcPath(ctr(from.h), ctr(to.h), bend), cardArc = arcPath({ x: from.c.l, y: from.c.t }, { x: to.c.l, y: to.c.t }, bend);
  const dist = Math.hypot(ctr(to.h).x - ctr(from.h).x, ctr(to.h).y - ctr(from.h).y), dur = Math.min(900, 450 + dist * .4), t0 = performance.now();
  const lerp = (a, b, u) => a + (b - a) * u;
  const frame = now => {
    const u = easeInOut(Math.min(1, (now - t0) / dur)), hc = holeArc(u), cc = cardArc(u), w = lerp(from.h.w, to.h.w, u), h = lerp(from.h.h, to.h.h, u);
    tourApply({ h: { l: hc.x - w / 2, t: hc.y - h / 2, w, h }, c: { l: cc.x, t: cc.y } });
    if (u < 1) TANIM = requestAnimationFrame(frame); else { TANIM = 0; TPOS = to; }
  };
  TANIM = requestAnimationFrame(frame);
}
$('#tourNext').addEventListener('click', () => { if (TI >= TOUR.length - 1) return tourEnd(); TI++; tourShow(); });
$('#tourBack').addEventListener('click', () => { if (TI > 0) { TI--; tourShow(); } });
$('#tourSkip').addEventListener('click', tourEnd);
addEventListener('resize', tourPlace); addEventListener('scroll', tourPlace, { passive: true });
document.addEventListener('keydown', e => {
  if (TI < 0) return;
  if (e.key === 'Escape') { e.preventDefault(); tourEnd(); }
  else if (e.key === 'ArrowRight') $('#tourNext').click();
  else if (e.key === 'ArrowLeft') $('#tourBack').click();
  else if (e.key === 'Tab') { // keep focus inside the tour card
    const bs = [...$('#tourCard').querySelectorAll('button')].filter(b => b.style.visibility !== 'hidden'), i = bs.indexOf(document.activeElement);
    e.preventDefault(); bs[(i + (e.shiftKey ? -1 : 1) + bs.length) % bs.length].focus();
  }
});

/* ---------- start ---------- */
function start(text, name) {
  RAW = BT.parseCSV(text, SAMPLE_FILE); FILE = name; SAMPLE_META = { n: RAW.t.length, a: RAW.t[0] * 1000, b: RAW.t[RAW.t.length - 1] * 1000 };
  let saved = null; try { saved = JSON.parse(localStorage.getItem('bt.current') || 'null'); } catch (e) {}
  STRAT = saved ? BT.normalize(saved) : fromPreset('nyo');
  if (!STRAT.symbol) STRAT.symbol = RAW.symbol || 'EURUSD';
  if (savedList()[STRAT.name]) GUEST_CUR = STRAT.name;
  setupDataBar(); renderBuilder(); renderDataSel();
  if (sampleHidden()) noData(); else runNow();
  renderHome();
}
Flow.mount($('#flow'), {
  get: () => STRAT,
  change: full => { if (full) renderBuilder(); scheduleRun(); },
  kinds: () => KINDS.filter(k => k[0] !== 'column' || hasCols()),
  defOperand: k => defOperand(k),
  cols: () => Object.keys((RAW && RAW.cols) || {}),
  toast: m => toast(m)
});
renderAccount();
showView(VIEW, false);
const authReady = Store.available() ? Store.init(onAuth).then(u => { if (u && (!USER || USER.id !== u.id)) onAuth('INITIAL', u); }).catch(err => toast('Accounts are unavailable right now: ' + err.message)) : Promise.resolve();
// First visit: show the tour once the arrival fade has finished.
authReady.then(() => setTimeout(() => { if (TI < 0 && !tourSeen()) tourStart(); }, document.documentElement.classList.contains('arrive') ? 1000 : 400));
fetch(SAMPLE_FILE).then(r => { if (!r.ok) throw new Error(r.status); return r.text(); })
  .then(t => start(t, SAMPLE_NAME))
  .catch(() => { STRAT = fromPreset('nyo'); renderBuilder(); $('#dataChip').textContent = 'Upload a CSV to begin'; $('#results').innerHTML = '<h2>Upload price data</h2><p class="empty">Drop a CSV with time, open, high, low and close columns anywhere on this page, or use Upload CSV. TradingView, MetaTrader and most broker exports work.</p>'; });
}

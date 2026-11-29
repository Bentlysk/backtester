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

function opndHTML(o, path) {
  let h = `<div class="opnd">` + sel(path + '.kind', KINDS.filter(k => k[0] !== 'column' || Object.keys(RAW ? RAW.cols : {}).length), o.kind, 'data-kind aria-label="Value type"');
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

function ruleHTML(side) {
  const r = STRAT.entry[side], base = 'entry.' + side;
  let h = `<div class="match">Enter when ${sel(base + '.match', [['all', 'all'], ['any', 'any']], r.match, 'aria-label="Match"')} of these are true on a bar's close</div>`;
  if (!r.conditions.length) h += `<p class="hint">No ${side} conditions, so no ${side} trades.</p>`;
  r.conditions.forEach((c, i) => {
    const p = base + '.conditions.' + i;
    h += `<div class="rule"><div class="rule-top"><span class="chip">Condition ${i + 1}</span><button class="btn x" type="button" data-del="${p}" aria-label="Remove condition ${i + 1}">×</button></div>
      ${opndHTML(c.left, p + '.left')}${sel(p + '.op', OPS, c.op, 'class="opsel" aria-label="Comparison"')}${opndHTML(c.right, p + '.right')}</div>`;
  });
  h += `<div class="row-actions"><button class="btn small" type="button" data-add="${base}.conditions">+ Add condition</button>`;
  if (side === 'short') h += `<button class="btn small" type="button" data-mirror>Copy long rules, mirrored</button>`;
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
  return `<p class="hint">${Store.available() ? '<button class="btn link" type="button" data-signin>Sign in</button> to keep strategies, price files and results across devices. Until then, strategies stay in this browser.' : 'Strategies saved here stay in this browser.'}</p>
    <div class="row-actions"><button class="btn small" type="button" data-save>Save “${esc(s.name || 'strategy')}”</button>
      ${Object.keys(saved).length ? `<select id="savedSel" style="width:auto;min-height:34px"><option value="">Open saved…</option>${Object.keys(saved).map(k => `<option value="${esc(k)}">${esc(k)}</option>`).join('')}</select><button class="btn small" type="button" data-delsaved>Delete</button>` : ''}</div>`;
}

function renderBuilder() {
  if (!STRAT) return;
  const s = STRAT, saved = savedList(), x = s.exit;
  const entryNote = (s.entry.long.conditions.length + s.entry.short.conditions.length) + ' conditions';
  $('#builder').innerHTML = `
  <details class="sec" open><summary>Strategy</summary><div class="fields">
    <label class="f span2">Name<input type="text" data-k="name" value="${esc(s.name || '')}"></label>
    <label class="f">Start from a preset<select id="preset"><option value="">Choose…</option>${Object.entries(PRESET_NAMES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
    <label class="f">Trade direction${sel('direction', [['both', 'Long and short'], ['long', 'Long only'], ['short', 'Short only']], s.direction)}</label>
  </div></details>

  <details class="sec"><summary>Market and costs<span class="sum-note">${esc(s.symbol || '')} · ${fmtNum(s.costs.spreadPips, 1)} pip spread · $${fmtNum(s.costs.commissionPerLot, 2)}/lot</span></summary><div class="fields">
    <label class="f">Symbol<input type="text" data-k="symbol" data-rr value="${esc(s.symbol || '')}" maxlength="10"></label>
    <label class="f">Starting balance ($)${num('account.balance', s.account.balance, 'balance', 100, 0)}</label>
    <label class="f">Pip size${num('market.pip', s.market.pip, 'pip size', 'any', 0)}</label>
    <label class="f">Units per lot${num('market.lotSize', s.market.lotSize, 'units per lot', 1, 1)}</label>
    <label class="f">Spread (pips)${num('costs.spreadPips', s.costs.spreadPips, 'spread', 0.1, 0)}</label>
    <label class="f">Commission ($ per lot, round trip)${num('costs.commissionPerLot', s.costs.commissionPerLot, 'commission', 0.5, 0)}</label>
    <label class="f">Slippage (pips)${num('costs.slippagePips', s.costs.slippagePips, 'slippage', 0.1, 0)}</label>
  </div></details>

  <details class="sec"><summary>Session<span class="sum-note">${esc((TZS.find(t => t[0] === s.session.tz) || [0, s.session.tz])[1])} · ${s.session.from === s.session.to ? 'all day' : esc(s.session.from + '–' + s.session.to)}</span></summary><div class="fields">
    <label class="f">Time zone${sel('session.tz', TZS, s.session.tz, 'data-rr')}</label>
    <label class="f">Trading day starts${`<input type="time" data-k="session.dayStart" value="${esc(s.session.dayStart)}">`}</label>
    <label class="f">Take entries from<input type="time" data-k="session.from" value="${esc(s.session.from)}"></label>
    <label class="f">until<input type="time" data-k="session.to" value="${esc(s.session.to === '24:00' ? '00:00' : s.session.to)}"></label>
    <p class="hint span2" style="grid-column:1/-1;margin:0">Same start and end means all day. The window applies to the bar the trade fills on.</p>
    <div class="f span2" style="grid-column:1/-1"><span class="chip">Days</span><div class="days">${DAYS.map((d, i) => `<label><input type="checkbox" data-day="${i}" ${s.session.days.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div></div>
    <label class="f">Max trades per day (0 = no limit)${num('session.maxTradesPerDay', s.session.maxTradesPerDay, 'max trades per day', 1, 0)}</label>
  </div></details>

  <details class="sec"${s.ranges.length ? ' open' : ''}><summary>Opening ranges<span class="sum-note">${s.ranges.length || 'none'}</span></summary>
    <p class="hint">The high and low of the bars inside a time window each day. Use them in conditions, stops and targets once the window has closed.</p>
    ${s.ranges.map((r, i) => `<div class="rule"><div class="rule-top"><span class="chip">Range ${i + 1}</span><button class="btn x" type="button" data-del="ranges.${i}" aria-label="Remove range ${i + 1}">×</button></div>
      <div class="fields" style="padding:0"><label class="f">Starts at<input type="time" data-k="ranges.${i}.start" data-rr value="${esc(r.start)}"></label><label class="f">Length (minutes)${num('ranges.' + i + '.minutes', r.minutes, 'minutes', 1, 1)}</label></div></div>`).join('')}
    <div class="row-actions"><button class="btn small" type="button" data-addrange>+ Add range</button></div>
  </details>

  <details class="sec" open><summary>Long entry<span class="sum-note">${s.entry.long.conditions.length} condition${s.entry.long.conditions.length === 1 ? '' : 's'}</span></summary>${ruleHTML('long')}</details>
  <details class="sec" open><summary>Short entry<span class="sum-note">${s.entry.short.conditions.length} condition${s.entry.short.conditions.length === 1 ? '' : 's'}</span></summary>${ruleHTML('short')}</details>

  <details class="sec" open><summary>Exits</summary><div class="fields">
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

  <details class="sec" open><summary>Position size</summary><div class="fields">
    <label class="f span2">Size each trade by${sel('sizing.type', [['riskPct', '% of balance at risk'], ['riskUsd', 'Fixed $ at risk'], ['lots', 'Fixed lots']], s.sizing.type, 'data-rr')}</label>
    <label class="f">${s.sizing.type === 'riskPct' ? 'Risk per trade (%)' : s.sizing.type === 'riskUsd' ? 'Risk per trade ($)' : 'Lots'}${num('sizing.value', s.sizing.value, 'size', s.sizing.type === 'lots' ? 0.01 : 0.1, 0)}</label>
    <label class="f">Max lots${num('sizing.maxLots', s.sizing.maxLots, 'max lots', 0.01, 0.01)}</label>
  </div></details>

  <details class="sec"${USER ? ' open' : ''}><summary>${USER ? 'Your strategies' : 'Save and share'}<span class="sum-note">${USER ? SV.strategies.length + ' saved' : ''}</span></summary>
    ${saveHTML(s, saved)}
    <label class="f">Strategy as JSON (the same format the AI will write)<textarea id="json" spellcheck="false"></textarea></label>
    <div class="row-actions" style="padding-top:8px"><button class="btn small" type="button" data-copyjson>Copy JSON</button><button class="btn small" type="button" data-applyjson>Apply pasted JSON</button></div>
  </details>`;
  $('#json').value = JSON.stringify(STRAT, null, 2);
}

/* ---------- builder events ---------- */
let runTimer = 0;
function scheduleRun() { clearTimeout(runTimer); runTimer = setTimeout(runNow, 220); const j = $('#json'); if (j && document.activeElement !== j) j.value = JSON.stringify(STRAT, null, 2); persist(); }
function persist() { try { localStorage.setItem('bt.current', JSON.stringify(STRAT)); } catch (e) {} }

function onField(e) {
  const el = e.target;
  if (el.id === 'preset' && el.value) { STRAT = fromPreset(el.value); CUR_ID = null; focusTrade = -1; renderBuilder(); scheduleRun(); return; }
  if (el.id === 'srvSel') { const r = SV.strategies.find(x => x.id === el.value); if (r) { STRAT = BT.normalize(r.spec); STRAT.name = r.name; CUR_ID = r.id; focusTrade = -1; renderBuilder(); scheduleRun(); toast('Opened “' + r.name + '”.'); } return; }
  if (el.id === 'savedSel' && el.value) { const s = savedList()[el.value]; if (s) { STRAT = BT.normalize(s); CUR_ID = null; renderBuilder(); scheduleRun(); } return; }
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
$('#builder').addEventListener('input', e => { if (e.target.tagName !== 'SELECT' && e.target.type !== 'checkbox') onField(e); });
$('#builder').addEventListener('change', onField);
$('#builder').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.add) { getP(STRAT, b.dataset.add).push(cond(op('price', { field: 'close' }), 'crossesAbove', op('sma', { period: 20, source: 'close' }))); renderBuilder(); scheduleRun(); }
  else if (b.dataset.del) { const ks = b.dataset.del.split('.'), i = +ks.pop(); getP(STRAT, ks.join('.')).splice(i, 1); renderBuilder(); scheduleRun(); }
  else if (b.dataset.mirror != null) { STRAT.entry.short = BT.mirror(STRAT.entry.long); renderBuilder(); scheduleRun(); toast('Short rules now mirror the long rules.'); }
  else if (b.dataset.addrange != null) { let n = 1; while (STRAT.ranges.some(r => r.id === 'r' + n)) n++; STRAT.ranges.push({ id: 'r' + n, start: '08:00', minutes: 60 }); renderBuilder(); scheduleRun(); }
  else if (b.dataset.save != null) { const all = savedList(); all[STRAT.name || 'Strategy'] = clone(STRAT); try { localStorage.setItem('bt.saved', JSON.stringify(all)); toast('Saved in this browser.'); } catch (err) { toast('This browser blocked saving.'); } renderBuilder(); }
  else if (b.dataset.delsaved != null) { const k = $('#savedSel').value; if (!k) return toast('Choose a saved strategy first.'); const all = savedList(); delete all[k]; try { localStorage.setItem('bt.saved', JSON.stringify(all)); } catch (err) {} renderBuilder(); toast('Deleted “' + k + '”.'); }
  else if (b.dataset.signin != null) openAuth('in');
  else if (b.dataset.ssave != null || b.dataset.ssaveas != null) {
    const asNew = b.dataset.ssaveas != null, name = (STRAT.name || 'Strategy').slice(0, 120);
    busy(b, true);
    Store.saveStrategy(asNew ? null : CUR_ID, name, STRAT).then(row => {
      SV.strategies = [row].concat(SV.strategies.filter(r => r.id !== row.id)); CUR_ID = row.id; renderBuilder(); toast('Saved “' + row.name + '” to your account.');
    }, err => { busy(b, false); toast('Could not save: ' + err.message); });
  }
  else if (b.dataset.sdel != null) confirmClick(b, () => {
    const id = CUR_ID, nm = (SV.strategies.find(r => r.id === id) || {}).name;
    Store.deleteStrategy(id).then(() => { SV.strategies = SV.strategies.filter(r => r.id !== id); CUR_ID = null; renderBuilder(); toast('Deleted “' + nm + '”.'); }, err => toast('Could not delete: ' + err.message));
  });
  else if (b.dataset.copyjson != null) copy(JSON.stringify(STRAT, null, 2), 'Strategy JSON copied.');
  else if (b.dataset.applyjson != null) { try { STRAT = BT.normalize(JSON.parse($('#json').value)); CUR_ID = null; renderBuilder(); scheduleRun(); toast('Strategy applied.'); } catch (err) { toast('That JSON could not be read: ' + err.message); } }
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
  $('#dataChip').innerHTML = `<b>${esc(STRAT.symbol || RAW.symbol || 'Data')}</b> · ${esc(tfLabel(d.barSec))} bars · ${esc(f(d.t[0]))} – ${esc(f(d.t[d.t.length - 1]))} · ${d.t.length.toLocaleString()} bars${FILE ? ' · ' + esc(FILE) : ''}`;
}
function dsLabel(r) { return r.name + (r.symbol ? ' · ' + r.symbol : '') + (r.bar_seconds ? ' · ' + tfLabel(r.bar_seconds) : '') + (r.bar_count ? ' · ' + r.bar_count.toLocaleString() + ' bars' : ''); }
function renderDataSel() {
  const sel = $('#dsSel'), del = $('#dsDel');
  if (!USER || !SV.datasets.length) { sel.style.display = 'none'; del.style.display = 'none'; return; }
  const unsaved = !CUR_DS && FILE && FILE !== SAMPLE_NAME;
  sel.innerHTML = (unsaved ? `<option value="" selected>${esc(FILE)} (not saved)</option>` : '') +
    `<option value="sample"${!CUR_DS && !unsaved ? ' selected' : ''}>Sample: simulated 15m prices</option>` +
    SV.datasets.map(r => `<option value="${esc(r.id)}"${CUR_DS && CUR_DS.id === r.id ? ' selected' : ''}>${esc(dsLabel(r))}</option>`).join('');
  sel.style.display = ''; del.style.display = CUR_DS ? '' : 'none'; del.textContent = '×'; delete del.dataset.armed;
}
$('#dsSel').addEventListener('change', e => {
  const v = e.target.value; if (!v) return;
  if (v === 'sample') return fetch(SAMPLE_FILE).then(r => r.text()).then(t => useData(BT.parseCSV(t, SAMPLE_FILE), SAMPLE_NAME, null)).catch(() => toast('Could not load the sample.'));
  const row = SV.datasets.find(r => r.id === v); if (!row) return;
  toast('Opening ' + row.name + '…');
  Store.downloadDataset(row).then(t => { useData(BT.parseCSV(t, row.name), row.name, row); toast('Opened ' + row.name + '.'); }, err => { toast('Could not open that file: ' + err.message); renderDataSel(); });
});
$('#dsDel').addEventListener('click', e => confirmClick(e.currentTarget, () => {
  const row = CUR_DS; if (!row) return;
  Store.deleteDataset(row).then(() => { SV.datasets = SV.datasets.filter(r => r.id !== row.id); CUR_DS = null; FILE = row.name + ' (deleted from account)'; renderDataSel(); updateChip(LAST); toast('Deleted ' + row.name + ' from your account.'); },
    err => toast('Could not delete: ' + err.message));
}));
$('#from').addEventListener('change', scheduleRun);
$('#to').addEventListener('change', scheduleRun);
$('#tf').addEventListener('change', e => { STRAT.timeframe = e.target.value; focusTrade = -1; scheduleRun(); });
$('#uploadBtn').addEventListener('click', () => $('#file').click());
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
    if (!USER) addGuestFile(f.name, d);
    renderHome();
    if (!USER) return toast('Loaded ' + d.t.length.toLocaleString() + ' bars from ' + f.name + '.' + (Store.available() ? ' Sign in to keep files.' : ''));
    toast('Loaded ' + d.t.length.toLocaleString() + ' bars. Saving to your account…');
    Store.uploadDataset(f, { name: f.name.slice(0, 200), symbol: (d.symbol || '').slice(0, 20) || null, bar_seconds: d.barSec, bar_count: d.t.length,
      first_bar: new Date(d.t[0] * 1000).toISOString(), last_bar: new Date(d.t[d.t.length - 1] * 1000).toISOString(), size_bytes: f.size })
      .then(row => { SV.datasets.unshift(row); if (RAW === d) CUR_DS = row; renderDataSel(); renderHome(); toast('Saved ' + f.name + ' to your account.'); },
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
  } catch (err) {
    LAST = null;
    $('#results').innerHTML = `<div class="warn"><p>${esc(err.message)}</p></div>`;
  }
}

function tzFmt(sec, opts) { return new Date(sec * 1000).toLocaleString('en-GB', Object.assign({ timeZone: STRAT.session.tz, hour12: false }, opts)); }
const fmtWhen = sec => tzFmt(sec, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const priceDigits = () => Math.max(2, Math.round(-Math.log10(STRAT.market.pip)) + 1);

function renderResults(r) {
  const s = r.stats, tzName = (TZS.find(t => t[0] === STRAT.session.tz) || [0, STRAT.session.tz])[1];
  const warn = r.warnings.length ? `<div class="warn">${r.warnings.map(w => `<p>${esc(w)}</p>`).join('')}</div>` : '';
  if (!s.trades) {
    $('#results').innerHTML = warn + `<h2>No trades</h2><p class="empty">None of the entry conditions fired in this period with these filters. Try a wider session window, more days, or a different period.</p>
      <div class="panel-title"><h2>Price</h2></div><div class="fig" id="pxFig"></div>${runsHTML()}`;
    drawPrice(r); bindRuns();
    return;
  }
  const kpi = (label, val, c = '') => `<div class="kpi"><span>${label}</span><b class="${c}">${val}</b></div>`;
  $('#results').innerHTML = warn + `
    <div class="headline"><span class="big ${cls(s.net)}">${fmtMoney(s.net, true)}</span>
      <span class="chip">${fmtPct(s.returnPct, true)} on ${fmtMoney(STRAT.account.balance)} · ${s.trades} trade${s.trades === 1 ? '' : 's'} · ${esc(STRAT.name || '')}</span>
      ${USER ? '<button class="btn small" type="button" id="saveRun" style="margin-left:auto">Save result</button>' : ''}</div>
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
    Store.saveRun({ strategy_name: (STRAT.name || 'Strategy').slice(0, 120), strategy: STRAT, dataset_id: CUR_DS ? CUR_DS.id : null, dataset_name: String(FILE).slice(0, 200),
      period_from: $('#from').value || null, period_to: $('#to').value || null, stats })
      .then(row => { SV.runs.unshift(row); renderResults(LAST); toast('Result saved.'); }, err => { busy(sr, false); toast('Could not save the result: ' + err.message); });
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
  const a = $('#acct');
  if (!Store.available()) { a.innerHTML = ''; return; }
  a.innerHTML = USER ? `<button class="btn link" type="button" id="acctBtn" title="Account settings">${esc(USER.email || 'Account')}</button><button class="btn small" type="button" id="signOut">Sign out</button>`
                     : `<button class="btn primary" type="button" id="signIn">Sign in</button>`;
}
$('#acct').addEventListener('click', e => {
  if (e.target.id === 'signIn') openAuth('in');
  if (e.target.id === 'acctBtn') openAuth('account');
  if (e.target.id === 'signOut') Store.signOut().then(leaveToLanding, err => toast(err.message));
});
// After signing out, fade to black and go back to the landing page, which fades in from black.
function leaveToLanding() {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.classList.remove('arrive'); document.documentElement.classList.add('leave');
  setTimeout(() => { location.href = '/'; }, reduce ? 0 : 350);
}
let AUTH_MODE = 'in';
const AUTH = {
  in: { title: 'Sign in', lead: 'Your strategies, price files and results are saved to your account.', go: 'Sign in', links: [['up', 'Create an account'], ['reset', 'Forgot password?']] },
  up: { title: 'Create an account', lead: 'Use at least 8 characters for your password. We will email you a link to confirm the address.', go: 'Create account', links: [['in', 'I already have an account']] },
  reset: { title: 'Reset your password', lead: 'We will email you a link to choose a new password.', go: 'Send reset link', links: [['in', 'Back to sign in']] },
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
  if (mode === 'account') $('#authLead').textContent = 'Signed in as ' + (USER ? USER.email : '') + '. ' + plural(SV.strategies.length, 'strategy', 'strategies') + ', ' + plural(SV.datasets.length, 'price file') + ' and ' + plural(SV.runs.length, 'saved result') + '.';
  $('#authGo').classList.toggle('danger', mode === 'delete');
  $('#legal').style.display = mode === 'up' ? '' : 'none';
  $('#authLinks').innerHTML = m.links.map(([k, t]) => `<button class="btn link" type="button" data-mode="${k}">${esc(t)}</button>`).join('');
  const am = $('#authMsg'); am.textContent = msg || ''; am.className = 'dlg-msg';
  if (!dlg.open) dlg.showModal();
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
    if (AUTH_MODE === 'in') { await Store.signIn(email, pw); $('#authDlg').close(); toast('Signed in.'); }
    else if (AUTH_MODE === 'up') { const r = await Store.signUp(email, pw); if (r.needsConfirm) say('Check your inbox for a confirmation link, then sign in here.', true); else { $('#authDlg').close(); toast('Account created.'); } }
    else if (AUTH_MODE === 'reset') { await Store.resetPassword(email); say('If that email has an account, a reset link is on its way.', true); }
    else if (AUTH_MODE === 'newpw') { await Store.updatePassword(pw); $('#authDlg').close(); toast('Password updated.'); }
    else if (AUTH_MODE === 'account') { openAuth('newpw'); go.disabled = false; return; }
    else if (AUTH_MODE === 'delete') {
      say('Deleting your files and account…', true);
      await Store.deleteAccount(pw);
      USER = null; renderAccount(); await refreshAll(); $('#authDlg').close(); toast('Your account and everything saved to it have been deleted.');
    }
  } catch (err) { say(err.message, false); }
  go.disabled = false;
});
async function refreshAll() {
  if (!USER) { SV.strategies = []; SV.datasets = []; SV.runs = []; SV.folders = []; CUR_ID = null; CUR_DS = null; G = gState(); }
  else {
    // Folders need the latest setup.sql; until it has been run the home page simply works without them.
    const fl = Store.listFolders().then(r => { FOLDERS_OK = true; return r || []; }, () => { FOLDERS_OK = false; return []; });
    try { const [a, b, c, d] = await Promise.all([Store.listStrategies(), Store.listDatasets(), Store.listRuns(), fl]); SV.strategies = a || []; SV.datasets = b || []; SV.runs = c || []; SV.folders = d; }
    catch (err) { toast('Could not load your saved items: ' + err.message); }
  }
  renderBuilder(); renderDataSel(); renderHome(); if (LAST) renderResults(LAST);
}
function onAuth(event, user) {
  const changed = (user && user.id) !== (USER && USER.id);
  USER = user; renderAccount();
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
let gfN = 0, EDITING = null, VIEW = document.documentElement.classList.contains('view-work') ? 'work' : 'home';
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
    <button class="nm" type="button" data-act="open" title="Open ${esc(it.name)}">${esc(it.name)}</button><span class="meta">${esc(it.meta)}</span>
    <span class="acts">${it.fixed ? '' : ib('move', 'Move to…', I.move) + ib('del', 'Delete', I.trash)}</span></div></li>`;
}
function secHTML(sec) {
  const S = SECS[sec], its = items(sec), fs = folders(sec), canFold = !USER || FOLDERS_OK;
  const tools = (canFold ? `<button class="btn small" type="button" data-act="newfolder" data-sec="${sec}">New folder</button>` : '') +
    (sec === 'strategies' ? '<button class="btn small primary" type="button" data-act="newstrat">New strategy</button>' : '<button class="btn small primary" type="button" data-act="upload">Upload CSV</button>');
  const note = USER && !FOLDERS_OK ? '<p class="box-note">Folders switch on once the database has been updated with the latest setup.sql.</p>' : '';
  const sample = sec === 'datasets' ? itemRow(sec, { id: 'sample', name: 'Sample: simulated EURUSD, 15m', meta: 'Built in · not real prices', cur: FILE === SAMPLE_NAME, fixed: true }) : '';
  const empty = its.length || fs.length ? '' : `<li class="empty-note">${sec === 'strategies'
    ? 'No saved strategies yet. Build one in the backtester and press Save' + (USER ? '.' : ' to keep it in this browser.')
    : 'No CSVs yet. Upload one, or drop a file anywhere on this page.'}</li>`;
  return `<section class="box" id="sec-${sec}" data-sec="${sec}" aria-labelledby="h-${sec}"><div class="box-head"><h2 id="h-${sec}">${S.title}</h2><span class="count">${plural(its.length, S.one, S.many)}</span><div class="tools">${tools}</div></div>${note}
    <ul class="tree" role="tree" aria-labelledby="h-${sec}">${sample}${tree(sec, null, fs, its)}${empty}</ul></section>`;
}
function renderHome() {
  const h = $('#home'); if (!h || VIEW !== 'home') return;
  const lead = USER ? 'Your strategies and price files, saved to your account. Make folders and drag things into them to keep it all tidy.'
    : 'You are using Caffeine without an account, so strategies and folders stay in this browser and CSVs last until you close the tab.' + (Store.available() ? ' <button class="btn link" type="button" data-signin style="min-height:0">Sign in</button> to keep everything.' : '');
  h.innerHTML = `<div class="home-head"><div><h2 class="hello" id="homeTitle">${USER ? 'Welcome back' : 'Your workspace'}</h2><p>${lead}</p></div>
    <div class="acts"><button class="btn link" type="button" id="tourBtn">Take the tour</button><button class="btn primary" type="button" id="openWork">${STRAT && STRAT.name ? 'Continue “' + esc(STRAT.name) + '”' : 'Open the backtester'}</button></div></div>
    <div class="cols">${secHTML('strategies')}${secHTML('datasets')}</div>`;
  const r = h.querySelector('input.ren'); if (r) { r.focus(); r.select(); }
}

function showView(v, push = true) {
  VIEW = v; const de = document.documentElement;
  de.classList.toggle('view-home', v === 'home'); de.classList.toggle('view-work', v === 'work');
  if (push && (location.hash === '#backtest') !== (v === 'work')) history.pushState(null, '', v === 'work' ? '#backtest' : location.pathname + location.search);
  document.title = v === 'home' ? 'Caffeine · Home' : 'Caffeine · Backtester';
  if (v === 'home') renderHome();
  scrollTo(0, 0);
}
addEventListener('popstate', () => showView(location.hash === '#backtest' ? 'work' : 'home', false));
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
  if (sec === 'strategies' && USER) return Store.deleteStrategy(id).then(() => { const nm = (SV.strategies.find(r => r.id === id) || {}).name; SV.strategies = SV.strategies.filter(r => r.id !== id); if (CUR_ID === id) CUR_ID = null; renderBuilder(); renderHome(); toast('Deleted “' + nm + '”.'); }, err => toast('Could not delete: ' + err.message));
  if (sec === 'strategies') { const all = savedList(); delete all[id]; try { localStorage.setItem('bt.saved', JSON.stringify(all)); } catch (e) {} delete G.place['s:' + id]; gSave(); renderBuilder(); renderHome(); return toast('Deleted “' + id + '”.'); }
  if (USER) { const row = SV.datasets.find(r => r.id === id); if (!row) return;
    return Store.deleteDataset(row).then(() => { SV.datasets = SV.datasets.filter(r => r.id !== id); if (CUR_DS && CUR_DS.id === id) { CUR_DS = null; FILE = row.name + ' (deleted from account)'; updateChip(LAST); } renderDataSel(); renderHome(); toast('Deleted ' + row.name + ' from your account.'); }, err => toast('Could not delete: ' + err.message)); }
  const i = GUEST_FILES.findIndex(f => f.id === id); if (i >= 0) { const [f] = GUEST_FILES.splice(i, 1); delete GFILE_PLACE[id]; renderHome(); toast('Removed ' + f.name + '.'); }
}
function openStrategy(spec, name, id) { STRAT = BT.normalize(spec); if (name) STRAT.name = name; CUR_ID = id || null; focusTrade = -1; renderBuilder(); scheduleRun(); showView('work'); }
function openItem(sec, id) {
  if (sec === 'strategies') {
    if (USER) { const r = SV.strategies.find(x => x.id === id); if (r) openStrategy(r.spec, r.name, r.id); }
    else { const s = savedList()[id]; if (s) openStrategy(s, null, null); }
    return;
  }
  if (id === 'sample') { if (FILE === SAMPLE_NAME) return showView('work'); return fetch(SAMPLE_FILE).then(r => r.text()).then(t => { useData(BT.parseCSV(t, SAMPLE_FILE), SAMPLE_NAME, null); showView('work'); }).catch(() => toast('Could not load the sample.')); }
  if (USER) { const row = SV.datasets.find(r => r.id === id); if (!row) return; if (CUR_DS && CUR_DS.id === id) return showView('work');
    toast('Opening ' + row.name + '…');
    return Store.downloadDataset(row).then(t => { useData(BT.parseCSV(t, row.name), row.name, row); showView('work'); }, err => toast('Could not open that file: ' + err.message)); }
  const f = GUEST_FILES.find(x => x.id === id); if (f) { useData(f.data, f.name, null); showView('work'); }
}
function addGuestFile(name, d) { GUEST_FILES.unshift({ id: 'g' + (++gfN), name, data: d, meta: { symbol: d.symbol, bar_seconds: d.barSec, bar_count: d.t.length } }); }

const homeEl = $('#home');
homeEl.addEventListener('click', e => {
  const b = e.target.closest('button'), row = e.target.closest('.row');
  if (b && b.dataset.signin != null) return openAuth('in');
  if (b && b.id === 'tourBtn') return tourStart();
  if (b && b.id === 'openWork') return showView('work');
  if (row && row.querySelector('input.ren')) return;
  const act = b ? b.dataset.act : row ? (row.dataset.kind === 'folder' ? 'toggle' : 'open') : null; if (!act) return;
  if (act === 'newstrat') { STRAT = fromPreset('blank'); CUR_ID = null; focusTrade = -1; renderBuilder(); scheduleRun(); return showView('work'); }
  if (act === 'upload') return $('#file').click();
  if (act === 'newfolder') return newFolder(b.dataset.sec, null);
  if (!row) return;
  const { kind, id, sec } = row.dataset;
  if (act === 'toggle') { const li = row.parentElement, shut = !li.classList.contains('shut'); li.classList.toggle('shut', shut); li.setAttribute('aria-expanded', !shut); shut ? SHUT.add(id) : SHUT.delete(id); saveShut(); const tw = row.querySelector('.tw'); tw.setAttribute('aria-label', (shut ? 'Open ' : 'Close ') + row.querySelector('.nm').textContent); }
  else if (act === 'open') openItem(sec, id);
  else if (act === 'sub') newFolder(sec, id);
  else if (act === 'rename') { EDITING = id; renderHome(); }
  else if (act === 'move') openMove(kind, sec, id);
  else if (act === 'del') kind === 'folder' ? deleteFolder(sec, id) : confirmClick(b, () => deleteItem(sec, id));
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

/* ---------- first-visit tour ---------- */
const TOUR_KEY = 'caffeine.tour.done';
const TOUR = [
  { view: 'home', t: 'Welcome to Caffeine', b: 'This is your home page, the first thing you see after signing in. Here is a quick look around. It takes under a minute.' },
  { view: 'home', el: '#sec-strategies', t: 'Your strategies', b: 'Everything you save from the backtester lands here. Make folders, then drag strategies into them. Folders can go inside other folders too.' },
  { view: 'home', el: '#sec-datasets', t: 'Your price data', b: 'Upload CSVs exported from TradingView, MetaTrader or your broker, and sort them into folders the same way. A simulated sample is always here to practise on.' },
  { view: 'home', el: '#openWork', t: 'Open the backtester', b: 'Pick up where you left off, or click any strategy or file above to open it.' },
  { view: 'work', el: '#builder', t: 'Build the rules', b: 'Set the session, entry conditions, stops, targets and position size. Every change re-runs the test straight away.' },
  { view: 'work', el: '#results', t: 'Read the results', b: 'Balance and drawdown, every trade on the price chart, and the full trade list. Signed in, you can save a result to compare it later.' },
  { view: 'work', el: '#homeLink', t: 'Back home any time', b: 'Click Caffeine to come back to your home page. You can replay this tour from there with Take the tour.' }
];
let TI = -1, tourT = 0;
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function tourSeen() { try { if (localStorage.getItem(TOUR_KEY)) return true; } catch (e) {} return !!(USER && USER.user_metadata && USER.user_metadata.tour_done); }
function tourStart() { TI = 0; $('#tour').hidden = false; tourShow(); }
function tourEnd() {
  if (TI < 0) return; TI = -1; $('#tour').hidden = true;
  try { localStorage.setItem(TOUR_KEY, '1'); } catch (e) {}
  Store.markTourSeen();
  if (VIEW !== 'home') showView('home');
  const tb = $('#tourBtn'); if (tb) tb.focus();
}
function tourShow() {
  const s = TOUR[TI]; if (VIEW !== s.view) showView(s.view);
  $('#tourStep').textContent = (TI + 1) + ' of ' + TOUR.length; $('#tourTitle').textContent = s.t; $('#tourBody').textContent = s.b;
  $('#tourBack').style.visibility = TI ? '' : 'hidden'; $('#tourNext').textContent = TI === TOUR.length - 1 ? 'Done' : 'Next';
  const el = s.el && document.querySelector(s.el);
  if (el) { const r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: r.height > innerHeight * .8 ? 'start' : 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }); }
  tourPlace(); clearTimeout(tourT); tourT = setTimeout(tourPlace, reduceMotion() ? 0 : 450);
  $('#tourNext').focus({ preventScroll: true });
}
function tourPlace() {
  if (TI < 0) return;
  const s = TOUR[TI], el = s.el && document.querySelector(s.el), hole = $('#tourHole'), card = $('#tourCard');
  const vw = document.documentElement.clientWidth, vh = innerHeight, cw = card.offsetWidth, ch = card.offsetHeight, m = 16, pad = 8;
  if (!el) { hole.classList.add('none'); card.style.left = (vw - cw) / 2 + 'px'; card.style.top = Math.max(m, (vh - ch) / 2) + 'px'; return; }
  hole.classList.remove('none');
  const r = el.getBoundingClientRect(), L = Math.max(r.left - pad, 4), T = Math.max(r.top - pad, 4), R = Math.min(r.right + pad, vw - 4), B = Math.min(r.bottom + pad, vh - 4);
  Object.assign(hole.style, { left: L + 'px', top: T + 'px', width: Math.max(0, R - L) + 'px', height: Math.max(0, B - T) + 'px' });
  const clampY = y => Math.min(Math.max(m, y), vh - ch - m), clampX = x => Math.min(Math.max(m, x), vw - cw - m);
  let top, left;
  if (vh - B >= ch + m + 12) top = B + 12;
  else if (T >= ch + m + 12) top = T - ch - 12;
  else if (vw - R >= cw + 2 * m) { left = R + 16; top = clampY(T); }
  else if (L >= cw + 2 * m) { left = L - cw - 16; top = clampY(T); }
  else top = vh - ch - m;
  card.style.left = (left == null ? clampX(L) : left) + 'px'; card.style.top = top + 'px';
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
  RAW = BT.parseCSV(text, SAMPLE_FILE); FILE = name;
  let saved = null; try { saved = JSON.parse(localStorage.getItem('bt.current') || 'null'); } catch (e) {}
  STRAT = saved ? BT.normalize(saved) : fromPreset('nyo');
  if (!STRAT.symbol) STRAT.symbol = RAW.symbol || 'EURUSD';
  setupDataBar(); renderBuilder(); renderDataSel(); runNow(); renderHome();
}
renderAccount();
showView(VIEW, false);
const authReady = Store.available() ? Store.init(onAuth).then(u => { if (u && (!USER || USER.id !== u.id)) onAuth('INITIAL', u); }).catch(err => toast('Accounts are unavailable right now: ' + err.message)) : Promise.resolve();
// First visit: show the tour once the arrival fade has finished.
authReady.then(() => setTimeout(() => { if (TI < 0 && !tourSeen()) tourStart(); }, document.documentElement.classList.contains('arrive') ? 1000 : 400));
fetch(SAMPLE_FILE).then(r => { if (!r.ok) throw new Error(r.status); return r.text(); })
  .then(t => start(t, SAMPLE_NAME))
  .catch(() => { STRAT = fromPreset('nyo'); renderBuilder(); $('#dataChip').textContent = 'Upload a CSV to begin'; $('#results').innerHTML = '<h2>Upload price data</h2><p class="empty">Drop a CSV with time, open, high, low and close columns anywhere on this page, or use Upload CSV. TradingView, MetaTrader and most broker exports work.</p>'; });
}

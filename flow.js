// The flowchart builder. A strategy's "space" is a rounded canvas named after its primary condition
// (an opening range, or every bar). Inside it, bricks connect top to bottom: indicators split into
// branches ("above 50"), branches lead to more bricks, and paths end in Buy, Sell or Close.
// Bricks are stored flat in space.bricks, each pointing at its parent; positions live in space.layout.
// app.js mounts this with Flow.mount(el, api) and calls Flow.render() whenever the strategy is replaced.
(() => {
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const fmtInt = n => Number(n || 0).toLocaleString('en-US');
const GAP_X = 28, GAP_Y = 64, PAD = 40, TOP = 112;      // TOP: room for the space's title pill above the first row
const BRANCH_OPS = [['gt', 'above'], ['lt', 'below'], ['gte', 'at or above'], ['lte', 'at or below'], ['crossesAbove', 'crosses above'], ['crossesBelow', 'crosses below'], ['rising', 'rising'], ['falling', 'falling'], ['other', 'other']];
const COND_OPS = BRANCH_OPS.filter(o => o[0] !== 'other');
const ACTIONS = [['buy', 'Buy'], ['sell', 'Sell'], ['close', 'Close position']];
const TYPE_NAME = { indicator: 'Indicator', branch: 'Branch', condition: 'Condition', action: 'Action', other: 'Other' };

let api = null, root = null, vp = null, stage = null, wires = null, ed = null;
let view = { x: 0, y: 0, z: 1 }, sel = null, selWire = null, edFor = null, undo = [], redo = [], counts = null;

/* ---------- reading the strategy ---------- */
const S = () => api.get();
const SP = () => { const s = S(); return s && s.spaces && s.spaces[0]; };
const B = id => SP().bricks[id];
const kidsOf = pid => Object.keys(SP().bricks).filter(id => SP().bricks[id].parent === pid);
const isLoose = id => { const sp = SP(); let p = sp.bricks[id] && sp.bricks[id].parent, n = 0; while (p && p !== 'space' && n++ < 99) { if (!sp.bricks[p]) return true; p = sp.bricks[p].parent; } return p !== 'space'; };
function isUnder(id, anc) { let p = id, n = 0; while (p && n++ < 99) { if (p === anc) return true; p = B(p) ? B(p).parent : null; } return false; }
function newId() { let n = 1; while (SP().bricks['b' + n]) n++; return 'b' + n; }

/* ---------- words ---------- */
function opText(o) {
  if (!o) return '?';
  const ago = o.shift ? ' ' + o.shift + ' bar' + (o.shift === 1 ? '' : 's') + ' ago' : '';
  switch (o.kind) {
    case 'price': return (o.field || 'close').replace(/^./, c => c.toUpperCase()) + ago;
    case 'value': return String(o.value);
    case 'sma': case 'ema': return o.kind.toUpperCase() + ' ' + o.period + (o.source && o.source !== 'close' ? ' of ' + o.source : '') + ago;
    case 'rsi': case 'atr': return o.kind.toUpperCase() + ' ' + o.period + ago;
    case 'highest': return 'Highest high ' + o.period + ago;
    case 'lowest': return 'Lowest low ' + o.period + ago;
    case 'range': { const rs = (S().ranges || []), i = rs.findIndex(r => r.id === o.id); return (rs.length > 1 ? 'Range ' + (i + 1) + ' ' : 'Range ') + ({ high: 'high', low: 'low', mid: 'middle' }[o.side] || o.side) + ago; }
    case 'prevDay': return 'Previous day ' + o.side + ago;
    case 'column': return o.name + ago;
  }
  return o.kind;
}
function testText(b) {
  if (b.op === 'other') return 'other';
  if (b.op === 'rising' || b.op === 'falling') return b.op + ' over ' + (b.bars || 1) + ' bar' + ((b.bars || 1) === 1 ? '' : 's');
  const name = (BRANCH_OPS.find(o => o[0] === b.op) || [0, b.op])[1];
  return name + ' ' + (b.right ? (b.right.kind === 'value' ? opText(b.right) : opText(b.right)) : '?');
}
function label(b) {
  switch (b.type) {
    case 'indicator': return opText(b.operand);
    case 'branch': return testText(b);
    case 'other': return 'other';
    case 'condition': return opText(b.operand) + ' ' + testText(b);
    case 'action': return (ACTIONS.find(a => a[0] === b.do) || [0, b.do])[1];
  }
  return '?';
}
function spaceTitle(sp, s) {
  if (sp.primary && sp.primary.kind === 'range') { const r = (s.ranges || []).find(x => x.id === sp.primary.id); return r ? r.minutes + ' minute opening range' : 'Opening range'; }
  return 'Every bar';
}
// Every path from the top of the space to an action, in words (used by the strategy details pop-up).
function paths(sp) {
  const out = [], bricks = sp.bricks || {};
  const kids = pid => Object.keys(bricks).filter(id => bricks[id].parent === pid);
  const walk = (id, trail, n) => {
    if (n > 64) return; const b = bricks[id];
    if (b.type === 'action') { out.push({ act: b.do, steps: trail }); return; }
    const next = b.type === 'indicator' ? trail : trail.concat(b.type === 'branch' || b.type === 'other' ? labelUnder(b, bricks) : label(b));
    kids(id).forEach(k => walk(k, next, n + 1));
  };
  const labelUnder = (b, bs) => { const p = bs[b.parent]; return (p && p.type === 'indicator' ? opText(p.operand) + ' ' : '') + testText(b); };
  kids('space').forEach(k => walk(k, [], 0));
  return out;
}

/* ---------- history ---------- */
function snap() { undo.push(JSON.stringify({ sp: SP(), ranges: S().ranges })); if (undo.length > 60) undo.shift(); redo = []; }
function restore(from, to) {
  if (!from.length) return; to.push(JSON.stringify({ sp: SP(), ranges: S().ranges }));
  const x = JSON.parse(from.pop()); S().spaces[0] = x.sp; S().ranges = x.ranges; sel = null; selWire = null; closeEd(); render(); api.change(true);
}
// Every edit goes through here: snapshot, change, redraw, re-run.
function edit(fn, opts = {}) { snap(); fn(SP()); if (opts.tidy || autoTidy()) tidy(); draw(); api.change(!!opts.full); }
const autoTidy = () => matchMedia('(max-width: 700px)').matches;

/* ---------- rendering ---------- */
function mount(el, a) {
  api = a; root = el;
  root.innerHTML = `<div class="flow-head">
      <div class="flow-tray" role="toolbar" aria-label="Add a brick">
        <span class="flow-lbl">Add</span>
        <button class="btn small" type="button" data-new="indicator" title="A value such as RSI or a moving average, that branches below">Indicator</button>
        <button class="btn small" type="button" data-new="condition" title="One test in one brick, such as ATR rising">Condition</button>
        <button class="btn small" type="button" data-new="action" title="Buy, Sell or Close position">Action</button>
      </div>
      <div class="flow-tools" role="toolbar" aria-label="Flowchart view">
        <button class="btn small" type="button" data-undo title="Undo (Ctrl+Z)">Undo</button>
        <button class="btn small" type="button" data-redo title="Redo (Ctrl+Shift+Z)">Redo</button>
        <button class="btn small" type="button" data-tidy title="Lay the tree out neatly">Tidy</button>
        <button class="btn small" type="button" data-fit title="Fit everything in view">Fit</button>
        <button class="btn small zbtn" type="button" data-zoom="-1" aria-label="Zoom out">−</button>
        <button class="btn small zbtn" type="button" data-zoom="1" aria-label="Zoom in">+</button>
      </div>
    </div>
    <div class="space" tabindex="-1"><div class="stage"><svg class="wires" aria-hidden="true"></svg></div></div>
    <p class="flow-note" aria-live="polite"></p>
    <div class="flow-ed" hidden role="dialog" aria-label="Edit brick"></div>`;
  vp = root.querySelector('.space'); stage = root.querySelector('.stage'); wires = root.querySelector('.wires'); ed = root.querySelector('.flow-ed');
  root.addEventListener('click', onClick);
  root.addEventListener('input', onEdInput); root.addEventListener('change', onEdInput);
  vp.addEventListener('pointerdown', onDown);
  vp.addEventListener('wheel', onWheel, { passive: false });
  root.addEventListener('keydown', onKey);
  addEventListener('resize', () => { if (root.offsetParent) { sizeSpace(); placeEd(); } });
  document.addEventListener('pointerdown', e => { if (ed.hidden || ed.contains(e.target) || (e.target.closest && e.target.closest('.brick,.space-top,.flow-menu,.add'))) return; closeEd(); }, true);
}

// Rebuild everything for a strategy that was just opened or replaced. Bricks are measured for the
// layout, so while the backtester is hidden this waits until shown() is called.
let pendingRender = false;
function render() {
  if (!api || !SP()) return;
  if (!root.offsetParent) { pendingRender = true; return; }
  pendingRender = false; counts = null;
  const sp = SP();
  draw();
  if (Object.keys(sp.bricks).some(id => !sp.layout[id]) || !sp.layout.space) { tidy(true); place(); }
  fit(false);
}
function redraw() { if (!api || !SP()) return; if (!root.offsetParent) { pendingRender = true; return; } draw(); placeEd(); }
function shown() { if (pendingRender) requestAnimationFrame(render); }
function reset() { undo = []; redo = []; sel = null; selWire = null; closeEd(); closeMenu(); }

function brickHTML(id, b) {
  const loose = isLoose(id), c = counts ? (b.type === 'action' ? counts.trades[id] || 0 : counts.hits[id] || 0) : null;
  const tag = b.type === 'action' ? 'act-' + b.do : b.type;
  return `<div class="brick ${tag}${loose ? ' loose' : ''}${sel === id ? ' sel' : ''}" data-id="${id}" tabindex="0" role="button" aria-label="${esc(TYPE_NAME[b.type] + ': ' + label(b) + (loose ? ', not connected' : ''))}">
    ${b.parent ? '<span class="port in" aria-hidden="true"></span>' : ''}
    <span class="bk-t">${esc(label(b))}</span>
    ${c != null && !loose ? `<span class="bk-n" title="${b.type === 'action' ? 'Trades opened from this brick' : 'Bars that reached this brick'}">${fmtInt(c)} ${b.type === 'action' ? (c === 1 ? 'trade' : 'trades') : 'bars'}</span>` : ''}
    ${b.type !== 'action' ? `<span class="port out" data-port="${id}" title="Drag to connect"></span><button class="add" type="button" data-add="${id}" aria-label="Add a brick under ${esc(label(b))}">+</button>` : ''}
  </div>`;
}
function draw() {
  const sp = SP(), s = S();
  // remember each brick's width, so one whose text changes grows or shrinks around its centre instead of jumping
  const was = {}; stage.querySelectorAll('.brick,.space-top').forEach(n => { was[n.dataset.id] = n.offsetWidth; n.remove(); });
  const title = sp.title || spaceTitle(sp, s);
  const top = document.createElement('div');
  top.className = 'space-top' + (sel === 'space' ? ' sel' : '');
  top.dataset.id = 'space'; top.tabIndex = 0; top.setAttribute('role', 'button'); top.setAttribute('aria-label', 'Space: ' + title + '. Press Enter to change it.');
  top.innerHTML = `<span class="bk-t">${esc(title)}</span>${counts && counts.live != null ? `<span class="bk-n">${fmtInt(counts.live)} bars live</span>` : ''}<span class="port out" data-port="space" title="Drag to connect"></span><button class="add" type="button" data-add="space" aria-label="Add a brick at the top">+</button>`;
  stage.appendChild(top);
  const frag = document.createElement('div');
  frag.innerHTML = Object.entries(sp.bricks).map(([id, b]) => brickHTML(id, b)).join('');
  [...frag.children].forEach(n => stage.appendChild(n));
  stage.querySelectorAll('.brick,.space-top').forEach(n => {
    const id = n.dataset.id, w0 = was[id], w1 = n.offsetWidth, L = id === 'space' ? sp.layout.space : sp.layout[id];
    if (w0 && w1 && w0 !== w1 && L) L.x = Math.round(L.x + (w0 - w1) / 2);
  });
  place(); sizeSpace(); note();
}
function pos(id) { const sp = SP(); return id === 'space' ? (sp.layout.space || { x: PAD, y: 24 }) : sp.layout[id] || { x: PAD, y: TOP }; }
function el(id) { return stage.querySelector(`[data-id="${id}"]`); }
function place() {
  stage.querySelectorAll('.brick,.space-top').forEach(n => { const p = pos(n.dataset.id); n.style.transform = `translate(${p.x}px,${p.y}px)`; });
  stage.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`;
  // hexagonal dot grid that pans and zooms with the bricks
  // Honeycomb: dots only on hexagon corners (edge d), four per tile, no dot in a hexagon's middle.
  const d = 24 * view.z, W = d * Math.sqrt(3), H = 3 * d, x = view.x, y = view.y;
  vp.style.backgroundSize = `${W}px ${H}px`;
  vp.style.backgroundPosition = [[0, d], [0, 2 * d], [W / 2, d / 2], [W / 2, 2.5 * d]].map(([a, b]) => `${x + a}px ${y + b}px`).join(', ');
  drawWires();
}
function anchor(id, end) {
  const n = el(id); if (!n) return null; const p = pos(id);
  return end === 'out' ? { x: p.x + n.offsetWidth / 2, y: p.y + n.offsetHeight } : { x: p.x + n.offsetWidth / 2, y: p.y };
}
const curve = (a, b) => { const dy = Math.max(24, Math.abs(b.y - a.y) / 2); return `M${a.x},${a.y} C${a.x},${a.y + dy} ${b.x},${b.y - dy} ${b.x},${b.y}`; };
function drawWires(temp) {
  const sp = SP(); let h = '';
  for (const [id, b] of Object.entries(sp.bricks)) {
    if (!b.parent) continue;
    const a = anchor(b.parent, 'out'), c = anchor(id, 'in'); if (!a || !c) continue;
    const d = curve(a, c), on = selWire === id;
    h += `<path class="hit" data-wire="${id}" d="${d}"/><path class="w${on ? ' sel' : ''}${isLoose(id) ? ' loose' : ''}" d="${d}"/>`;
    if (on) { const m = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }; h += `<g class="cut" data-cut="${id}" transform="translate(${m.x},${m.y})"><circle r="11"/><path d="M-4,-4L4,4M4,-4L-4,4"/></g>`; }
  }
  if (temp) h += `<path class="w temp" d="${curve(temp.a, temp.b)}"/>`;
  wires.innerHTML = h;
}
function bounds() {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  stage.querySelectorAll('.brick,.space-top').forEach(n => { const p = pos(n.dataset.id); x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + n.offsetWidth); y1 = Math.max(y1, p.y + n.offsetHeight + 34); });
  return isFinite(x0) ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 300, y1: 200 };
}
// The space grows with the tree, up to 70% of the screen; past that it scrolls (pans) inside.
function sizeSpace() {
  const b = bounds(), want = (b.y1 + PAD) * view.z + Math.max(0, view.y);
  vp.style.height = Math.round(Math.max(300, Math.min(innerHeight * 0.7, want))) + 'px';
  wires.setAttribute('width', Math.max(2000, b.x1 + 400)); wires.setAttribute('height', Math.max(1200, b.y1 + 400));
}
function fit(animate = true) {
  const b = bounds(), W = vp.clientWidth || 800, H = Math.min(innerHeight * 0.7, Math.max(300, b.y1 + PAD));
  const z = Math.max(0.4, Math.min(1, (W - 2 * 24) / (b.x1 - b.x0 + 1), (H - 2 * 16) / (b.y1 - b.y0 + 1)));
  view = { z, x: (W - (b.x1 - b.x0) * z) / 2 - b.x0 * z, y: 16 - b.y0 * z + 8 };
  if (animate) { stage.classList.add('anim'); setTimeout(() => stage.classList.remove('anim'), 260); }
  place(); sizeSpace();
}
function note() {
  const sp = SP(), ids = Object.keys(sp.bricks), loose = ids.filter(isLoose).length, acts = ids.filter(id => !isLoose(id) && B(id).type === 'action').length;
  const msgs = [];
  if (!ids.length) msgs.push('Empty. Click + under the title to add the first brick, or use Add above.');
  else if (!acts) msgs.push('No Buy or Sell is connected yet, so this strategy never trades.');
  if (loose) msgs.push(loose + ' brick' + (loose === 1 ? ' is' : 's are') + ' not connected and ' + (loose === 1 ? 'is' : 'are') + ' ignored (shown faded).');
  if (counts && counts.conflicts) msgs.push('On ' + fmtInt(counts.conflicts) + ' bar' + (counts.conflicts === 1 ? '' : 's') + ' the tree reached both Buy and Sell, so nothing happened.');
  root.querySelector('.flow-note').textContent = msgs.join(' ');
}

/* ---------- tidy: a top-to-bottom tree layout ---------- */
function tidy(silent) {
  const sp = SP(), w = id => { const n = el(id); return n ? n.offsetWidth : Math.max(90, label(sp.bricks[id]).length * 7.6 + 34); };
  const h = id => { const n = el(id); return n ? n.offsetHeight : 40; };
  const kids = pid => Object.keys(sp.bricks).filter(id => sp.bricks[id].parent === pid).sort((a, b) => ((sp.layout[a] || {}).x || 0) - ((sp.layout[b] || {}).x || 0));
  const width = {};
  const measure = (id, n) => { const k = n > 64 ? [] : kids(id); const own = id === 'space' ? 0 : w(id); const sum = k.reduce((t, c) => t + measure(c, n + 1), 0) + Math.max(0, k.length - 1) * GAP_X; return (width[id] = Math.max(own, sum)); };
  const lay = (id, x, y, n) => {
    const k = n > 64 ? [] : kids(id), sum = k.reduce((t, c) => t + width[c], 0) + Math.max(0, k.length - 1) * GAP_X;
    if (id !== 'space') sp.layout[id] = { x: Math.round(x + (width[id] - w(id)) / 2), y };
    let cx = x + (width[id] - sum) / 2; const ny = y + (id === 'space' ? 0 : h(id) + GAP_Y);
    k.forEach(c => { lay(c, cx, ny, n + 1); cx += width[c] + GAP_X; });
  };
  measure('space', 0); lay('space', PAD, TOP, 0);
  const top = el('space'), tw = top ? top.offsetWidth : 200;
  sp.layout.space = { x: Math.round(PAD + (width.space - tw) / 2), y: 24 };
  // loose bricks (and their own children) go in a column to the right
  let lx = PAD + Math.max(width.space, tw) + 80, ly = TOP;
  Object.keys(sp.bricks).filter(id => !sp.bricks[id].parent).forEach(id => { measure(id, 0); lay(id, lx, ly, 0); lx += width[id] + GAP_X * 2; });
  if (!silent) { stage.classList.add('anim'); setTimeout(() => stage.classList.remove('anim'), 260); }
}

/* ---------- adding, connecting, deleting ---------- */
function canConnect(parent, child) {
  if (child === parent || child === 'space') return 'A brick cannot connect to itself.';
  const p = parent === 'space' ? { type: 'space' } : B(parent), c = B(child);
  if (!p || !c) return 'Missing brick.';
  if (p.type === 'action') return 'An action ends its path, so nothing goes under it.';
  if (parent !== 'space' && isUnder(parent, child)) return 'That would make a loop.';
  if (c.type === 'branch' && p.type !== 'indicator') return 'A branch like "' + label(c) + '" tests an indicator, so it goes under one.';
  if (p.type === 'indicator' && c.type !== 'branch' && c.type !== 'other') return 'Under an indicator, add branches such as "above 50" first.';
  return '';
}
function defaults(type, parent) {
  const pb = parent && parent !== 'space' ? B(parent) : null;
  switch (type) {
    case 'indicator': { const k = (S().indicators || []).find(k => ['rsi', 'sma', 'ema', 'atr', 'highest', 'lowest', 'prevDay'].includes(k)) || 'rsi'; return { type, operand: api.defOperand(k) }; }
    case 'condition': return { type, operand: api.defOperand('price'), op: 'crossesAbove', right: api.defOperand('sma') };
    case 'branch': {
      const o = pb && pb.operand, mid = o && (o.kind === 'rsi' || (o.kind === 'column' && /rsi/i.test(o.name))) ? 50 : null;
      return mid != null ? { type, op: 'gt', right: { kind: 'value', value: mid } } : o && o.kind === 'atr' ? { type, op: 'rising', bars: 3 } : { type, op: 'gt', right: api.defOperand('sma') };
    }
    case 'other': return { type: 'other', op: 'other' };
    case 'action': return { type, do: 'buy' };
  }
}
function addBrick(type, parent, extra) {
  let id = null;
  edit(sp => {
    id = newId(); const b = Object.assign(defaults(type, parent), extra || {}); b.parent = parent || null; sp.bricks[id] = b;
    // place it under its parent, right of any siblings; loose ones in view near the top left
    if (parent) { const sib = kidsOf(parent).filter(k => k !== id && sp.layout[k]), a = anchor(parent, 'out') || { x: PAD, y: TOP };
      const right = sib.reduce((m, k) => Math.max(m, sp.layout[k].x + (el(k) ? el(k).offsetWidth : 100)), -Infinity);
      sp.layout[id] = { x: isFinite(right) ? right + GAP_X : a.x - 50, y: (parent === 'space' ? TOP : a.y + GAP_Y) };
    } else sp.layout[id] = { x: Math.round((-view.x + 40) / view.z), y: Math.round((-view.y + TOP) / view.z) };
  });
  sel = id; draw(); openEd(id); return id;
}
function removeBrick(id) {
  edit(sp => { for (const b of Object.values(sp.bricks)) if (b.parent === id) b.parent = null; delete sp.bricks[id]; delete sp.layout[id]; });
  sel = null; closeEd(); draw();
}
function cut(id) { edit(sp => { sp.bricks[id].parent = null; }); selWire = null; draw(); }
function connect(parent, child) {
  const why = canConnect(parent, child); if (why) { api.toast(why); return false; }
  edit(sp => { sp.bricks[child].parent = parent; }); draw(); return true;
}

/* ---------- the + menu ---------- */
function addMenu(pid, anchorEl) {
  closeMenu();
  const p = pid === 'space' ? null : B(pid), under = p && p.type === 'indicator';
  const items = under
    ? BRANCH_OPS.map(([k, t]) => [k === 'other' ? 'other' : 'branch', t, k])
    : [['indicator', 'Indicator'], ['condition', 'Condition'], ['action', 'Buy', 'buy'], ['action', 'Sell', 'sell'], ['action', 'Close position', 'close']].concat(pid === 'space' ? [] : [['other', 'Other']]);
  const m = document.createElement('div'); m.className = 'flow-menu'; m.setAttribute('role', 'menu');
  m.innerHTML = `<p>${under ? 'Branch on ' + esc(label(p)) : 'Add under ' + esc(pid === 'space' ? 'the space' : label(p))}</p>` + items.map(([type, t, v], i) => `<button type="button" role="menuitem" data-mk="${i}">${esc(t)}</button>`).join('');
  root.appendChild(m);
  const r = anchorEl.getBoundingClientRect(), R = root.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(R.width - m.offsetWidth - 8, r.left - R.left + r.width / 2 - m.offsetWidth / 2)) + 'px';
  m.style.top = (r.bottom - R.top + 6) + 'px';
  m.querySelector('button').focus();
  m.addEventListener('click', e => {
    const bt = e.target.closest('[data-mk]'); if (!bt) return; const [type, , v] = items[+bt.dataset.mk]; closeMenu();
    if (type === 'branch') { const d = defaults('branch', pid); d.op = v; if (v === 'rising' || v === 'falling') { delete d.right; d.bars = d.bars || 3; } else if (!d.right) d.right = { kind: 'value', value: 50 }; addBrick('branch', pid, d); }
    else if (type === 'action') addBrick('action', pid, { do: v });
    else addBrick(type, pid);
  });
  setTimeout(() => document.addEventListener('pointerdown', closeMenuOut, true));
}
function closeMenuOut(e) { if (!e.target.closest('.flow-menu')) closeMenu(); }
function closeMenu() { const m = root && root.querySelector('.flow-menu'); if (m) m.remove(); document.removeEventListener('pointerdown', closeMenuOut, true); }

/* ---------- the brick editor ---------- */
function kindSel(path, val) {
  const left = /^operand\./.test(path);       // the thing being tested can't be a plain number
  return `<select data-f="${path}" data-kind aria-label="Value">${api.kinds().filter(k => !left || k[0] !== 'value' || val === 'value').map(([v, t]) => `<option value="${esc(v)}"${v === val ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
}
const fsel = (path, opts, val, lbl) => `<select data-f="${path}" aria-label="${esc(lbl)}">${opts.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(val) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
const fnum = (path, val, lbl, step = 'any', min = '') => `<input type="number" data-f="${path}" value="${esc(val)}" step="${step}" ${min !== '' ? `min="${min}"` : ''} aria-label="${esc(lbl)}" title="${esc(lbl)}">`;
const PRICE_F = ['open', 'high', 'low', 'close'];
function operandHTML(o, path, lbl) {
  let h = `<div class="ed-row"><span class="ed-l">${esc(lbl)}</span><div class="opnd">` + kindSel(path + '.kind', o.kind);
  switch (o.kind) {
    case 'price': h += fsel(path + '.field', PRICE_F.map(f => [f, f]), o.field, 'Price field'); break;
    case 'value': h += fnum(path + '.value', o.value, 'Number'); break;
    case 'sma': case 'ema': h += fnum(path + '.period', o.period, 'Period', 1, 1) + fsel(path + '.source', PRICE_F.map(f => [f, 'of ' + f]), o.source || 'close', 'Source'); break;
    case 'rsi': case 'atr': case 'highest': case 'lowest': h += fnum(path + '.period', o.period, 'Period', 1, 1); break;
    case 'range': h += fsel(path + '.id', S().ranges.map((r, i) => [r.id, 'Range ' + (i + 1) + ' (' + r.start + ')']), o.id, 'Which range') + fsel(path + '.side', [['high', 'high'], ['low', 'low'], ['mid', 'middle']], o.side, 'Side'); break;
    case 'prevDay': h += fsel(path + '.side', [['high', 'high'], ['low', 'low'], ['open', 'open'], ['close', 'close']], o.side, 'Side'); break;
    case 'column': h += fsel(path + '.name', api.cols().map(c => [c, c]), o.name, 'Column'); break;
  }
  if (o.kind !== 'value') h += `<label class="ago">${fnum(path + '.shift', o.shift || 0, 'Bars ago', 1, 0)}<span>bars ago</span></label>`;
  return h + '</div></div>';
}
function testHTML(b, ops) {
  let h = `<div class="ed-row"><span class="ed-l">Test</span>${fsel('op', ops, b.op, 'Test')}</div>`;
  if (b.op === 'rising' || b.op === 'falling') h += `<div class="ed-row"><span class="ed-l">Over</span><label class="ago">${fnum('bars', b.bars || 1, 'Bars', 1, 1)}<span>bars</span></label></div>`;
  else if (b.op !== 'other') h += operandHTML(b.right || { kind: 'value', value: 0 }, 'right', 'Than');
  return h;
}
function edHTML(id) {
  if (id === 'space') {
    const sp = SP(), s = S(), pr = sp.primary, r = pr && pr.kind === 'range' ? s.ranges.find(x => x.id === pr.id) : null;
    const opts = [['', 'Every bar']].concat(s.ranges.map((x, i) => ['range:' + x.id, 'Opening range ' + (s.ranges.length > 1 ? (i + 1) + ' ' : '') + '(' + x.start + ', ' + x.minutes + ' min)'])).concat([['newrange', 'New opening range…']]);
    return `<div class="ed-head"><b>Space</b><button class="btn x" type="button" data-edclose aria-label="Close">×</button></div>
      <p class="hint">The tree inside is only checked while the space is live. An opening range is live from when it closes until the session ends, and its high, low and middle can be used in any brick.</p>
      <div class="ed-row"><span class="ed-l">Primary</span>${fsel('primary', opts, pr && pr.kind === 'range' ? 'range:' + pr.id : '', 'Primary condition')}</div>
      ${r ? `<div class="ed-row"><span class="ed-l">Starts</span><input type="time" data-rng="start" value="${esc(r.start)}" aria-label="Range starts at"></div><div class="ed-row"><span class="ed-l">Minutes</span>${`<input type="number" data-rng="minutes" value="${esc(r.minutes)}" min="1" step="1" aria-label="Range length in minutes">`}</div>` : ''}
      <div class="ed-row"><span class="ed-l">Title</span><input type="text" data-f="title" value="${esc(sp.title || '')}" placeholder="${esc(spaceTitle(sp, s))}" aria-label="Title"></div>`;
  }
  const b = B(id); let h = `<div class="ed-head"><b>${esc(TYPE_NAME[b.type])}</b><button class="btn x" type="button" data-edclose aria-label="Close">×</button></div>`;
  switch (b.type) {
    case 'indicator': h += operandHTML(b.operand, 'operand', 'Value') + '<p class="hint">Add branches under it with +, such as "above 50" and "below 50".</p>'; break;
    case 'branch': { const p = B(b.parent); h += (p && p.type === 'indicator' ? `<p class="hint">When ${esc(label(p))} is…</p>` : ''); h += testHTML(b, BRANCH_OPS); break; }
    case 'condition': h += operandHTML(b.operand, 'operand', 'When') + testHTML(b, COND_OPS); break;
    case 'other': h += '<p class="hint">Followed when none of the bricks beside it are true.</p>'; break;
    case 'action': h += `<div class="ed-row"><span class="ed-l">Do</span>${fsel('do', ACTIONS, b.do, 'Action')}</div><p class="hint">${b.do === 'close' ? 'Closes an open trade at this bar\'s close.' : 'Opens a trade at the next bar\'s open, using the stop, target and size set under Exits and Position size.'}</p>`; break;
  }
  h += `<div class="row-actions" style="padding:8px 0 0">${b.parent ? '<button class="btn small" type="button" data-disconnect>Disconnect</button>' : ''}<button class="btn small" type="button" data-delbrick>Delete brick</button></div>`;
  return h;
}
function openEd(id) { edFor = id; ed.innerHTML = edHTML(id); ed.hidden = false; root.classList.add('editing'); placeEd(); }
function closeEd() { if (!ed) return; edFor = null; ed.hidden = true; root.classList.remove('editing'); }
function placeEd() {
  if (!edFor || ed.hidden) return;
  if (matchMedia('(max-width: 700px)').matches) { ed.style.left = ed.style.top = ''; return; }   // bottom sheet, placed by CSS
  const n = el(edFor); if (!n) return closeEd();
  const r = n.getBoundingClientRect(), R = root.getBoundingClientRect(), w = ed.offsetWidth;
  let x = r.right - R.left + 12; if (x + w > R.width - 8) x = r.left - R.left - w - 12; if (x < 8) x = Math.max(8, Math.min(R.width - w - 8, r.left - R.left));
  ed.style.left = x + 'px'; ed.style.top = Math.max(8, r.top - R.top) + 'px';
}
const keysOf = p => p.split('.').map(k => /^\d+$/.test(k) ? +k : k);
function setPath(o, p, v) { const ks = keysOf(p); let a = o; for (let i = 0; i < ks.length - 1; i++) { if (a[ks[i]] == null) a[ks[i]] = {}; a = a[ks[i]]; } a[ks[ks.length - 1]] = v; }
let typingSnap = 0;
function onEdInput(e) {
  const t = e.target; if (!ed.contains(t) || !edFor) return;
  if (t.dataset.rng) {          // the space's opening range times
    if (e.type !== 'change' && t.type === 'time') return;
    const sp = SP(), r = S().ranges.find(x => x.id === sp.primary.id); if (!r) return;
    snap(); r[t.dataset.rng] = t.dataset.rng === 'minutes' ? Math.max(1, +t.value || 1) : t.value; draw(); api.change(true); return;
  }
  const f = t.dataset.f; if (!f) return;
  if (t.tagName !== 'SELECT' && e.type === 'change') return;   // inputs are handled as they are typed
  if (t.tagName === 'SELECT' && e.type === 'input') return;
  // one undo step per burst of typing
  const now = Date.now(); if (t.tagName === 'SELECT' || now - typingSnap > 1200) snap(); typingSnap = now;
  if (edFor === 'space') {
    const sp = SP();
    if (f === 'title') { sp.title = t.value.trim() || null; draw(); api.change(false); return; }
    if (f === 'primary') {
      if (t.value === 'newrange') { let n = 1; while (S().ranges.some(r => r.id === 'r' + n)) n++; S().ranges.push({ id: 'r' + n, start: '09:30', minutes: 15 }); sp.primary = { kind: 'range', id: 'r' + n }; }
      else sp.primary = t.value ? { kind: 'range', id: t.value.slice(6) } : null;
      sp.title = null; openEd('space'); draw(); api.change(true); return;
    }
  }
  const b = B(edFor);
  if (t.dataset.kind != null) { setPath(b, f.replace(/\.kind$/, ''), api.defOperand(t.value)); }
  else if (f === 'op') {
    b.op = t.value;
    if (t.value === 'rising' || t.value === 'falling') { delete b.right; b.bars = b.bars || 3; }
    else if (t.value === 'other') { b.type = 'other'; delete b.right; delete b.bars; }
    else { delete b.bars; if (!b.right) b.right = { kind: 'value', value: 50 }; }
  }
  else setPath(b, f, t.type === 'number' ? (t.value === '' ? 0 : +t.value) : t.value);
  if (t.tagName === 'SELECT') openEd(edFor);
  draw(); placeEd(); api.change(false);
}

/* ---------- clicks ---------- */
function onClick(e) {
  const t = e.target;
  const add = t.closest('[data-add]'); if (add) { e.stopPropagation(); return addMenu(add.dataset.add, add); }
  const bt = t.closest('button');
  if (bt && bt.dataset.new) { closeMenu(); return addBrick(bt.dataset.new, null); }
  if (bt && bt.dataset.undo != null) return restore(undo, redo);
  if (bt && bt.dataset.redo != null) return restore(redo, undo);
  if (bt && bt.dataset.tidy != null) { edit(() => {}, { tidy: true }); fit(); return; }
  if (bt && bt.dataset.fit != null) return fit();
  if (bt && bt.dataset.zoom) return zoomAt(+bt.dataset.zoom > 0 ? 1.2 : 1 / 1.2, vp.clientWidth / 2, vp.clientHeight / 2);
  if (bt && bt.dataset.edclose != null) return closeEd();
  if (bt && bt.dataset.delbrick != null) return removeBrick(edFor);
  if (bt && bt.dataset.disconnect != null) { const id = edFor; cut(id); openEd(id); return; }
  const cutG = t.closest && t.closest('[data-cut]'); if (cutG) return cut(cutG.dataset.cut);
}

/* ---------- pointer: drag bricks, draw wires, pan, pinch ---------- */
const pts = new Map(); let gest = null;
function toStage(cx, cy) { const r = vp.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z }; }
function onDown(e) {
  if (e.button > 0) return;
  if (e.target.closest('.add,.flow-menu')) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 2) {          // two fingers: pinch to zoom
    const [a, b] = [...pts.values()]; gest = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), z: view.z, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, vx: view.x, vy: view.y }; return;
  }
  const touch = e.pointerType === 'touch';
  const port = e.target.closest('[data-port]'), brick = e.target.closest('.brick,.space-top'), wire = e.target.closest('[data-wire]');
  vp.setPointerCapture(e.pointerId);
  if (port) { e.preventDefault(); gest = { type: 'wire', from: port.dataset.port, id: e.pointerId }; return; }
  if (wire) { selWire = wire.dataset.wire; sel = null; closeEd(); draw(); return; }
  if (brick) {
    const id = brick.dataset.id, start = toStage(e.clientX, e.clientY);
    gest = { type: 'press', id, sx: e.clientX, sy: e.clientY, start, alt: e.altKey, touch, t: Date.now(), pid: e.pointerId };
    if (touch) gest.timer = setTimeout(() => { if (gest && gest.type === 'press') { startDrag(gest); navigator.vibrate && navigator.vibrate(10); } }, 300);
    return;
  }
  // empty space: pan
  if (selWire || sel) { selWire = null; sel = null; closeEd(); draw(); }
  gest = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
  vp.classList.add('panning');
}
function startDrag(g) {
  if (g.timer) clearTimeout(g.timer);
  const sp = SP(), ids = g.id === 'space' ? ['space'].concat(Object.keys(sp.bricks).filter(k => !isLoose(k))) : g.alt ? [g.id] : Object.keys(sp.bricks).filter(k => isUnder(k, g.id));
  snap();
  g.type = 'drag'; g.ids = ids; g.orig = Object.fromEntries(ids.map(k => [k, Object.assign({}, pos(k))]));
  ids.forEach(k => { const n = el(k); if (n) n.classList.add('dragging'); });
  closeEd();
}
function onMove(e) {
  if (!pts.has(e.pointerId)) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const g = gest; if (!g) return;
  if (g.type === 'pinch' && pts.size >= 2) {
    const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y), r = vp.getBoundingClientRect();
    const z = Math.max(0.3, Math.min(2, g.z * d / g.d)), mx = g.mx - r.left, my = g.my - r.top;
    view = { z, x: mx - (mx - g.vx) * z / g.z + ((a.x + b.x) / 2 - g.mx), y: my - (my - g.vy) * z / g.z + ((a.y + b.y) / 2 - g.my) }; place(); return;
  }
  if (g.type === 'pan') { view.x = g.vx + e.clientX - g.sx; view.y = g.vy + e.clientY - g.sy; place(); return; }
  if (g.type === 'press') {
    const moved = Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 5;
    if (!moved) return;
    if (g.touch) { clearTimeout(g.timer); Object.assign(g, { type: 'pan', vx: view.x, vy: view.y }); vp.classList.add('panning'); return; }   // a quick swipe on a brick pans
    startDrag(g);
  }
  if (g.type === 'drag') {
    const p = toStage(e.clientX, e.clientY), dx = p.x - g.start.x, dy = p.y - g.start.y, sp = SP();
    g.ids.forEach(k => { const o = g.orig[k], v = { x: Math.round(o.x + dx), y: Math.round(o.y + dy) }; if (k === 'space') sp.layout.space = v; else sp.layout[k] = v; });
    place(); g.moved = true;
    // a loose brick dropped near an output dot will connect there
    if (!B(g.id) || B(g.id).parent == null) hiliteTarget(nearPort(g.id));
    return;
  }
  if (g.type === 'wire') {
    const a = anchor(g.from, 'out'), b = toStage(e.clientX, e.clientY); drawWires({ a, b });
    const over = document.elementFromPoint(e.clientX, e.clientY), bk = over && over.closest && over.closest('.brick');
    hiliteTarget(bk && bk.dataset.id !== g.from ? bk.dataset.id : null, bk && canConnect(g.from, bk.dataset.id) ? 'bad' : 'ok');
  }
}
function hiliteTarget(id, kind = 'ok') { stage.querySelectorAll('.target').forEach(n => n.classList.remove('target', 'bad')); if (id) { const n = el(id); if (n) n.classList.add('target', ...(kind === 'bad' ? ['bad'] : [])); } }
function nearPort(id) {
  const me = anchor(id, 'in'); if (!me) return null; let best = null, bd = 36;
  [['space']].concat(Object.keys(SP().bricks).map(k => [k])).forEach(([k]) => { if (k === id || (k !== 'space' && B(k).type === 'action') || (k !== 'space' && isUnder(k, id))) return; const a = anchor(k, 'out'); if (!a) return; const d = Math.hypot(a.x - me.x, a.y - me.y); if (d < bd && !canConnect(k, id)) { bd = d; best = k; } });
  return best;
}
function onUp(e) {
  if (!pts.has(e.pointerId)) return;
  pts.delete(e.pointerId);
  const g = gest; vp.classList.remove('panning');
  if (!g) return;
  if (g.type === 'pinch') { if (pts.size === 0) { gest = null; sizeSpace(); } return; }
  gest = null; hiliteTarget(null);
  if (g.timer) clearTimeout(g.timer);
  if (g.type === 'press') { sel = g.id; selWire = null; draw(); openEd(g.id); const n = el(g.id); if (n) n.focus({ preventScroll: true }); return; }
  if (g.type === 'drag') {
    stage.querySelectorAll('.dragging').forEach(n => n.classList.remove('dragging'));
    const b = B(g.id);
    if (b && b.parent == null) { const t = nearPort(g.id); if (t) { b.parent = t; if (autoTidy()) tidy(); } }
    draw(); api.change(false); return;
  }
  if (g.type === 'wire') {
    drawWires();
    const over = document.elementFromPoint(e.clientX, e.clientY), bk = over && over.closest && over.closest('.brick');
    if (bk && bk.dataset.id !== g.from) connect(g.from, bk.dataset.id);
    return;
  }
  if (g.type === 'pan') sizeSpace();
}
addEventListener('pointermove', onMove); addEventListener('pointerup', onUp); addEventListener('pointercancel', onUp);

function zoomAt(f, mx, my) {
  const z = Math.max(0.3, Math.min(2, view.z * f)); view = { z, x: mx - (mx - view.x) * z / view.z, y: my - (my - view.y) * z / view.z };
  place(); sizeSpace(); placeEd();
}
// Pinch on a trackpad (or Ctrl + scroll) zooms; plain scrolling still scrolls the page.
function onWheel(e) {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault(); const r = vp.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top);
}

/* ---------- keyboard ---------- */
function onKey(e) {
  const t = e.target, typing = /INPUT|SELECT|TEXTAREA/.test(t.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); return e.shiftKey ? restore(redo, undo) : restore(undo, redo); }
  if (e.key === 'Escape') { closeMenu(); if (!ed.hidden) { const id = edFor; closeEd(); const n = id && el(id); if (n) n.focus(); } return; }
  if (typing) return;
  if (t.matches && t.matches('.brick,.space-top')) {
    const id = t.dataset.id;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sel = id; draw(); openEd(id); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && id !== 'space') { e.preventDefault(); return removeBrick(id); }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (d) { e.preventDefault(); const step = e.shiftKey ? 40 : 10; snap(); const p = Object.assign({}, pos(id)); p.x += d[0] * step; p.y += d[1] * step; if (id === 'space') SP().layout.space = p; else SP().layout[id] = p; place(); el(id).focus(); api.change(false); return; }
    if (e.key === '+' || e.key === '=') { const a = t.querySelector('[data-add]'); if (a) { e.preventDefault(); addMenu(id, a); } }
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selWire) { e.preventDefault(); cut(selWire); }
}

/* ---------- after each run: how often each brick was reached ---------- */
function setCounts(flow) {
  if (!api || !SP()) return;
  counts = flow ? { hits: flow.hits || {}, trades: flow.trades || {}, conflicts: flow.conflicts || 0, live: (flow.live || {})[SP().id] || 0 } : null;
  const keep = document.activeElement && document.activeElement.closest && document.activeElement.closest('.brick,.space-top');
  const kid = keep && keep.dataset.id;
  draw();
  if (kid && el(kid)) el(kid).focus({ preventScroll: true });
  placeEd();
}

window.Flow = { mount, render, redraw, shown, reset, setCounts, label, paths, opText, spaceTitle };
})();

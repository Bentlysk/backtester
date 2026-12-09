// The flowchart builder. One canvas holds one or more Conditions bricks (stored as `spaces`): each names
// when its tree is checked (every bar, or an opening range) and has its own tree under it. Bricks connect
// top to bottom: indicators split into branches ("above 50", "rising"), and paths end in Buy, Sell or
// Close. An action can take wires from several branches of its tree and fires when any of them is reached.
//
// Storage keeps each tree in its own space (bricks flat, each pointing at its parent, "space" for the top
// row; an action may list several parents). Here all trees are edited as one graph, `W`, where the top of
// space s1 is the brick "@s1". Every change is written back to the spaces by commit().
// app.js mounts this with Flow.mount(el, api) and calls Flow.render() whenever the strategy is replaced.
(() => {
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const fmtInt = n => Number(n || 0).toLocaleString('en-US');
const GAP_X = 28, GAP_Y = 64, PAD = 40, TOP = 112, ROOT_GAP = 80;   // TOP: room for the Conditions brick above the first row
// The space is a fixed world, scaled to the page width. Each strand gets its own comfortable length when it is
// made (from how far apart its bricks are then) and keeps it for life; one pulled from its lower end
// stretches past that, reddens, and snaps STRETCH further on.
// The desktop world is 1500x800 drawn at the page's width, so bricks and strands show at about 80% of
// their CSS size while the space on the page stays as big as before. A phone gets a narrower, taller space.
let WORLD_W = 1500, WORLD_H = 800;
const EDGE = 16, LMAX = 150, STRETCH = 100, LMIN = 90, TUG = 0.05, TUG_MAX = 48, ROPE = 0.3, SLACK = 1.3, RECOIL_MS = 280;
const BRANCH_OPS = [['gt', 'above'], ['lt', 'below'], ['gte', 'at or above'], ['lte', 'at or below'], ['crossesAbove', 'crosses above'], ['crossesBelow', 'crosses below'], ['rising', 'rising'], ['falling', 'falling'], ['other', 'other']];
const COND_OPS = BRANCH_OPS.filter(o => o[0] !== 'other');
const ACTIONS = [['buy', 'Buy'], ['sell', 'Sell'], ['close', 'Close position']];
// Indicators always branch below. The engine turns older "condition" bricks (an indicator with its own test)
// into an indicator and a branch; one only stays when an "other" sits beside it.
const TYPE_NAME = { indicator: 'Indicator', branch: 'Branch', condition: 'Indicator test', action: 'Action', other: 'Other' };

let api = null, root = null, vp = null, stage = null, wires = null, ed = null;
let view = { x: 0, y: 0, z: 1 }, sel = null, selWire = null, edFor = null, undo = [], redo = [], counts = null;
const S = () => api.get();

/* ---------- the working graph ---------- */
// The bricks a brick hangs from: one parent, or several for an action.
const ups = b => { const p = b && b.parent; return Array.isArray(p) ? p : p != null ? [p] : []; };
const setUps = (b, ps) => { b.parent = ps.length > 1 ? ps : ps[0] || null; };
const isRoot = id => typeof id === 'string' && id[0] === '@';
const rootOf = sp => '@' + sp.id;
const spaceOf = rid => S().spaces.find(sp => rootOf(sp) === rid);
let W = { bricks: {}, layout: {}, home: {} }, loadedFor = null, loadedSpaces = null, renamed = false;

// Build W from the spaces. Brick ids are made unique across spaces on the way in.
function load() {
  const s = S(); W = { bricks: {}, layout: {}, home: {} }; renamed = false;
  for (const sp of s.spaces) {
    const R = rootOf(sp), ren = {};
    for (const id of Object.keys(sp.bricks || {})) {
      let nid = id;
      if (id in W.bricks) { let n = 1; while (('b' + n) in W.bricks || sp.bricks['b' + n]) n++; nid = 'b' + n; renamed = true; }
      ren[id] = nid; W.bricks[nid] = null;
    }
    for (const [id, b0] of Object.entries(sp.bricks || {})) {
      const b = clone(b0); setUps(b, ups(b0).map(p => p === 'space' ? R : ren[p] || p));
      W.bricks[ren[id]] = b; W.home[ren[id]] = sp.id;
      if (sp.layout && sp.layout[id]) {
        const L = W.layout[ren[id]] = Object.assign({}, sp.layout[id]);
        if (L.len) L.len = Object.fromEntries(Object.entries(L.len).map(([p, v]) => [p === 'space' ? R : ren[p] || p, v]));
      }
    }
    if (sp.layout && sp.layout.space) W.layout[R] = Object.assign({}, sp.layout.space);
  }
  loadedFor = s; loadedSpaces = s.spaces;
}
const stale = () => loadedFor !== S() || loadedSpaces !== S().spaces;
// The Conditions bricks a brick hangs off (through any of its parents).
function rootsOf(id, bricks = W.bricks) {
  const out = new Set(), seen = new Set(), stack = isRoot(id) ? [id] : ups(bricks[id]).slice();
  while (stack.length) { const p = stack.pop(); if (isRoot(p)) { out.add(p); continue; } if (seen.has(p) || !bricks[p] || seen.size > 600) continue; seen.add(p); stack.push(...ups(bricks[p])); }
  return out;
}
// Write W back into the spaces: each brick goes to the space whose tree it hangs off; loose ones stay where they were.
function commit() {
  const s = S(), first = s.spaces[0];
  const per = Object.fromEntries(s.spaces.map(sp => [sp.id, { bricks: {}, layout: {} }]));
  for (const [id, b] of Object.entries(W.bricks)) {
    const rs = [...rootsOf(id)], sid = rs.length ? rs[0].slice(1) : (per[W.home[id]] ? W.home[id] : first.id);
    W.home[id] = sid;
    const out = clone(b); setUps(out, ups(b).map(p => isRoot(p) ? 'space' : p));
    per[sid].bricks[id] = out;
    if (W.layout[id]) { const L = per[sid].layout[id] = Object.assign({}, W.layout[id]); if (L.len) L.len = Object.fromEntries(Object.entries(L.len).map(([p, v]) => [isRoot(p) ? 'space' : p, v])); }
  }
  for (const sp of s.spaces) { sp.bricks = per[sp.id].bricks; sp.layout = per[sp.id].layout; if (W.layout[rootOf(sp)]) sp.layout.space = Object.assign({}, W.layout[rootOf(sp)]); }
  loadedFor = s; loadedSpaces = s.spaces;
}
function changed(full) { commit(); api.change(!!full); }

const B = id => W.bricks[id];
const roots = () => S().spaces.map(rootOf);
const kidsOf = pid => Object.keys(W.bricks).filter(id => ups(W.bricks[id]).includes(pid));
const isLoose = id => rootsOf(id).size === 0;
// Is `anc` the brick itself or above it on any path?
function isUnder(id, anc) {
  const seen = new Set(), stack = [id];
  while (stack.length) { const p = stack.pop(); if (p === anc) return true; if (seen.has(p) || !B(p) || seen.size > 600) continue; seen.add(p); stack.push(...ups(B(p))); }
  return false;
}
const newId = () => { let n = 1; while (W.bricks['b' + n]) n++; return 'b' + n; };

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
  return name + ' ' + (b.right ? opText(b.right) : '?');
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
// Every path from a Conditions brick to an action, in words (used by the strategy details pop-up).
// An action with several wires in gets one path per wire.
function paths(sp) {
  const out = [], bricks = sp.bricks || {};
  const kids = pid => Object.keys(bricks).filter(id => ups(bricks[id]).includes(pid));
  const labelUnder = b => { const p = bricks[b.parent]; return (p && p.type === 'indicator' ? opText(p.operand) + ' ' : '') + testText(b); };
  const walk = (id, trail, n) => {
    if (n > 64) return; const b = bricks[id];
    if (b.type === 'action') { out.push({ act: b.do, steps: trail }); return; }
    const next = b.type === 'indicator' ? trail : trail.concat(b.type === 'branch' || b.type === 'other' ? labelUnder(b) : label(b));
    kids(id).forEach(k => walk(k, next, n + 1));
  };
  kids('space').forEach(k => walk(k, [], 0));
  return out;
}

/* ---------- history ---------- */
const state = () => JSON.stringify({ spaces: S().spaces, ranges: S().ranges });
function snap() { undo.push(state()); if (undo.length > 60) undo.shift(); redo = []; }
function restore(from, to) {
  if (!from.length) return; to.push(state());
  const x = JSON.parse(from.pop()); S().spaces = x.spaces; S().ranges = x.ranges; sel = null; selWire = null; closeEd(); render(); api.change(true);
}
// Every edit goes through here: snapshot, change, redraw, save, re-run.
function edit(fn, opts = {}) { snap(); fn(W); if (opts.tidy || autoTidy()) tidy(); commit(); draw(); api.change(!!opts.full); if (root.offsetParent) wake(); }
const autoTidy = () => matchMedia('(max-width: 700px)').matches;

/* ---------- rendering ---------- */
function mount(el, a) {
  api = a; root = el;
  root.innerHTML = `<div class="flow-head">
      <div class="flow-tray" role="toolbar" aria-label="Add a brick">
        <span class="flow-lbl">Add</span>
        <button class="btn small" type="button" data-newroot title="Another Conditions brick, with its own tree, checked on every bar alongside the others">Conditions</button>
        <button class="btn small" type="button" data-new="indicator" title="A value such as RSI or a moving average, that branches below">Indicator</button>
        <button class="btn small" type="button" data-new="action" title="Buy, Sell or Close position">Action</button>
      </div>
      <div class="flow-tools" role="toolbar" aria-label="Flowchart view">
        <button class="btn small" type="button" data-undo title="Undo (Ctrl+Z)">Undo</button>
        <button class="btn small" type="button" data-redo title="Redo (Ctrl+Shift+Z)">Redo</button>
        <button class="btn small" type="button" data-tidy title="Lay the trees out neatly">Tidy</button>
        <button class="btn small clear" type="button" data-clear title="Remove every brick and extra Conditions brick (Undo brings them back)">Clear</button>
      </div>
    </div>
    <div class="space" tabindex="-1"><div class="stage"><svg class="wires" aria-hidden="true"></svg></div></div>
    <p class="flow-note" aria-live="polite"></p>
    <div class="flow-ed" hidden role="dialog" aria-label="Edit brick"></div>`;
  vp = root.querySelector('.space'); stage = root.querySelector('.stage'); wires = root.querySelector('.wires'); ed = root.querySelector('.flow-ed');
  root.addEventListener('click', onClick);
  root.addEventListener('input', onEdInput); root.addEventListener('change', onEdInput);
  vp.addEventListener('pointerdown', onDown);
  root.addEventListener('keydown', onKey);
  addEventListener('resize', () => { if (root.offsetParent) { fit(); placeEd(); } });
  document.addEventListener('pointerdown', e => { if (ed.hidden || ed.contains(e.target) || (e.target.closest && e.target.closest('.brick,.space-top,.flow-menu,.add'))) return; closeEd(); }, true);
}

// Rebuild everything for a strategy that was just opened or replaced. Bricks are measured for the
// layout, so while the backtester is hidden this waits until shown() is called.
let pendingRender = false;
function render() {
  if (!api || !S()) return;
  load(); if (renamed) commit();
  if (!root.offsetParent) { pendingRender = true; return; }
  pendingRender = false;
  draw();
  fit();
  if (Object.keys(W.bricks).some(id => !W.layout[id]) || roots().some(r => !W.layout[r])) { tidy(true); commit(); place(); }
  inWorld(true); wake();
}
function redraw() { if (!api || !S()) return; if (stale()) return render(); if (!root.offsetParent) { pendingRender = true; return; } draw(); placeEd(); }
function shown() { if (pendingRender) requestAnimationFrame(render); }
// Lay the space out now, if it is on the page, so its height can be measured (see pinSum in app.js).
function sizeNow() { if (!root || !root.offsetParent) return; if (pendingRender) render(); else fit(); }
function reset() { undo = []; redo = []; sel = null; selWire = null; closeEd(); closeMenu(); }

function brickHTML(id, b) {
  const loose = isLoose(id), c = counts ? (b.type === 'action' ? counts.trades[id] || 0 : counts.hits[id] || 0) : null;
  const tag = b.type === 'action' ? 'act-' + b.do : b.type === 'condition' ? 'indicator condition' : b.type;
  return `<div class="brick ${tag}${loose ? ' loose' : ''}${sel === id ? ' sel' : ''}" data-id="${id}" tabindex="0" role="button" aria-label="${esc(TYPE_NAME[b.type] + ': ' + label(b) + (loose ? ', not connected' : ''))}">
    ${ups(b).length ? '<span class="port in" aria-hidden="true"></span>' : ''}
    <span class="bk-t">${esc(label(b))}</span>
    ${c != null && !loose ? `<span class="bk-n" title="${b.type === 'action' ? 'Trades opened from this brick' : 'Bars that reached this brick'}">${fmtInt(c)} ${b.type === 'action' ? (c === 1 ? 'trade' : 'trades') : 'bars'}</span>` : ''}
    ${b.type !== 'action' ? `<span class="port out" data-port="${id}" title="Drag to connect"></span><button class="add" type="button" data-add="${id}" aria-label="Add a brick under ${esc(label(b))}">+</button>` : ''}
  </div>`;
}
function rootHTML(sp) {
  const s = S(), R = rootOf(sp), title = sp.title || spaceTitle(sp, s), live = counts && counts.live[sp.id];
  return `<div class="space-top${sel === R ? ' sel' : ''}" data-id="${esc(R)}" tabindex="0" role="button" aria-label="${esc('Conditions: ' + title + '. Press Enter to change them.')}">
    <span class="bk-t">${esc(title)}</span>${counts ? `<span class="bk-n">${fmtInt(live || 0)} bars live</span>` : ''}<span class="port out" data-port="${esc(R)}" title="Drag to connect"></span><button class="add" type="button" data-add="${esc(R)}" aria-label="Add a brick under ${esc(title)}">+</button></div>`;
}
function draw() {
  if (stale()) load();
  // remember each brick's width, so one whose text changes grows or shrinks around its centre instead of jumping
  const was = {}; stage.querySelectorAll('.brick,.space-top').forEach(n => { was[n.dataset.id] = n.offsetWidth; n.remove(); });
  const frag = document.createElement('div');
  frag.innerHTML = S().spaces.map(rootHTML).join('') + Object.entries(W.bricks).map(([id, b]) => brickHTML(id, b)).join('');
  [...frag.children].forEach(n => stage.appendChild(n));
  stage.querySelectorAll('.brick,.space-top').forEach(n => {
    const id = n.dataset.id, w0 = was[id], w1 = n.offsetWidth, L = W.layout[id];
    if (w0 && w1 && w0 !== w1 && L) L.x = Math.round(L.x + (w0 - w1) / 2);
  });
  setLens(); place(); sizeSpace(); note();
}
// A strand's length for life: set the first time it is drawn, a little longer than the gap it spans then,
// so a new strand is always slack and never starts out red. Lengths of strands that no longer exist go.
const slen = (c, p) => { const L = W.layout[c]; return (L && L.len && L.len[p]) || LMAX; };
function setLens() {
  for (const [id, b] of Object.entries(W.bricks)) {
    const L = W.layout[id]; if (!L) continue; const ps = ups(b);
    if (L.len) { for (const p of Object.keys(L.len)) if (!ps.includes(p)) delete L.len[p]; if (!Object.keys(L.len).length) delete L.len; }
    for (const p of ps) {
      if (L.len && L.len[p]) continue; const a = anchor(p, 'out'), c = anchor(id, 'in'); if (!a || !c) continue;
      (L.len = L.len || {})[p] = Math.round(Math.max(LMIN, Math.hypot(c.x - a.x, c.y - a.y) * 1.15 + 20));
    }
  }
}
function pos(id) { return W.layout[id] || (isRoot(id) ? { x: PAD, y: 24 } : { x: PAD, y: TOP }); }
function el(id) { return stage.querySelector(`[data-id="${CSS.escape(id)}"]`); }
function place() {
  stage.querySelectorAll('.brick,.space-top').forEach(n => { const p = pos(n.dataset.id), a = tilt[n.dataset.id] || 0; n.style.transform = `translate(${p.x}px,${p.y}px)` + (Math.abs(a) > .05 ? ` rotate(${a.toFixed(2)}deg)` : ''); });
  stage.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`;
  // Honeycomb dot grid that pans and zooms with the bricks: dots only on hexagon corners (edge d).
  const d = 30 * view.z, Wd = d * Math.sqrt(3), x = view.x, y = view.y;
  vp.style.backgroundSize = `${Wd}px ${3 * d}px`;
  vp.style.backgroundPosition = [[0, d], [0, 2 * d], [Wd / 2, d / 2], [Wd / 2, 2.5 * d]].map(([a, b]) => `${x + a}px ${y + b}px`).join(', ');
  drawWires();
}
// A brick pivots on its top middle, where its strand comes in, so the out dot swings with its tilt.
function anchor(id, end) {
  const n = el(id); if (!n) return null; const p = pos(id), top = { x: p.x + n.offsetWidth / 2, y: p.y };
  return end === 'out' ? swing(top, n.offsetHeight, tilt[id]) : top;
}
const swing = (top, h, deg) => { const r = (deg || 0) * Math.PI / 180; return { x: top.x - Math.sin(r) * h, y: top.y + Math.cos(r) * h }; };
// A strand: slack ones sag a little, taut ones straighten out.
const strand = (a, b, len, t, max) => { const sag = Math.min(40, Math.max(0, max - len) * .3), dy = Math.max(24, Math.abs(b.y - a.y) / 2) * (1 - t * .8); return `M${a.x},${a.y} C${a.x},${a.y + dy + sag} ${b.x},${b.y - dy + sag} ${b.x},${b.y}`; };
const curve = (a, b) => { const dy = Math.max(24, Math.abs(b.y - a.y) / 2); return `M${a.x},${a.y} C${a.x},${a.y + dy} ${b.x},${b.y - dy} ${b.x},${b.y}`; };
// A wire is named "child|parent", so an action with several wires in has one name per wire.
function drawWires(temp) {
  let h = '';
  for (const [id, b] of Object.entries(W.bricks)) for (const p of ups(b)) {
    const a = anchor(p, 'out'), c = anchor(id, 'in'); if (!a || !c) continue;
    const key = id + '|' + p, len = Math.hypot(c.x - a.x, c.y - a.y), max = slen(id, p), t = Math.max(0, Math.min(1, (len - max) / STRETCH));
    const d = strand(a, c, len, t, max), on = selWire === key;
    const tense = t > 0 ? ` style="stroke:color-mix(in srgb,var(--down) ${Math.round(t * 100)}%,var(--ink));stroke-width:${(2 - t * .9).toFixed(2)}"` : '';
    h += `<path class="hit" data-wire="${esc(key)}" d="${d}"/><path class="w${on ? ' sel' : ''}${!isRoot(p) && isLoose(p) ? ' loose' : ''}" d="${d}"${on ? '' : tense}/>`;
    if (on) { const m = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }; h += `<g class="cut" data-cut="${esc(key)}" transform="translate(${m.x},${m.y})"><circle r="11"/><path d="M-4,-4L4,4M4,-4L-4,4"/></g>`; }
  }
  // snapped strands: each broken end shrinks back into its brick and fades
  const now = performance.now(); recoils = recoils.filter(r => now - r.t0 < RECOIL_MS);
  for (const r of recoils) {
    const a = anchor(r.p, 'out'), c = anchor(r.c, 'in'); if (!a || !c) continue;
    const e = (now - r.t0) / RECOIL_MS, k = .45 * (1 - e) * (1 - e), dx = c.x - a.x, dy = c.y - a.y;
    const st = `stroke:var(--down);stroke-width:1.6;opacity:${(1 - e).toFixed(2)};fill:none;stroke-linecap:round`;
    h += `<path style="${st}" d="M${a.x},${a.y} L${a.x + dx * k},${a.y + dy * k}"/><path style="${st}" d="M${c.x},${c.y} L${c.x - dx * k},${c.y - dy * k}"/>`;
  }
  if (temp) h += `<path class="w temp" d="${curve(temp.a, temp.b)}"/>`;
  wires.innerHTML = h;
}
function bounds() {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  stage.querySelectorAll('.brick,.space-top').forEach(n => { const p = pos(n.dataset.id); x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + n.offsetWidth); y1 = Math.max(y1, p.y + n.offsetHeight + 34); });
  return isFinite(x0) ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 300, y1: 200 };
}
// The space is a fixed size: the world is WORLD_W x WORLD_H, scaled to fit the page width.
function sizeSpace() {
  vp.style.height = Math.round(WORLD_H * view.z) + 'px';
  wires.setAttribute('width', WORLD_W); wires.setAttribute('height', WORLD_H);
}
function fit() {
  const narrow = matchMedia('(max-width: 700px)').matches; WORLD_W = narrow ? 520 : 1500; WORLD_H = narrow ? 780 : 800;
  view = { x: 0, y: 0, z: (vp.clientWidth || WORLD_W) / WORLD_W };
  place(); sizeSpace();
}
function note() {
  const ids = Object.keys(W.bricks), loose = ids.filter(isLoose).length, acts = ids.filter(id => !isLoose(id) && B(id).type === 'action').length;
  const msgs = [];
  if (!ids.length) msgs.push('Empty. Click + under Conditions to add the first brick, or use Add above.');
  else if (!acts) msgs.push('No Buy or Sell is connected yet, so this strategy never trades.');
  if (loose) msgs.push(loose + ' brick' + (loose === 1 ? ' is' : 's are') + ' not connected and ' + (loose === 1 ? 'is' : 'are') + ' ignored (shown faded).');
  if (counts && counts.conflicts) msgs.push('On ' + fmtInt(counts.conflicts) + ' bar' + (counts.conflicts === 1 ? '' : 's') + ' the flowchart reached both Buy and Sell, so nothing happened.');
  root.querySelector('.flow-note').textContent = msgs.join(' ');
}

/* ---------- tidy: top-to-bottom trees, side by side ---------- */
function tidy(silent) {
  const w = id => { const n = el(id); return n ? n.offsetWidth : Math.max(90, (isRoot(id) ? 'Every bar' : label(W.bricks[id])).length * 7.6 + 34); };
  const h = id => { const n = el(id); return n ? n.offsetHeight : 40; };
  // An action with several wires in is laid out under its first connected parent, then centred under all of them.
  const home = id => { const ps = ups(W.bricks[id]); return ps.find(p => isRoot(p) || (W.bricks[p] && !isLoose(p))) || ps[0] || null; };
  const kids = pid => Object.keys(W.bricks).filter(id => home(id) === pid).sort((a, b) => ((W.layout[a] || {}).x || 0) - ((W.layout[b] || {}).x || 0));
  const width = {};
  const measure = (id, n) => { const ks = n > 64 ? [] : kids(id); const sum = ks.reduce((t, c) => t + measure(c, n + 1), 0) + Math.max(0, ks.length - 1) * GAP_X; return (width[id] = Math.max(w(id), sum)); };
  const lay = (id, x, y, n) => {
    const ks = n > 64 ? [] : kids(id), sum = ks.reduce((t, c) => t + width[c], 0) + Math.max(0, ks.length - 1) * GAP_X;
    W.layout[id] = { x: Math.round(x + (width[id] - w(id)) / 2), y: isRoot(id) ? 24 : y };
    let cx = x + (width[id] - sum) / 2; const ny = isRoot(id) ? TOP : y + h(id) + GAP_Y;
    ks.forEach(c => { lay(c, cx, ny, n + 1); cx += width[c] + GAP_X; });
  };
  let x = PAD;
  for (const R of roots()) { measure(R, 0); lay(R, x, TOP, 0); x += width[R] + ROOT_GAP; }
  // loose bricks (and their own children) go in a column to the right
  Object.keys(W.bricks).filter(id => home(id) == null).forEach(id => { measure(id, 0); lay(id, x, TOP, 0); x += width[id] + GAP_X * 2; });
  // centre each joined action under its parents, below the lowest one
  Object.keys(W.bricks).filter(id => ups(W.bricks[id]).length > 1).forEach(id => {
    const ps = ups(W.bricks[id]).filter(p => W.layout[p]); if (ps.length < 2) return;
    const cx = ps.reduce((t, p) => t + W.layout[p].x + w(p) / 2, 0) / ps.length, y = Math.max(...ps.map(p => W.layout[p].y + h(p))) + GAP_Y;
    W.layout[id] = { x: Math.round(cx - w(id) / 2), y };
  });
  // centre the whole layout across the space, so a single Conditions brick sits top centre
  const laid = Object.keys(W.layout).filter(id => isRoot(id) || W.bricks[id]);
  if (laid.length) {
    const x0 = Math.min(...laid.map(id => W.layout[id].x)), x1 = Math.max(...laid.map(id => W.layout[id].x + w(id)));
    const dx = Math.round(Math.max(PAD - x0, (WORLD_W - (x1 - x0)) / 2 - x0));
    laid.forEach(id => { W.layout[id].x += dx; });
  }
  inWorld(true);
}
// Keep every brick inside the world. With squeeze, a layout too wide or tall is first scaled down to fit.
function inWorld(squeeze) {
  const ids = Object.keys(W.layout).filter(id => el(id));
  if (squeeze && ids.length) {
    let x1 = 0, y1 = 0; ids.forEach(id => { const n = el(id), L = W.layout[id]; x1 = Math.max(x1, L.x + n.offsetWidth); y1 = Math.max(y1, L.y + n.offsetHeight); });
    const kx = Math.min(1, (WORLD_W - PAD) / x1), ky = Math.min(1, (WORLD_H - EDGE * 2) / y1);
    if (kx < 1 || ky < 1) ids.forEach(id => { const L = W.layout[id]; L.x = Math.round(L.x * kx); L.y = Math.round(L.y * ky); });
  }
  ids.forEach(id => clampXY(id, W.layout[id]));
}
function clampXY(id, L) {
  const n = el(id); if (!n || !L) return;
  L.x = Math.max(EDGE, Math.min(WORLD_W - n.offsetWidth - EDGE, L.x)); L.y = Math.max(EDGE, Math.min(WORLD_H - n.offsetHeight - EDGE, L.y));
}

/* ---------- adding, connecting, deleting ---------- */
function canConnect(parent, child) {
  if (child === parent || isRoot(child)) return 'A brick cannot connect to that.';
  const p = isRoot(parent) ? { type: 'space' } : B(parent), c = B(child);
  if (!p || !c) return 'Missing brick.';
  if (p.type === 'action') return 'An action ends its path, so nothing goes under it.';
  if (ups(c).includes(parent)) return 'Those two are already connected.';
  if (!isRoot(parent) && isUnder(parent, child)) return 'That would make a loop.';
  if (c.type === 'branch' && p.type !== 'indicator') return 'A branch like "' + label(c) + '" tests an indicator, so it goes under one.';
  if (p.type === 'indicator' && c.type !== 'branch' && c.type !== 'other') return 'Under an indicator, add branches such as "above 50" first.';
  // each tree belongs to one Conditions brick, so a brick can't hang off two of them
  const tryB = clone(W.bricks), cb = tryB[child]; setUps(cb, c.type === 'action' && ups(c).length ? ups(c).concat(parent) : [parent]);
  if (Object.keys(tryB).some(id => rootsOf(id, tryB).size > 1)) return 'Each Conditions brick has its own tree, so one Buy or Sell can\'t join two of them.';
  return '';
}
function defaults(type, parent) {
  const pb = parent && !isRoot(parent) ? B(parent) : null;
  switch (type) {
    case 'indicator': { const k = (S().indicators || []).find(x => ['rsi', 'sma', 'ema', 'atr', 'highest', 'lowest', 'prevDay'].includes(x)) || 'rsi'; return { type, operand: api.defOperand(k) }; }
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
  edit(g => {
    id = newId(); const b = Object.assign(defaults(type, parent), extra || {}); b.parent = parent || null; g.bricks[id] = b;
    if (!parent) g.home[id] = S().spaces[0].id;
    // place it under its parent, right of any siblings; loose ones in view near the top left
    if (parent) { const sib = kidsOf(parent).filter(k => k !== id && g.layout[k]), a = anchor(parent, 'out') || { x: PAD, y: TOP };
      const right = sib.reduce((m, k) => Math.max(m, g.layout[k].x + (el(k) ? el(k).offsetWidth : 100)), -Infinity);
      g.layout[id] = { x: isFinite(right) ? right + GAP_X : a.x - 50, y: (isRoot(parent) ? TOP : a.y + GAP_Y) };
    } else g.layout[id] = { x: PAD, y: TOP };
  });
  inWorld(); sel = id; draw(); wake(); openEd(id); return id;
}
function removeBrick(id) {
  edit(g => { for (const b of Object.values(g.bricks)) if (ups(b).includes(id)) setUps(b, ups(b).filter(p => p !== id)); delete g.bricks[id]; delete g.layout[id]; delete g.home[id]; });
  sel = null; closeEd(); draw();
}
// Cut one wire ("child|parent"), or every wire into a brick (just its id).
function cut(key) {
  const i = key.indexOf('|'), id = i < 0 ? key : key.slice(0, i), p = i < 0 ? null : key.slice(i + 1);
  edit(g => { const b = g.bricks[id]; setUps(b, p == null ? [] : ups(b).filter(x => x !== p)); });
  selWire = null; draw();
}
// Wiring into a Buy, Sell or Close that already has a wire adds a second one: it then fires when either is
// reached. Any other brick has one parent, so the new wire replaces the old.
function connect(parent, child) {
  const why = canConnect(parent, child); if (why) { api.toast(why); return false; }
  const c = B(child), joining = c.type === 'action' && ups(c).length > 0;
  edit(g => { const b = g.bricks[child]; setUps(b, joining ? ups(b).concat(parent) : [parent]); });
  if (joining) api.toast(label(c) + ' now fires when any of its ' + ups(B(child)).length + ' wires is reached.');
  draw(); return true;
}
// A new Conditions brick (a new space) to the right of everything, with "Every bar" as its primary.
function addRoot() {
  snap();
  const s = S(); let n = 1; while (s.spaces.some(sp => sp.id === 's' + n)) n++;
  const sp = { id: 's' + n, title: null, primary: null, bricks: {}, layout: {} }; s.spaces.push(sp);
  const b = bounds(); W.layout[rootOf(sp)] = { x: Math.round(Math.min(b.x1 + ROOT_GAP, WORLD_W - 260)), y: 24 };
  commit(); sel = rootOf(sp); draw(); inWorld(); place(); wake(); openEd(sel); api.change(true);
}
// Removing a Conditions brick leaves its tree in place, loose, so nothing is lost by accident (Undo brings it back).
function removeRoot(R) {
  const s = S(); if (s.spaces.length < 2) { api.toast('A strategy needs at least one Conditions brick.'); return; }
  snap();
  const k = s.spaces.findIndex(sp => rootOf(sp) === R), keep = s.spaces[k === 0 ? 1 : 0].id;
  for (const [id, b] of Object.entries(W.bricks)) { if (ups(b).includes(R)) setUps(b, ups(b).filter(p => p !== R)); if (W.home[id] === s.spaces[k].id) W.home[id] = keep; }
  delete W.layout[R]; s.spaces.splice(k, 1);
  commit(); sel = null; closeEd(); draw(); api.change(true);
  api.toast('Removed those conditions. Their bricks are still here, not connected.');
}

// Empty the canvas: every brick goes, and only the first Conditions brick stays. Undo brings it all back.
function clearAll() {
  const s = S(); if (!Object.keys(W.bricks).length && s.spaces.length < 2) return;
  snap();
  s.spaces.splice(1); W.bricks = {}; W.home = {}; const R = rootOf(s.spaces[0]), n = el(R);
  W.layout = { [R]: { x: Math.round((WORLD_W - (n ? n.offsetWidth : 120)) / 2), y: 24 } };   // Conditions go back to top centre
  vel = {}; tilt = {}; recoils = []; sel = null; selWire = null; closeEd();
  commit(); draw(); api.change(true); api.toast('Cleared the canvas. Undo brings it back.');
}

/* ---------- the + menu ---------- */
function addMenu(pid, anchorEl) {
  closeMenu();
  const p = isRoot(pid) ? null : B(pid), under = p && p.type === 'indicator';
  const items = under
    ? BRANCH_OPS.map(([k, t]) => [k === 'other' ? 'other' : 'branch', t, k])
    : [['indicator', 'Indicator'], ['action', 'Buy', 'buy'], ['action', 'Sell', 'sell'], ['action', 'Close position', 'close']].concat(isRoot(pid) ? [] : [['other', 'Other']]);
  const m = document.createElement('div'); m.className = 'flow-menu'; m.setAttribute('role', 'menu');
  m.innerHTML = `<p>${under ? 'Branch on ' + esc(label(p)) : 'Add under ' + esc(isRoot(pid) ? 'these conditions' : label(p))}</p>` + items.map(([type, t], i) => `<button type="button" role="menuitem" data-mk="${i}">${esc(t)}</button>`).join('');
  root.appendChild(m);
  const r = anchorEl.getBoundingClientRect(), R = root.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(R.width - m.offsetWidth - 8, r.left - R.left + r.width / 2 - m.offsetWidth / 2)) + 'px';
  m.style.top = (r.bottom - R.top + 6) + 'px';
  m.querySelector('button').focus();
  m.addEventListener('click', e => {
    const bt = e.target.closest('[data-mk]'); if (!bt) return; const [type, , v] = items[+bt.dataset.mk]; closeMenu();
    if (type === 'branch') { const d = defaults('branch', pid); d.op = v; if (v === 'rising' || v === 'falling') { delete d.right; d.bars = d.bars || 3; } else { delete d.bars; if (!d.right) d.right = { kind: 'value', value: 50 }; } addBrick('branch', pid, d); }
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
  if (isRoot(id)) {
    const sp = spaceOf(id), s = S(), pr = sp.primary, r = pr && pr.kind === 'range' ? s.ranges.find(x => x.id === pr.id) : null;
    const opts = [['', 'Every bar']].concat(s.ranges.map((x, i) => ['range:' + x.id, 'Opening range ' + (s.ranges.length > 1 ? (i + 1) + ' ' : '') + '(' + x.start + ', ' + x.minutes + ' min)'])).concat([['newrange', 'New opening range…']]);
    return `<div class="ed-head"><b>Conditions</b><button class="btn x" type="button" data-edclose aria-label="Close">×</button></div>
      <p class="hint">The tree under it is only checked while these conditions are live. An opening range is live from when it closes until the session ends, and its high, low and middle can be used in any brick.</p>
      <div class="ed-row"><span class="ed-l">Primary</span>${fsel('primary', opts, pr && pr.kind === 'range' ? 'range:' + pr.id : '', 'Primary condition')}</div>
      ${r ? `<div class="ed-row"><span class="ed-l">Starts</span><input type="time" data-rng="start" value="${esc(r.start)}" aria-label="Range starts at"></div><div class="ed-row"><span class="ed-l">Minutes</span><input type="number" data-rng="minutes" value="${esc(r.minutes)}" min="1" step="1" aria-label="Range length in minutes"></div>` : ''}
      <div class="ed-row"><span class="ed-l">Title</span><input type="text" data-f="title" value="${esc(sp.title || '')}" placeholder="${esc(spaceTitle(sp, s))}" aria-label="Title"></div>
      ${s.spaces.length > 1 ? '<div class="row-actions" style="padding:8px 0 0"><button class="btn small" type="button" data-delroot>Remove these conditions</button></div>' : ''}`;
  }
  const b = B(id); let h = `<div class="ed-head"><b>${esc(TYPE_NAME[b.type])}</b><button class="btn x" type="button" data-edclose aria-label="Close">×</button></div>`;
  switch (b.type) {
    case 'indicator': h += operandHTML(b.operand, 'operand', 'Value') + '<p class="hint">Add branches under it with +, such as "above 50" and "below 50".</p>'; break;
    case 'condition': h += operandHTML(b.operand, 'operand', 'When') + testHTML(b, COND_OPS); break;
    case 'branch': { const p = B(b.parent); h += (p && p.type === 'indicator' ? `<p class="hint">When ${esc(label(p))} is…</p>` : ''); h += testHTML(b, BRANCH_OPS); break; }
    case 'other': h += '<p class="hint">Followed when none of the bricks beside it are true.</p>'; break;
    case 'action': {
      const n = ups(b).length;
      h += `<div class="ed-row"><span class="ed-l">Do</span>${fsel('do', ACTIONS, b.do, 'Action')}</div><p class="hint">${b.do === 'close' ? 'Closes an open trade at this bar\'s close.' : 'Opens a trade at the next bar\'s open, using the stop, target and size set under Exits and Position size.'}</p>`;
      h += `<p class="hint">${n > 1 ? 'Fires when any of its ' + n + ' wires is reached. Click a wire to cut just that one.' : 'Drag wires from more branches into it to fire when any of them is reached.'}</p>`;
      break;
    }
  }
  h += `<div class="row-actions" style="padding:8px 0 0">${ups(b).length ? `<button class="btn small" type="button" data-disconnect>Disconnect${ups(b).length > 1 ? ' all' : ''}</button>` : ''}<button class="btn small" type="button" data-delbrick>Delete brick</button></div>`;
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
  if (t.dataset.rng) {          // the opening range times of these conditions
    if (e.type !== 'change' && t.type === 'time') return;
    const sp = spaceOf(edFor), r = sp && S().ranges.find(x => x.id === sp.primary.id); if (!r) return;
    snap(); r[t.dataset.rng] = t.dataset.rng === 'minutes' ? Math.max(1, +t.value || 1) : t.value; draw(); changed(true); return;
  }
  const f = t.dataset.f; if (!f) return;
  if (t.tagName !== 'SELECT' && e.type === 'change') return;   // inputs are handled as they are typed
  if (t.tagName === 'SELECT' && e.type === 'input') return;
  // one undo step per burst of typing
  const now = Date.now(); if (t.tagName === 'SELECT' || now - typingSnap > 1200) snap(); typingSnap = now;
  if (isRoot(edFor)) {
    const sp = spaceOf(edFor);
    if (f === 'title') { sp.title = t.value.trim() || null; draw(); changed(false); return; }
    if (f === 'primary') {
      if (t.value === 'newrange') { let n = 1; while (S().ranges.some(r => r.id === 'r' + n)) n++; S().ranges.push({ id: 'r' + n, start: '09:30', minutes: 15 }); sp.primary = { kind: 'range', id: 'r' + n }; }
      else sp.primary = t.value ? { kind: 'range', id: t.value.slice(6) } : null;
      sp.title = null; openEd(edFor); draw(); changed(true); return;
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
  draw(); placeEd(); changed(false);
}

/* ---------- clicks ---------- */
function onClick(e) {
  const t = e.target;
  const add = t.closest('[data-add]'); if (add) { e.stopPropagation(); return addMenu(add.dataset.add, add); }
  const bt = t.closest('button');
  if (bt && bt.dataset.newroot != null) { closeMenu(); return addRoot(); }
  if (bt && bt.dataset.new) { closeMenu(); return addBrick(bt.dataset.new, null); }
  if (bt && bt.dataset.undo != null) return restore(undo, redo);
  if (bt && bt.dataset.redo != null) return restore(redo, undo);
  if (bt && bt.dataset.tidy != null) { edit(() => {}, { tidy: true }); return; }
  // Clear asks once: the first press arms it ("Clear all?"), a second press within 3 seconds clears.
  if (bt && bt.dataset.clear != null) {
    if (!bt.classList.contains('armed')) { bt.classList.add('armed'); bt.textContent = 'Clear all?'; clearTimeout(bt._t);
      bt._t = setTimeout(() => { bt.classList.remove('armed'); bt.textContent = 'Clear'; }, 3000); return; }
    clearTimeout(bt._t); bt.classList.remove('armed'); bt.textContent = 'Clear'; return clearAll();
  }
  if (bt && bt.dataset.edclose != null) return closeEd();
  if (bt && bt.dataset.delbrick != null) return removeBrick(edFor);
  if (bt && bt.dataset.delroot != null) return removeRoot(edFor);
  if (bt && bt.dataset.disconnect != null) { const id = edFor; cut(id); openEd(id); return; }
  const cutG = t.closest && t.closest('[data-cut]'); if (cutG) return cut(cutG.dataset.cut);
}

/* ---------- physics ----------
   Grab a brick and everything under it follows on its strands like a rope dragged through sand. Bricks stay
   where they end up; only their tilt settles back upright. The strand above the brick you hold has a longest length: past it the strand stretches and reddens,
   and STRETCH further on it snaps, which disconnects that link (Undo puts it back). Bricks push apart instead of
   overlapping and stay inside the space. Velocities live here; positions are W.layout (top-left corners). */
let tilt = {}, vel = {}, recoils = [], start = {}, held = null, simOn = false, snapped = false;
const ids = () => roots().concat(Object.keys(W.bricks)).filter(id => W.layout[id] && el(id));
const size = id => { const n = el(id); return n ? { w: n.offsetWidth, h: n.offsetHeight } : { w: 90, h: 40 }; };
// where every brick sat when the drag began, so a brick being tugged can only be dragged a little way
function memoStart() { start = {}; for (const id of Object.keys(W.bricks)) if (W.layout[id]) start[id] = { x: W.layout[id].x, y: W.layout[id].y }; }
function wake() { if (!simOn) { simOn = true; requestAnimationFrame(tick); } }
function tick() {
  if (!root.offsetParent) { simOn = false; return; }
  // physics runs only while a brick is held: the moment it is let go everything stops where it is and
  // stands upright, and nothing moves again until the next drag
  if (held) { stepSim(); place(); requestAnimationFrame(tick); return; }
  if (Object.keys(tilt).length) { tilt = {}; vel = {}; place(); }
  if (recoils.length) { drawWires(); requestAnimationFrame(tick); return; }
  simOn = false; if (snapped || settleDirty) { settleDirty = false; const full = snapped; snapped = false; changed(full); draw(); }
}
let settleDirty = false;
function stepSim() {
  const all = ids(), sz = {}; all.forEach(id => { sz[id] = size(id); vel[id] = vel[id] || { x: 0, y: 0 }; });
  const L = id => W.layout[id], isHeld = id => held && held.id === id;
  // bricks sit in sand: no momentum, so a brick moves only while something pushes or pulls it this frame
  let motion = 0; const prev = {}; all.forEach(id => { prev[id] = { x: L(id).x, y: L(id).y }; });
  if (held && L(held.id)) { L(held.id).x = held.x; L(held.id).y = held.y; }
  const out = id => swing({ x: L(id).x + sz[id].w / 2, y: L(id).y }, sz[id].h, tilt[id]), inn = id => ({ x: L(id).x + sz[id].w / 2, y: L(id).y });
  const links = []; for (const id of Object.keys(W.bricks)) for (const p of ups(B(id))) if (sz[id] && sz[p]) links.push([p, id]);
  // rope: a strand longer than its length pulls its lower brick along, unless that brick is the one held
  // a strand past its length drags its brick part of the way each frame, so it trails as if through sand, and past
  // its length * SLACK it goes taut and drags the brick outright; a slack strand exerts no pull at all
  for (const [p, c] of links) {
    if (isHeld(c)) continue;
    const a = out(p), b = inn(c), dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
    const max = slen(c, p); if (d <= max) continue;
    const k = (d - max) / d * ROPE; L(c).x -= dx * k; L(c).y -= dy * k;
    const hard = d - max * SLACK; if (hard > 0) { L(c).x -= dx / d * hard; L(c).y -= dy / d * hard; }
  }
  // bricks push apart (the held one stays put)
  for (let it = 0; it < 2; it++) for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const A = all[i], C = all[j], pa = L(A), pc = L(C);
    const ox = (sz[A].w + sz[C].w) / 2 + 10 - Math.abs(pa.x + sz[A].w / 2 - pc.x - sz[C].w / 2), oy = (sz[A].h + sz[C].h) / 2 + 10 - Math.abs(pa.y + sz[A].h / 2 - pc.y - sz[C].h / 2);
    if (ox <= 0 || oy <= 0) continue;
    // only a brick that is moving this frame can push; two bricks left overlapping stay as they are
    const still = id => !isHeld(id) && L(id).x === prev[id].x && L(id).y === prev[id].y;
    if (still(A) && still(C)) continue;
    const wa = isHeld(A) ? 0 : isHeld(C) ? 1 : .5, wc = 1 - wa;
    if (ox < oy) { const sx = Math.sign(pa.x + sz[A].w / 2 - pc.x - sz[C].w / 2) || 1; pa.x += sx * ox * wa; pc.x -= sx * ox * wc; }
    else { const sy = Math.sign(pa.y + sz[A].h / 2 - pc.y - sz[C].h / 2) || 1; pa.y += sy * oy * wa; pc.y -= sy * oy * wc; }
    motion += Math.min(ox, oy);
  }
  // borders: bricks stop at the edge of the space
  for (const id of all) {
    const p = L(id), x1 = WORLD_W - sz[id].w - EDGE, y1 = WORLD_H - sz[id].h - EDGE;
    if (p.x < EDGE) p.x = EDGE; if (p.x > x1) p.x = x1;
    if (p.y < EDGE) p.y = EDGE; if (p.y > y1) p.y = y1;
    p.x = Math.round(p.x * 10) / 10; p.y = Math.round(p.y * 10) / 10;
    if (isHeld(id)) { held.x = p.x; held.y = p.y; }
  }
  // tilt: a moving brick swings on its strand point with its bottom trailing behind (moving right tips it
  // clockwise), and rights itself as it settles
  for (const id of all) {
    const v = vel[id] = { x: L(id).x - prev[id].x, y: L(id).y - prev[id].y }; motion += Math.abs(v.x) + Math.abs(v.y);
    if (isRoot(id)) continue;
    // the tilt eases toward the drag and back to upright without ever swinging past it
    const want = Math.max(-22, Math.min(22, v.x * 1.6)), a = tilt[id] || 0;
    const na = a + (want - a) * .15; tilt[id] = Math.abs(na) < .05 && Math.abs(want) < .05 ? 0 : na; motion += Math.abs(na) * .05;
  }
  // a strand pulled from its lower end snaps STRETCH past its length
  if (held && !isRoot(held.id) && B(held.id)) for (const p of ups(B(held.id)).slice()) {
    if (!sz[p]) continue; const a = out(p), b = inn(held.id), dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
    // while it stretches, the strand tugs the brick above toward the one being pulled off, a little way at most
    const max = slen(held.id, p);
    if (d > max && !isRoot(p) && start[p]) {
      const k = (d - max) / d * TUG, P = L(p), s0 = start[p], bx = P.x, by = P.y;
      P.x += dx * k; P.y += dy * k;
      const ox = P.x - s0.x, oy = P.y - s0.y, o = Math.hypot(ox, oy);
      if (o > TUG_MAX) { P.x = s0.x + ox / o * TUG_MAX; P.y = s0.y + oy / o * TUG_MAX; }
      motion += Math.abs(P.x - bx) + Math.abs(P.y - by);
    }
    if (d >= max + STRETCH) {
      // the two broken ends whip back into their bricks
      recoils.push({ p, c: held.id, t0: performance.now() });
      setUps(B(held.id), ups(B(held.id)).filter(x => x !== p)); snapped = true;
      api.toast(label(B(held.id)) + ' snapped off ' + (isRoot(p) ? 'its conditions' : label(B(p))) + ' and is disconnected. Undo puts it back.');
      commit(); draw(); el(held.id) && el(held.id).classList.add('dragging');
    }
  }
  return motion > 0.15;
}

/* ---------- pointer: drag bricks, draw wires ---------- */
const pts = new Map(); let gest = null;
function toStage(cx, cy) { const r = vp.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z }; }
function onDown(e) {
  if (e.button > 0) return;
  if (e.target.closest('.add,.flow-menu')) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const port = e.target.closest('[data-port]'), brick = e.target.closest('.brick,.space-top'), wire = e.target.closest('[data-wire]');
  if (port || brick) vp.setPointerCapture(e.pointerId);
  if (port) { e.preventDefault(); gest = { type: 'wire', from: port.dataset.port, id: e.pointerId }; return; }
  if (wire) { selWire = wire.dataset.wire; sel = null; closeEd(); draw(); return; }
  if (brick) {
    const id = brick.dataset.id, start = toStage(e.clientX, e.clientY);
    gest = { type: 'press', id, sx: e.clientX, sy: e.clientY, start, t: Date.now(), pid: e.pointerId };
    return;
  }
  if (selWire || sel) { selWire = null; sel = null; closeEd(); draw(); }
  gest = null;
}
function startDrag(g) {
  snap(); memoStart();
  const p = pos(g.id); g.type = 'drag'; g.off = { x: g.start.x - p.x, y: g.start.y - p.y };
  held = { id: g.id, x: p.x, y: p.y };
  const n = el(g.id); if (n) n.classList.add('dragging');
  closeEd(); wake();
}
function onMove(e) {
  if (!pts.has(e.pointerId)) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const g = gest; if (!g) return;
  if (g.type === 'press') {
    if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) <= 5) return;
    startDrag(g);
  }
  if (g.type === 'drag') {
    const p = toStage(e.clientX, e.clientY); held.x = p.x - g.off.x; held.y = p.y - g.off.y;
    // a loose brick dropped near an output dot will connect there
    if (B(g.id) && !ups(B(g.id)).length) hiliteTarget(nearPort(g.id));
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
  roots().concat(Object.keys(W.bricks)).forEach(k => { if (k === id || (!isRoot(k) && B(k).type === 'action') || (!isRoot(k) && isUnder(k, id))) return; const a = anchor(k, 'out'); if (!a) return; const d = Math.hypot(a.x - me.x, a.y - me.y); if (d < bd && !canConnect(k, id)) { bd = d; best = k; } });
  return best;
}
function onUp(e) {
  if (!pts.has(e.pointerId)) return;
  pts.delete(e.pointerId);
  const g = gest; if (!g) return;
  gest = null; hiliteTarget(null);
  if (g.type === 'press') { sel = g.id; selWire = null; draw(); openEd(g.id); const n = el(g.id); if (n) n.focus({ preventScroll: true }); return; }
  if (g.type === 'drag') {
    held = null; stage.querySelectorAll('.dragging').forEach(n => n.classList.remove('dragging'));
    const b = B(g.id);
    if (b && !ups(b).length) { const t = nearPort(g.id); if (t) { b.parent = t; snapped = true; draw(); } }
    settleDirty = true; wake(); return;
  }
  if (g.type === 'wire') {
    drawWires();
    const over = document.elementFromPoint(e.clientX, e.clientY), bk = over && over.closest && over.closest('.brick');
    if (bk && bk.dataset.id !== g.from) connect(g.from, bk.dataset.id);
  }
}
addEventListener('pointermove', onMove); addEventListener('pointerup', onUp); addEventListener('pointercancel', onUp);

/* ---------- keyboard ---------- */
function onKey(e) {
  const t = e.target, typing = /INPUT|SELECT|TEXTAREA/.test(t.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); return e.shiftKey ? restore(redo, undo) : restore(undo, redo); }
  if (e.key === 'Escape') { closeMenu(); if (!ed.hidden) { const id = edFor; closeEd(); const n = id && el(id); if (n) n.focus(); } return; }
  if (typing) return;
  if (t.matches && t.matches('.brick,.space-top')) {
    const id = t.dataset.id;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sel = id; draw(); openEd(id); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); return isRoot(id) ? removeRoot(id) : removeBrick(id); }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (d) { e.preventDefault(); const step = e.shiftKey ? 40 : 10; snap(); const p = Object.assign({}, pos(id)); p.x += d[0] * step; p.y += d[1] * step; clampXY(id, p); W.layout[id] = p; place(); wake(); el(id).focus(); changed(false); return; }
    if (e.key === '+' || e.key === '=') { const a = t.querySelector('[data-add]'); if (a) { e.preventDefault(); addMenu(id, a); } }
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selWire) { e.preventDefault(); cut(selWire); }
}

/* ---------- after each run: how often each brick was reached ---------- */
function setCounts(flow) {
  if (!api || !S()) return;
  if (flow) {
    const hits = {}, trades = {};
    for (const sp of S().spaces) { Object.assign(hits, (flow.hits || {})[sp.id] || {}); Object.assign(trades, (flow.trades || {})[sp.id] || {}); }
    counts = { hits, trades, conflicts: flow.conflicts || 0, live: flow.live || {} };
  } else counts = null;
  const keep = document.activeElement && document.activeElement.closest && document.activeElement.closest('.brick,.space-top');
  const kid = keep && keep.dataset.id;
  draw();
  if (kid && el(kid)) el(kid).focus({ preventScroll: true });
  placeEd();
}

window.Flow = { mount, render, redraw, shown, sizeNow, reset, setCounts, label, paths, opText, spaceTitle };
})();

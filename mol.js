/* A tiny caffeine molecule that sits next to the "Caffeine" logo in the backtester and can be dragged anywhere on screen.
   Usage: put <span data-caffeine-mol></span> where it should live, then load this script.
   Drag (or toss) it anywhere; it stays where you leave it, even after a reload.
   Double-click, or press Enter / Escape while it is focused, to send it home. Arrow keys nudge it. */
(() => {
  const home = document.querySelector('[data-caffeine-mol]');
  if (!home) return;
  const SIZE = 28, KEY = 'caffeine.mol.pos';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Caffeine (1,3,7-trimethylxanthine) heavy atoms on a flat 2D layout; the rings are regular polygons.
  const r30 = Math.PI / 6, P = (a, r = 1, cx = 0, cy = 0) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const pc = [0.866 + 0.688, 0], pr = 0.851, d = a => a * Math.PI / 180;
  const at = [
    ['N', ...P(d(150))], ['C', ...P(d(210))], ['N', ...P(d(270))], ['C', ...P(d(330))], ['C', ...P(d(30))], ['C', ...P(d(90))], // 0 N1,1 C2,2 N3,3 C4,4 C5,5 C6
    ['N', ...P(d(72), pr, ...pc)], ['C', ...P(d(0), pr, ...pc)], ['N', ...P(d(288), pr, ...pc)],                         // 6 N7,7 C8,8 N9
    ['O', ...P(d(210), 2)], ['O', ...P(d(90), 2)],                                                                       // 9 O on C2, 10 O on C6
    ['C', ...P(d(150), 2)], ['C', ...P(d(270), 2)], ['C', ...P(d(72), pr + 1, ...pc)]                                    // 11-13 methyls on N1, N3, N7
  ];
  const bonds = [[0,1],[1,2],[2,3],[3,4,2],[4,5],[5,0],[4,6],[6,7],[7,8,2],[8,3],[1,9,2],[5,10,2],[0,11],[2,12],[6,13]];
  // centre it
  const mx = at.reduce((s, a) => s + a[1], 0) / at.length, my = at.reduce((s, a) => s + a[2], 0) / at.length;
  const pts = at.map(([e, x, y]) => ({ e, x: x - mx, y: -(y - my), z: 0 }));
  const RAD = { C: .34, N: .33, O: .32 };
  const PAL = { light: { C: '#34373c', O: '#e2464b', N: '#3b5bd6', bond: '#8b8b86' }, dark: { C: '#8a8f98', O: '#f0555a', N: '#5a78f0', bond: '#7d7d79' } };
  const isDark = () => { const t = document.documentElement.dataset.theme; return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; };

  const st = document.createElement('style');
  st.textContent = `[data-caffeine-mol]{display:inline-block;width:${SIZE}px;height:${SIZE}px;vertical-align:middle;margin-left:6px;pointer-events:auto}
.cmol{width:${SIZE}px;height:${SIZE}px;display:block;cursor:grab;touch-action:none;border-radius:50%;-webkit-tap-highlight-color:transparent;transition:transform .15s}
.cmol:hover{transform:scale(1.12)}
.cmol.free{position:fixed;z-index:15;margin:0}
.cmol.drag{cursor:grabbing;transform:scale(1.25)}
.cmol:focus-visible{outline:2px solid currentColor;outline-offset:2px}
@media(prefers-reduced-motion:reduce){.cmol{transition:none}}`;
  document.head.appendChild(st);

  const cv = document.createElement('canvas');
  cv.className = 'cmol'; cv.tabIndex = 0; cv.setAttribute('role', 'img');
  cv.setAttribute('aria-label', 'Caffeine molecule. Drag it anywhere. Double-click or press Enter to send it back.');
  cv.title = 'Drag me anywhere · double-click to send me back';
  home.appendChild(cv);
  const g = cv.getContext('2d');

  let rot = 0, spin = reduce ? 0 : 0.4, free = null, vx = 0, vy = 0, drag = null;
  const clamp = (x, y) => [Math.max(0, Math.min(innerWidth - SIZE, x)), Math.max(0, Math.min(innerHeight - SIZE, y))];
  function place(x, y) {
    [x, y] = clamp(x, y); free = { x, y };
    cv.classList.add('free'); // position:fixed; it stays in the DOM where it is so a drag keeps its pointer capture
    cv.style.left = x + 'px'; cv.style.top = y + 'px';
  }
  function save() { try { free ? localStorage.setItem(KEY, JSON.stringify({ x: free.x / innerWidth, y: free.y / innerHeight })) : localStorage.removeItem(KEY); } catch (e) {} }
  function goHome() { free = null; vx = vy = 0; cv.classList.remove('free'); cv.style.left = cv.style.top = ''; save(); spin = reduce ? 0 : 6; }
  try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && isFinite(s.x) && isFinite(s.y)) place(s.x * innerWidth, s.y * innerHeight); } catch (e) {}

  cv.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const r = cv.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, t: performance.now(), x: e.clientX, y: e.clientY, moved: false };
    cv.setPointerCapture(e.pointerId); vx = vy = 0; e.preventDefault();
  });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 3) return;
    if (!drag.moved) { drag.moved = true; cv.classList.add('drag'); }
    const now = performance.now(), dt = Math.max(1, now - drag.t);
    vx = .6 * vx + .4 * (e.clientX - drag.x) / dt * 16; vy = .6 * vy + .4 * (e.clientY - drag.y) / dt * 16;
    drag.t = now; drag.x = e.clientX; drag.y = e.clientY;
    place(e.clientX - drag.dx, e.clientY - drag.dy);
    spin = Math.min(14, 0.4 + Math.hypot(vx, vy) * .5);
  });
  const end = () => {
    if (!drag) return;
    const moved = drag.moved, paused = performance.now() - drag.t > 80; drag = null; cv.classList.remove('drag');
    if (!moved) { spin = reduce ? 0 : 8; vx = vy = 0; return; } // a tap just gives it a spin
    if (reduce || paused || Math.hypot(vx, vy) < 1) { vx = vy = 0; save(); }               // otherwise it's tossed and glides
  };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  cv.addEventListener('dblclick', goHome);
  cv.addEventListener('keydown', e => {
    const k = e.key, step = e.shiftKey ? 40 : 10, r = cv.getBoundingClientRect();
    const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[k];
    if (mv) { e.preventDefault(); place(r.left + mv[0], r.top + mv[1]); save(); cv.focus(); }
    else if ((k === 'Enter' || k === 'Escape' || k === ' ') && free) { e.preventDefault(); goHome(); cv.focus(); }
  });
  addEventListener('resize', () => { if (free) { const [x, y] = clamp(free.x, free.y); place(x, y); } });

  let prev = performance.now();
  function frame(now) {
    const dt = Math.min(50, now - prev) / 1000; prev = now;
    // toss: glide with friction, bounce off the screen edges
    if (!drag && free && (vx || vy)) {
      let x = free.x + vx, y = free.y + vy;
      if (x < 0 || x > innerWidth - SIZE) vx = -vx * .6;
      if (y < 0 || y > innerHeight - SIZE) vy = -vy * .6;
      place(x, y); vx *= .92; vy *= .92;
      if (Math.hypot(vx, vy) < .2) { vx = vy = 0; save(); }
    }
    spin += ((reduce ? 0 : 0.4) - spin) * Math.min(1, dt * 1.5);
    rot += spin * dt;
    draw();
    requestAnimationFrame(frame);
  }
  function draw() {
    const dpr = Math.min(3, devicePixelRatio || 1), W = SIZE * dpr;
    if (cv.width !== W) { cv.width = cv.height = W; }
    // Turn in its own plane (so it always reads as a molecule) with a gentle 3D wobble.
    const c = PAL[isDark() ? 'dark' : 'light'], cz = Math.cos(rot), sz = Math.sin(rot), wob = .55 * Math.sin(rot * .7), cy = Math.cos(wob), sy = Math.sin(wob), tilt = .3 * Math.cos(rot * .5), ct = Math.cos(tilt), stl = Math.sin(tilt);
    const sc = W / 4.6;
    const q = pts.map(p => { const x0 = p.x * cz - p.y * sz, y0 = p.x * sz + p.y * cz, x = x0 * cy, z = -x0 * sy, y = y0 * ct - z * stl, z2 = y0 * stl + z * ct, k = 4 / (4 + z2 * .5); return { e: p.e, x: W / 2 + x * sc * k, y: W / 2 - y * sc * k, z: z2, k }; });
    g.clearRect(0, 0, W, W);
    g.lineCap = 'round'; g.strokeStyle = c.bond;
    for (const [a, b, o] of bonds) {
      const A = q[a], B = q[b];
      if (o === 2) { const nx = -(B.y - A.y), ny = B.x - A.x, l = Math.hypot(nx, ny) || 1, off = W * .028; g.lineWidth = W * .028;
        for (const s of [-1, 1]) { g.beginPath(); g.moveTo(A.x + nx / l * off * s, A.y + ny / l * off * s); g.lineTo(B.x + nx / l * off * s, B.y + ny / l * off * s); g.stroke(); } }
      else { g.lineWidth = W * .04; g.beginPath(); g.moveTo(A.x, A.y); g.lineTo(B.x, B.y); g.stroke(); }
    }
    q.map((p, i) => i).sort((i, j) => q[i].z - q[j].z).forEach(i => {
      const p = q[i]; g.beginPath(); g.arc(p.x, p.y, RAD[p.e] * sc * .62 * p.k, 0, Math.PI * 2); g.fillStyle = c[p.e]; g.fill();
    });
  }
  requestAnimationFrame(frame);
})();

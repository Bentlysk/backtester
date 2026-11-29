// Pop-ups grow out of the button that opened them and shrink back into it when they close,
// with a slow-in, slow-out curve. Works for every <dialog> on the page without touching the
// code that opens them: showModal() and close() are wrapped once here. The landing page carries
// a copy of this file inline, so keep the two in step.
(() => {
  const D = window.HTMLDialogElement && HTMLDialogElement.prototype; if (!D || !D.animate) return;
  const show = D.showModal, close = D.close, reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const EASE = 'cubic-bezier(.45,0,.25,1)', IN = 480, OUT = 340;
  let last = null, lastPt = null, lastT = 0;
  const centre = el => { const r = el.getBoundingClientRect(); return r.width || r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; };
  // Remember what was last pressed, so a pop-up that opens a moment later (even after an await) knows where it came from.
  const note = el => { if (!el || el === document.body) return; last = el; lastPt = centre(el); lastT = performance.now(); };
  addEventListener('pointerdown', e => note(e.target.closest && e.target.closest('button,a,summary,label,[role=button],[tabindex],.row')), true);
  addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') note(document.activeElement); }, true);
  function origin(d) {
    const el = d._from;
    if (el && el.isConnected && !d.contains(el)) { const p = centre(el); if (p) return p; }
    return d._fromPt || null;
  }
  function backdrop(d, from, to, ms, fill) { try { return d.animate([{ opacity: from }, { opacity: to }], { duration: ms, easing: EASE, fill, pseudoElement: '::backdrop' }); } catch (e) { return null; } }
  function grow(d) {
    if (d._anim) d._anim.cancel();
    const p = origin(d), r = d.getBoundingClientRect();
    d.style.transformOrigin = p ? (p.x - r.left) + 'px ' + (p.y - r.top) + 'px' : '50% 50%';
    d._anim = d.animate([{ transform: 'scale(.04)', opacity: 0 }, { opacity: 1, offset: .3 }, { transform: 'scale(1)', opacity: 1 }], { duration: IN, easing: EASE });
    backdrop(d, 0, 1, IN * .8);
  }
  D.showModal = function () {
    if (this._closing) { this._closing = false; if (!reduce.matches) grow(this); return; }   // reopened while shrinking away
    const recent = performance.now() - lastT < 4000;
    this._from = recent && last && !this.contains(last) ? last : null; this._fromPt = recent ? lastPt : null;
    show.apply(this, arguments);
    if (!reduce.matches) grow(this);
  };
  D.close = function () {
    const args = arguments;
    if (!this.open || this._closing) return;
    if (reduce.matches || !this.isConnected || this._instant) { this._instant = false; return close.apply(this, args); }   // _instant: close with no animation, e.g. under a full-screen cover
    this._closing = true;
    if (this._anim) this._anim.cancel();
    const p = origin(this), r = this.getBoundingClientRect();
    this.style.transformOrigin = p ? (p.x - r.left) + 'px ' + (p.y - r.top) + 'px' : '50% 50%';
    const a = this._anim = this.animate([{ transform: 'scale(1)', opacity: 1 }, { opacity: 1, offset: .7 }, { transform: 'scale(.04)', opacity: 0 }], { duration: OUT, easing: EASE, fill: 'forwards' });
    const b = backdrop(this, 1, 0, OUT, 'forwards');
    a.onfinish = () => { if (!this._closing) return; this._closing = false; close.apply(this, args); a.cancel(); if (b) b.cancel(); };
    a.oncancel = () => { if (b) b.cancel(); };
  };
  // Escape closes through close() too, so it shrinks instead of vanishing.
  addEventListener('cancel', e => { const d = e.target; if (d instanceof HTMLDialogElement && !reduce.matches) { e.preventDefault(); d.close(); } }, true);
})();

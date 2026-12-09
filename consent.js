// Google Analytics 4, loaded only after the visitor says yes.
// Used by the landing page (tradecaffeine.com) and every backtester page.
//
// ▶ Paste the GA4 Measurement ID here (Google Analytics → Admin → Data streams → your stream).
//   While it is empty, nothing loads and no cookie banner appears.
const CAFFEINE_GA_ID = 'G-TQ1GN0ZRTF';

(function () {
  'use strict';
  const ID = CAFFEINE_GA_ID.trim();
  const KEY = 'caffeine.analytics';          // 'yes' or 'no', shared by both pages (same site)
  let banner = null, loaded = false;

  const get = () => { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
  const put = v => { try { localStorage.setItem(KEY, v); } catch (e) {} };

  window.dataLayer = window.dataLayer || [];
  function gtag() { dataLayer.push(arguments); }

  function load() {
    if (loaded || !ID) return; loaded = true;
    // Consent Mode: analytics cookies allowed, everything to do with ads stays off.
    gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
    gtag('js', new Date());
    gtag('config', ID);
    const s = document.createElement('script');
    s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(ID);
    document.head.appendChild(s);
  }
  function forget() {
    if (loaded) gtag('consent', 'update', { analytics_storage: 'denied' });
    // remove the _ga cookies Google set, on this host and on the whole domain
    const host = location.hostname, base = host.split('.').slice(-2).join('.');
    document.cookie.split(';').map(c => c.split('=')[0].trim()).filter(n => /^_ga/.test(n)).forEach(n => {
      for (const d of ['', '; domain=' + host, '; domain=.' + base])
        document.cookie = n + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + d;
    });
  }
  function choose(v) {
    put(v); hide();
    if (v === 'yes') load(); else forget();
  }

  const CSS = `
.ck{position:fixed;z-index:30;left:clamp(12px,3vw,24px);bottom:clamp(12px,3vw,24px);width:min(calc(100vw - 24px),360px);
  padding:16px 18px;border:1px solid light-dark(#e4e4e0,#2a2a2e);border-radius:14px;background:light-dark(#fbfbfa,#161618);color:light-dark(#161616,#ededeb);
  font:14px/1.5 Geist,ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased;box-shadow:0 10px 30px rgba(0,0,0,.12);
  transition:opacity .25s,transform .25s cubic-bezier(.2,.8,.2,1)}
.ck[data-out]{opacity:0;transform:translateY(12px)}
.ck p{margin:0;color:light-dark(#5c5c58,#a3a39f)}
.ck a{color:inherit;border-bottom:1px solid currentColor;text-decoration:none}
.ck .ck-b{display:flex;gap:8px;margin-top:12px}
.ck button{flex:1;font:inherit;font-weight:500;min-height:40px;border-radius:999px;cursor:pointer;padding:0 16px;transition:filter .15s,border-color .15s}
.ck .ck-yes{background:light-dark(#3050f8,#7b93ff);color:light-dark(#fff,#0b1033);border:1px solid light-dark(#3050f8,#7b93ff)}
.ck .ck-yes:hover{filter:brightness(1.08)}
.ck .ck-no{background:none;color:light-dark(#161616,#ededeb);border:1px solid light-dark(#e4e4e0,#2a2a2e)}
.ck .ck-no:hover{border-color:light-dark(#8b8b86,#7d7d79)}
.ck button:focus-visible{outline:2px solid light-dark(#3050f8,#7b93ff);outline-offset:2px}
@media(prefers-reduced-motion:reduce){.ck{transition:none}}`;

  function show() {
    if (!ID || banner) return;
    if (!document.getElementById('ck-css')) { const st = document.createElement('style'); st.id = 'ck-css'; st.textContent = CSS; document.head.appendChild(st); }
    const privacy = /\/backtester\//.test(location.pathname) ? 'privacy.html' : '/backtester/privacy.html';
    banner = document.createElement('section');
    banner.className = 'ck'; banner.setAttribute('aria-label', 'Cookie choice'); banner.dataset.out = '';
    banner.innerHTML = `<p>Can we use Google Analytics cookies to see how Caffeine is used? It's only for counting visits, never ads. <a href="${privacy}#cookies">Privacy</a></p>
      <div class="ck-b"><button type="button" class="ck-no">No thanks</button><button type="button" class="ck-yes">Allow</button></div>`;
    banner.querySelector('.ck-yes').addEventListener('click', () => choose('yes'));
    banner.querySelector('.ck-no').addEventListener('click', () => choose('no'));
    document.body.appendChild(banner);
    requestAnimationFrame(() => requestAnimationFrame(() => banner && delete banner.dataset.out));
  }
  function hide() {
    const b = banner; banner = null; if (!b) return;
    b.dataset.out = ''; setTimeout(() => b.remove(), 260);
  }

  // Any element with data-cookie-settings reopens the choice (footer links, Privacy page).
  document.addEventListener('click', e => {
    const t = e.target.closest && e.target.closest('[data-cookie-settings]'); if (!t) return;
    e.preventDefault();
    if (!ID) return;
    // Opened from inside a pop-up (the landing page's About): close it first, because a modal
    // pop-up sits in the browser's top layer, above the banner, and blocks clicks to it.
    const dlg = t.closest('dialog[open]'); if (dlg) dlg.close();
    if (banner) return banner.querySelector('.ck-yes').focus();
    show(); banner.querySelector(get() === 'yes' ? '.ck-no' : '.ck-yes').focus();
  });

  window.CaffeineConsent = { choice: get, reopen: show, enabled: !!ID };
  // The cookie-settings links stay hidden until there is something to set.
  const reveal = () => { if (ID) document.querySelectorAll('[data-cookie-settings][hidden]').forEach(el => el.hidden = false); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', reveal); else reveal();

  const v = get();
  if (v === 'yes') load();
  else if (v !== 'no') {
    // a short pause, so the banner doesn't appear on top of the landing page's fade-in
    setTimeout(() => { if (get() == null) show(); }, document.getElementById('curtain') ? 1800 : 600);
  }
})();

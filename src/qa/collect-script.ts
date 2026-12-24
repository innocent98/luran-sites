/**
 * The in-page collector, kept as a plain-JS string on purpose: tsx/esbuild can inject helpers (`__name`)
 * into a serialised function that do not exist in the browser, so we ship source text instead.
 * It only READS the DOM and returns JSON; every judgement lives in analyze.ts where it is unit-tested.
 * Rects are in page coordinates (viewport rect + scroll offset); the runner scrolls to the top first.
 */
export const COLLECT_SCRIPT = String.raw`(() => {
  // The LAYOUT viewport. On an emulated phone, window.innerWidth grows to the width of the widest content (Chrome shrinks the page to fit it),
  // which would hide exactly the sideways overflow this check exists to find: a 360px phone with a 438px-wide banner reports innerWidth 438.
  // documentElement.clientWidth stays the device width (360), and scrollWidth is the true content width.
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const sx = window.scrollX, sy = window.scrollY;
  const SKIP_TAGS = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','HEAD','META','LINK','TITLE']);
  const round = (n) => Math.round(n * 10) / 10;
  const rectOf = (r) => ({ x: round(r.left + sx), y: round(r.top + sy), w: round(r.width), h: round(r.height) });
  const cs = (el) => getComputedStyle(el);
  // spec sites mark sections data-section-id; bundle sites mark them data-luran-section (src/bundle/assemble.ts)
  const SECTION_SEL = '[data-section-id],[data-luran-section]';
  const sectionIdOf = (e) => e.getAttribute('data-section-id') || e.getAttribute('data-luran-section');
  const sectionOf = (el) => { const s = el.closest(SECTION_SEL); return s ? sectionIdOf(s) : undefined; };
  const selOf = (el) => {
    const parts = []; let e = el; let depth = 0;
    while (e && e.nodeType === 1 && e !== document.body && depth < 4) {
      let p = e.tagName.toLowerCase();
      if (e.id) { parts.unshift(p + '#' + e.id); break; }
      const cls = [...e.classList].filter((c) => /^[a-z][\w-]*$/i.test(c)).slice(0, 2).join('.');
      if (cls) p += '.' + cls;
      const parent = e.parentElement;
      if (parent) { const same = [...parent.children].filter((c) => c.tagName === e.tagName); if (same.length > 1) p += ':nth-of-type(' + (same.indexOf(e) + 1) + ')'; }
      parts.unshift(p); e = e.parentElement; depth++;
    }
    return parts.join(' > ');
  };
  const visible = (el, st) => {
    if (el.checkVisibility && !el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true, opacityProperty: true })) return false;
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return false;
    if (parseFloat(st.opacity) === 0) return false;
    return true;
  };
  const effectiveOpacity = (el) => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= parseFloat(cs(e).opacity); return o; };
  const inFixed = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { if (cs(e).position === 'fixed') return true; } return false; };
  const hiddenOverflowAncestors = (el) => {
    const out = [];
    for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      const st = cs(e);
      const ox = st.overflowX, oy = st.overflowY;
      if (ox === 'hidden' || ox === 'clip' || oy === 'hidden' || oy === 'clip') out.push({ e, ox, oy });
    }
    return out;
  };
  const inScroller = (el) => { for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) { const st = cs(e); if (st.overflowX === 'auto' || st.overflowX === 'scroll') return true; } return false; };
  // A stable number per element, and the numbers of its ancestors: text an element shares with a child (<h1>big <em>word</em> rest</h1>)
  // is measured as one box that encloses the child's own text, which is not an overlap.
  const uids = new Map(); const uid = (e) => { let n = uids.get(e); if (n === undefined) { n = uids.size + 1; uids.set(e, n); } return n; };
  const ancestorIds = (el) => { const out = []; for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) out.push(uid(e)); return out; };
  const box = (el) => ({ selector: selOf(el), sectionId: sectionOf(el), tag: el.tagName.toLowerCase(), text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || '').trim().replace(/\s+/g, ' ').slice(0, 60), rect: rectOf(el.getBoundingClientRect()) });

  const all = [...document.body.querySelectorAll('*')].filter((el) => !SKIP_TAGS.has(el.tagName) && !el.closest('svg') && !el.closest('script,style'));
  const docW = document.documentElement.scrollWidth;
  const docH = document.documentElement.scrollHeight;

  // ---- text boxes (own text nodes only) ----
  const texts = []; const clips = [];
  for (const el of all) {
    const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (!own.length) continue;
    const st = cs(el);
    if (!visible(el, st)) continue;
    const range = document.createRange();
    let u = null;
    for (const n of own) { range.selectNodeContents(n); for (const r of range.getClientRects()) { if (r.width < 0.5 || r.height < 0.5) continue; u = u ? { l: Math.min(u.l, r.left), t: Math.min(u.t, r.top), r: Math.max(u.r, r.right), b: Math.max(u.b, r.bottom) } : { l: r.left, t: r.top, r: r.right, b: r.bottom }; } }
    if (!u) continue;
    // line-clamped / self-clipping text: only the part inside the element's own box is ever visible
    const own0 = el.getBoundingClientRect();
    const selfClips = (st.webkitLineClamp && st.webkitLineClamp !== 'none') || st.overflowY === 'hidden' || st.overflowY === 'clip';
    const full = { l: u.l, t: u.t, r: u.r, b: u.b };
    if (selfClips) { u = { l: Math.max(u.l, own0.left), t: Math.max(u.t, own0.top), r: Math.min(u.r, own0.right), b: Math.min(u.b, own0.bottom) }; if (u.r <= u.l || u.b <= u.t) continue; }
    const tr = { left: u.l, top: u.t, width: u.r - u.l, height: u.b - u.t };
    if (tr.width <= 2 || tr.height <= 2) continue; // sr-only / 1px tricks
    if (u.r <= 0 || u.b + sy <= 0) continue; // parked off-screen on purpose (skip links)
    const text = own.map((n) => n.textContent).join(' ').trim().replace(/\s+/g, ' ');
    const rect = rectOf(tr);
    texts.push({ selector: selOf(el), sectionId: sectionOf(el), text: text.slice(0, 80), rect, color: st.color, fontSizePx: parseFloat(st.fontSize), fontWeight: parseInt(st.fontWeight, 10) || 400, opacity: effectiveOpacity(el), bg: null, complex: false, fixed: inFixed(el), scroller: inScroller(el), textFill: st.webkitTextFillColor, eid: uid(el), anc: ancestorIds(el) });

    // clipped by a hidden-overflow ancestor (not a scroller, not an intentional ellipsis/line-clamp)
    const lineClamp = st.webkitLineClamp && st.webkitLineClamp !== 'none';
    if (!lineClamp && st.textOverflow !== 'ellipsis' && !inScroller(el)) {
      // the element itself hides its own overflow (fixed height, no ellipsis/clamp): measure against the UNclipped text
      if ((st.overflowY === 'hidden' || st.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 2) {
        const oy = Math.max(0, own0.top - full.t) + Math.max(0, full.b - own0.bottom);
        if (oy > 2) clips.push({ selector: selOf(el), sectionId: sectionOf(el), text: text.slice(0, 60), overX: 0, overY: round(oy), width: round(tr.width), height: round(tr.height), by: selOf(el) });
      }
      for (const { e } of hiddenOverflowAncestors(el)) {
        const cr = e.getBoundingClientRect();
        const lc = cs(e).webkitLineClamp; if (lc && lc !== 'none') break;
        const overX = Math.max(0, cr.left - tr.left) + Math.max(0, (tr.left + tr.width) - cr.right);
        const overY = Math.max(0, cr.top - tr.top) + Math.max(0, (tr.top + tr.height) - cr.bottom);
        if (overX > 2 || overY > 2) { clips.push({ selector: selOf(el), sectionId: sectionOf(el), text: text.slice(0, 60), overX: round(overX), overY: round(overY), width: round(tr.width), height: round(tr.height), by: selOf(e) }); break; }
      }
    }
  }

  // ---- horizontal overflow offenders ----
  const overflowX = [];
  if (docW > vw + 1) {
    for (const el of all) {
      const st = cs(el);
      if (!visible(el, st) || st.position === 'fixed') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const over = Math.max(r.right - vw, -r.left);
      if (over <= 1) continue;
      if (inScroller(el)) continue;
      // an ancestor that clips it (hidden) and stays inside the viewport means it cannot widen the page
      let clipped = false; for (const { e } of hiddenOverflowAncestors(el)) { const cr = e.getBoundingClientRect(); if (cr.right <= vw + 1 && cr.left >= -1) { clipped = true; break; } }
      if (clipped) continue;
      overflowX.push({ ...box(el), overshoot: round(over) });
    }
    // every candidate was filtered out (a clipping ancestor, a scroller) yet the page still scrolls sideways: name the widest element
    // anyway, so the finding always carries a selector to start from
    if (!overflowX.length) {
      let widest = null; let widestOver = 0;
      for (const el of all) { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue; const o = Math.max(r.right - vw, -r.left); if (o > widestOver) { widestOver = o; widest = el; } }
      if (widest) overflowX.push({ ...box(widest), overshoot: round(widestOver) });
    }
    overflowX.sort((a, b) => b.overshoot - a.overshoot);
  }

  // ---- tap targets ----
  const taps = [];
  for (const el of document.body.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab]')) {
    const st = cs(el);
    if (!visible(el, st)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (r.right < 0 || r.bottom + sy < 0 || r.left > vw + 400) continue; // off-screen skip links etc
    if (el.closest('[aria-hidden=true]')) continue;
    // inline link inside a sentence: exempt (WCAG 2.5.8 "inline")
    let inline = false;
    if (el.tagName === 'A' && st.display === 'inline') { const p = el.parentElement; const pt = p ? (p.innerText || '').trim().length : 0; const lt = (el.innerText || '').trim().length; inline = pt > lt + 12; }
    const b = box(el); taps.push({ ...b, inlineInText: inline, href: el.getAttribute('href') || undefined });
  }

  // ---- images ----
  const images = [];
  for (const el of document.body.querySelectorAll('img')) {
    const st = cs(el);
    const r = el.getBoundingClientRect();
    images.push({ selector: selOf(el), sectionId: sectionOf(el), slot: el.hasAttribute('data-slot') ? (el.getAttribute('data-slot') || '') : null, srcAttr: el.getAttribute('src'), src: el.currentSrc || el.getAttribute('src') || '', alt: el.hasAttribute('alt') ? el.getAttribute('alt') : null, role: el.getAttribute('role'), naturalW: el.naturalWidth, naturalH: el.naturalHeight, renderedW: round(r.width), renderedH: round(r.height), complete: el.complete, visible: visible(el, st) && r.width > 0 && r.height > 0 });
  }

  // ---- links ----
  const links = [];
  const here = location.origin;
  for (const el of document.body.querySelectorAll('a[href]')) {
    const rawHref = el.getAttribute('href') || '';
    let href = ''; let internal = false; let hash = null; let hashTargetExists = null;
    try { const u = new URL(rawHref, location.href); href = u.href; internal = u.origin === here; if (u.hash && u.hash.length > 1 && u.origin === here && u.pathname === location.pathname) { hash = decodeURIComponent(u.hash.slice(1)); hashTargetExists = !!document.getElementById(hash); } } catch (e) { href = rawHref; }
    links.push({ selector: selOf(el), sectionId: sectionOf(el), rawHref, href, text: (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 50), internal, hash, hashTargetExists });
  }

  // ---- site chrome: the header region is whatever sits in <body> before <main> (a bundle header has no wrapper) ----
  const mainEl = document.querySelector('main');
  const headNodes = mainEl ? [...document.body.children].filter((c) => !SKIP_TAGS.has(c.tagName) && c !== mainEl && (c.compareDocumentPosition(mainEl) & Node.DOCUMENT_POSITION_FOLLOWING)) : [];
  let headerLinksVisible = 0; let hasToggle = false;
  for (const n of headNodes) {
    if (n.matches('luran-nav') || n.querySelector('luran-nav, details > summary, button[aria-expanded], button[aria-controls], [role=button][aria-expanded], input[type=checkbox], label[for]')) hasToggle = true;
    for (const a of (n.tagName === 'A' ? [n] : n.querySelectorAll('a[href]'))) {
      const h = a.getAttribute('href') || '';
      if (!(h.startsWith('/') || h.startsWith('#')) || h.startsWith('//')) continue;
      const r = a.getBoundingClientRect();
      if (r.width >= 1 && r.height >= 1 && visible(a, cs(a))) headerLinksVisible++;
    }
  }
  const chrome = { headerLinksVisible, hasToggle };

  // ---- motion: the QA browser asks for reduced motion, so a well-behaved page is still and fully visible ----
  const motionRunning = []; let motionRunningCount = 0;
  try {
    for (const a of document.getAnimations()) {
      if (a.playState !== 'running') continue;
      const el = a.effect && a.effect.target;
      if (!el || el.nodeType !== 1) continue;
      const name = a.animationName || a.transitionProperty || '';
      // the renderer's own parts, the editor preview and its own keyframes (lsite-*) are not the site's motion
      if (/^lsite-/.test(name) || el.closest('[data-preview],[class*="lsite-"]') || (el.tagName.includes('-') && el.tagName.startsWith('LURAN-')) || el.closest('[data-luran-part],luran-chat,luran-map,luran-form,luran-products,luran-reviews,luran-hours,luran-whatsapp,luran-checkout,luran-nav')) continue;
      motionRunningCount++;
      if (motionRunning.length < 6) motionRunning.push({ selector: selOf(el), sectionId: sectionOf(el), name: String(name).slice(0, 40) });
    }
  } catch (e) { /* getAnimations is not available: nothing to report */ }
  const motionHidden = []; let motionHiddenCount = 0;
  for (const el of all) {
    if (el.closest('[hidden],[aria-hidden="true"],details:not([open]),dialog,luran-nav,[data-preview],[inert]')) continue;
    const st = cs(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.position === 'fixed') continue;
    if (!(parseFloat(st.opacity) < 0.05 || effectiveOpacity(el) < 0.05)) continue;
    const par = el.parentElement;
    if (par && effectiveOpacity(par) < 0.05) continue; // report the top of a hidden group once
    const text = (el.innerText || '').trim().replace(/\s+/g, ' ');
    const r = el.getBoundingClientRect();
    if (text.length < 8 || r.width < 40 || r.height < 12) continue;
    motionHiddenCount++;
    if (motionHidden.length < 6) motionHidden.push({ selector: selOf(el), sectionId: sectionOf(el), text: text.slice(0, 50) });
  }
  const motion = { running: motionRunning, runningCount: motionRunningCount, hidden: motionHidden, hiddenCount: motionHiddenCount };

  const bb = document.body.getBoundingClientRect();
  const sections = [...document.querySelectorAll(SECTION_SEL)].map((e) => { const r = e.getBoundingClientRect(); return { id: sectionIdOf(e), type: e.getAttribute('data-section-type') || e.tagName.toLowerCase(), y: Math.round(r.top + sy), h: Math.round(r.height) }; });
  return { chrome, motion, sections, body: { left: round(bb.left), right: round(bb.right) }, url: location.href, viewport: { width: vw, height: window.innerHeight }, docScrollWidth: docW, docScrollHeight: docH, overflowX: overflowX.slice(0, 12), texts, taps, images, links, clips, nodeCount: document.getElementsByTagName('*').length };
})()`;

/** Hides every glyph so a screenshot shows only what is *behind* the text (images, gradients, scrims). */
export const HIDE_TEXT_CSS = `*, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; -webkit-text-stroke: 0 !important; caret-color: transparent !important; } img, video { visibility: visible !important; }`;

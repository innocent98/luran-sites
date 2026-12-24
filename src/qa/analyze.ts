/**
 * Turns what the browser measured into findings. PURE: no DOM, no network, no clock, so every rule is
 * unit-tested with hand-made inputs (analyze.test.ts). The runner only gathers; judgement lives here.
 */
import { CODES, axeCode, type QaCode } from "./codes";
import { contrastRatio, over, parseColor, requiredRatio, type Rgba } from "./color";
import { checkContactLink } from "./link-rules";
import type { CspRecord, Finding, NetworkRecord, PageMetrics, RawBox, RawPage, RawText, Severity } from "./types";

export type Budget = {
  cls: number;
  clsError: number;
  lcpMs: number;
  transferBytes: number;
  requests: number;
  domNodes: number;
  imageWarnBytes: number;
  imageErrorBytes: number;
};

/** Mobile budget. Numbers are starting values, to be tuned with the benchmark (docs/qa/resource-report.md). */
export const DEFAULT_BUDGET: Budget = {
  cls: 0.1,
  clsError: 0.25,
  lcpMs: 4000,
  transferBytes: 1_500_000,
  requests: 60,
  domNodes: 2500,
  imageWarnBytes: 400_000,
  imageErrorBytes: 1_500_000,
};

type Ctx = { viewportWidth: number; page: string };

function mk(code: QaCode, ctx: Ctx, message: string, extra: Partial<Finding> = {}, severity?: Severity): Finding {
  return { code, severity: severity ?? CODES[code].severity, message, viewports: [ctx.viewportWidth], page: ctx.page, ...extra };
}

/** One finding per (code, section), carrying a count and the worst example, so a bad palette is one finding, not 200. */
function group<T extends { sectionId?: string }>(items: T[], make: (items: T[], sectionId: string | undefined) => Finding): Finding[] {
  const by = new Map<string, T[]>();
  for (const it of items) by.set(it.sectionId ?? "", [...(by.get(it.sectionId ?? "") ?? []), it]);
  return [...by.entries()].map(([sec, list]) => make(list, sec || undefined));
}

// ---------- site chrome and page structure ----------

/** A phone header that lays out six or more links in the open with no menu button crowds the screen: error. Judged at phone widths only. */
export const MOBILE_NAV_LINKS = 6;
export function navFindings(raw: RawPage, ctx: Ctx): Finding[] {
  const c = raw.chrome;
  if (!c || ctx.viewportWidth > 600 || c.hasToggle || c.headerLinksVisible < MOBILE_NAV_LINKS) return [];
  return [
    mk("QA_MOBILE_NAV_MISSING", ctx, `The header shows ${c.headerLinksVisible} links in the open on a ${ctx.viewportWidth}px phone and has no menu button`, { sectionId: undefined, detail: { links: c.headerLinksVisible } }),
  ];
}

/**
 * Motion is an enhancement. The QA browser asks for reduced motion, so: an animation still running means the site ignores the setting (warning),
 * and text that is invisible means an entrance animation hides content it never reveals (a warning for one or two blocks, an error from three:
 * the site is mostly empty for those visitors). Reported once per page and viewport, with the worst examples.
 */
export const MOTION_HIDDEN_ERROR_AT = 3;
export function motionFindings(raw: RawPage, ctx: Ctx): Finding[] {
  const m = raw.motion;
  if (!m) return [];
  const out: Finding[] = [];
  if (m.runningCount > 0) {
    const first = m.running[0];
    out.push(mk("QA_MOTION_IGNORES_REDUCED", ctx, `${m.runningCount} animation${m.runningCount === 1 ? " is" : "s are"} still running with reduced motion on (for example "${first.name}" on ${first.selector})`, { sectionId: first.sectionId, selector: first.selector, detail: { count: m.runningCount, names: [...new Set(m.running.map((r) => r.name))].slice(0, 4) } }));
  }
  if (m.hiddenCount > 0) {
    const first = m.hidden[0];
    out.push(mk("QA_MOTION_HIDES_CONTENT", ctx, `${m.hiddenCount} block${m.hiddenCount === 1 ? "" : "s"} of content ${m.hiddenCount === 1 ? "is" : "are"} invisible after the page settled (for example "${first.text}")`, { sectionId: first.sectionId, selector: first.selector, detail: { count: m.hiddenCount, samples: m.hidden.slice(0, 3).map((h) => h.text) } }, m.hiddenCount >= MOTION_HIDDEN_ERROR_AT ? "error" : "warning"));
  }
  return out;
}

/** The home page should have at least this many content sections (header and footer excluded). A warning: a deliberately short one-pager can publish. */
export const MIN_HOME_SECTIONS = 5;
const isHome = (slug: string) => slug === "" || slug === "/" || slug === "home";
export function sectionCountFindings(raw: RawPage, ctx: Ctx): Finding[] {
  if (!raw.sections || ctx.viewportWidth < 1000 || !isHome(ctx.page)) return [];
  const n = raw.sections.length;
  if (n >= MIN_HOME_SECTIONS) return [];
  return [mk("QA_SECTIONS_FEW", ctx, `The home page has ${n} section${n === 1 ? "" : "s"}; at least ${MIN_HOME_SECTIONS} are expected`, { detail: { sections: n, min: MIN_HOME_SECTIONS } })];
}

// ---------- overflow ----------

export function overflowFindings(raw: RawPage, ctx: Ctx): Finding[] {
  const vw = raw.viewport.width;
  const out: Finding[] = [];
  const over = raw.docScrollWidth - vw;
  if (over > 1) {
    const worst = raw.overflowX[0];
    out.push(
      mk("QA_OVERFLOW_X", ctx, `The page is ${Math.round(over)}px wider than a ${vw}px screen, so it scrolls sideways${worst ? ` (widest: ${worst.selector}, ${Math.round(worst.overshoot)}px past the edge)` : ""}.`, {
        sectionId: worst?.sectionId,
        selector: worst?.selector,
        detail: { docScrollWidth: raw.docScrollWidth, viewport: vw, overshootPx: Math.round(over), culprits: raw.overflowX.slice(0, 3).map((o) => ({ selector: o.selector, sectionId: o.sectionId, overshoot: o.overshoot })) },
      }),
    );
  }
  const b = raw.body;
  if (b && (b.left > 1 || b.right < vw - 1)) {
    out.push(mk("QA_EDGE_GUTTER", ctx, `The page does not fill the screen: the content starts ${Math.round(b.left)}px from the left and ends ${Math.round(vw - b.right)}px from the right edge.`, { detail: { left: b.left, rightGap: Math.round((vw - b.right) * 10) / 10, viewport: vw } }));
  }
  // Text that extends past the screen edge even when an ancestor hides the overflow (the page itself does not scroll).
  const off = raw.texts.filter((t) => !t.fixed && !t.scroller && (t.rect.x + t.rect.w > vw + 2 || t.rect.x < -2));
  out.push(
    ...group(off, (list, sectionId) => {
      const w = [...list].sort((a, b) => b.rect.x + b.rect.w - (a.rect.x + a.rect.w))[0];
      return mk("QA_TEXT_OFFSCREEN", ctx, `Text runs past the edge of the screen: "${w.text.slice(0, 40)}".`, {
        sectionId,
        detail: { count: list.length, example: w.selector, text: w.text, rightEdge: Math.round(w.rect.x + w.rect.w), viewport: vw },
      });
    }),
  );
  return out;
}

// ---------- clipped / overlapping text ----------

export function clipFindings(raw: RawPage, ctx: Ctx): Finding[] {
  // Anything already reported as off-screen is the same root cause; do not double count.
  const vw = raw.viewport.width;
  const offscreen = new Set(raw.texts.filter((t) => !t.scroller && (t.rect.x + t.rect.w > vw + 2 || t.rect.x < -2)).map((t) => t.selector));
  const list = raw.clips.filter((c) => !offscreen.has(c.selector) && c.overX + c.overY > 4);
  return group(list, (items, sectionId) => {
    const w = [...items].sort((a, b) => b.overX + b.overY - (a.overX + a.overY))[0];
    return mk("QA_TEXT_CLIPPED", ctx, `Some text is cut off by its container: "${w.text.slice(0, 40)}".`, {
      sectionId,
      detail: { count: items.length, example: w.selector, clippedBy: w.by, overX: w.overX, overY: w.overY },
    });
  });
}

export function overlapFindings(raw: RawPage, ctx: Ctx): Finding[] {
  const texts = raw.texts.filter((t) => !t.fixed && t.opacity > 0.05 && t.rect.h > 6 && t.rect.w > 6);
  const hits: { a: RawText; b: RawText; ratio: number }[] = [];
  const sorted = [...texts].sort((p, q) => p.rect.y - q.rect.y);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.rect.y >= a.rect.y + a.rect.h) break;
      const ix = Math.min(a.rect.x + a.rect.w, b.rect.x + b.rect.w) - Math.max(a.rect.x, b.rect.x);
      const iy = Math.min(a.rect.y + a.rect.h, b.rect.y + b.rect.h) - Math.max(a.rect.y, b.rect.y);
      if (ix <= 1 || iy <= 1) continue;
      // a parent's text box encloses its inline child's text (<h1>I build <span>fast</span> software</h1>): same sentence, not a collision
      if ((b.eid !== undefined && a.anc?.includes(b.eid)) || (a.eid !== undefined && b.anc?.includes(a.eid))) continue;
      const ratio = (ix * iy) / Math.min(a.rect.w * a.rect.h, b.rect.w * b.rect.h);
      if (ratio > 0.3) hits.push({ a, b, ratio });
    }
  }
  return group(
    hits.map((h) => ({ ...h, sectionId: h.a.sectionId })),
    (items, sectionId) => {
      const w = [...items].sort((p, q) => q.ratio - p.ratio)[0];
      return mk("QA_TEXT_OVERLAP", ctx, `Text overlaps other text: "${w.a.text.slice(0, 30)}" and "${w.b.text.slice(0, 30)}".`, {
        sectionId,
        detail: { count: items.length, a: w.a.selector, b: w.b.selector, overlap: Math.round(w.ratio * 100) / 100 },
      }, w.ratio > 0.6 ? "error" : "warning");
    },
  );
}

// ---------- contrast ----------

export type ContrastSamples = Map<number, Rgba[]>;

/** 10th-percentile-worst contrast over the sampled pixels behind a text box (robust to one noisy pixel). */
export function worstContrast(text: Rgba, opacity: number, backgrounds: Rgba[]): number | null {
  if (!backgrounds.length) return null;
  const fg: Rgba = { ...text, a: text.a * opacity };
  const ratios = backgrounds
    .map((bg) => {
      const solid: Rgba = { r: bg.r, g: bg.g, b: bg.b, a: 1 };
      return contrastRatio(over(fg, solid), solid);
    })
    .sort((a, b) => a - b);
  return ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * 0.1))];
}

export function contrastFindings(raw: RawPage, ctx: Ctx, samples: ContrastSamples = new Map()): Finding[] {
  type Hit = { sectionId?: string; ratio: number; need: number; t: RawText };
  const low: Hit[] = [];
  const aa: Hit[] = [];
  const unverifiable: RawText[] = [];
  raw.texts.forEach((t, i) => {
    const fg = parseColor(t.color);
    if (!fg) return;
    if (fg.a * t.opacity < 0.05 || /rgba\(0, 0, 0, 0\)|transparent/.test(t.textFill ?? "")) return; // gradient/clip text: nothing to measure
    let bgs: Rgba[] = samples.get(i) ?? [];
    if (!bgs.length) {
      const dom = parseColor(t.bg);
      if (dom && !t.complex) bgs = [dom];
    }
    const ratio = worstContrast(fg, t.opacity, bgs);
    if (ratio === null) {
      unverifiable.push(t);
      return;
    }
    const need = requiredRatio(t.fontSizePx, t.fontWeight);
    const hit = { sectionId: t.sectionId, ratio, need, t };
    if (ratio < 3) low.push(hit);
    else if (ratio < need) aa.push(hit);
  });
  const describe = (items: Hit[]) => {
    const w = [...items].sort((a, b) => a.ratio - b.ratio)[0];
    return { w, detail: { count: items.length, worstRatio: Math.round(w.ratio * 100) / 100, required: w.need, example: w.t.selector, text: w.t.text.slice(0, 50), color: w.t.color, fontSizePx: w.t.fontSizePx } };
  };
  return [
    ...group(low, (items, sectionId) => {
      const { w, detail } = describe(items);
      return mk("QA_CONTRAST_LOW", ctx, `Text is hard to read (contrast ${detail.worstRatio}:1): "${w.t.text.slice(0, 40)}".`, { sectionId, detail });
    }),
    ...group(aa, (items, sectionId) => {
      const { w, detail } = describe(items);
      return mk("QA_CONTRAST_AA", ctx, `Text is below the accessibility guideline (${detail.worstRatio}:1, needs ${detail.required}:1): "${w.t.text.slice(0, 40)}".`, { sectionId, detail });
    }),
    ...group(unverifiable, (items, sectionId) =>
      mk("QA_CONTRAST_UNVERIFIABLE", ctx, `Contrast of ${items.length} text item(s) over a photo or gradient could not be measured.`, { sectionId, detail: { count: items.length, example: items[0].selector } }),
    ),
  ];
}

// ---------- tap targets ----------

/** WCAG 2.5.8 spacing exception: a small target passes if a 24px circle on its centre touches no other target. */
export function hasSpacing(t: RawBox, others: RawBox[]): boolean {
  const cx = t.rect.x + t.rect.w / 2;
  const cy = t.rect.y + t.rect.h / 2;
  const r = 12;
  return !others.some((o) => {
    if (o === t) return false;
    const nx = Math.max(o.rect.x, Math.min(cx, o.rect.x + o.rect.w));
    const ny = Math.max(o.rect.y, Math.min(cy, o.rect.y + o.rect.h));
    return (nx - cx) ** 2 + (ny - cy) ** 2 < r * r;
  });
}

export function tapFindings(raw: RawPage, ctx: Ctx): Finding[] {
  const mobileish = raw.viewport.width <= 768;
  const targets = raw.taps.filter((t) => !t.inlineInText);
  const tiny = targets.filter((t) => Math.min(t.rect.w, t.rect.h) < 24 && !hasSpacing(t, raw.taps));
  const small = mobileish ? targets.filter((t) => Math.min(t.rect.w, t.rect.h) < 44 && !tiny.includes(t)) : [];
  const worst = (items: typeof targets) => [...items].sort((a, b) => Math.min(a.rect.w, a.rect.h) - Math.min(b.rect.w, b.rect.h))[0];
  return [
    ...group(tiny, (items, sectionId) => {
      const w = worst(items);
      return mk("QA_TAP_TARGET_TINY", ctx, `${items.length} tap target(s) are smaller than 24px, e.g. "${w.text || w.tag}" (${Math.round(w.rect.w)}x${Math.round(w.rect.h)}).`, { sectionId, detail: { count: items.length, example: w.selector, w: w.rect.w, h: w.rect.h } });
    }),
    ...group(small, (items, sectionId) => {
      const w = worst(items);
      return mk("QA_TAP_TARGET_SMALL", ctx, `${items.length} tap target(s) are smaller than 44px, e.g. "${w.text || w.tag}" (${Math.round(w.rect.w)}x${Math.round(w.rect.h)}).`, { sectionId, detail: { count: items.length, example: w.selector, w: w.rect.w, h: w.rect.h } });
    }),
  ];
}

// ---------- images ----------

const WEAK_ALT = [/\.(jpe?g|png|webp|gif|svg|avif|heic)$/i, /^(img|image|photo|picture|pic|untitled|screenshot|dsc|banner|placeholder)[-_ ]?\d*$/i, /^(img|dsc|screenshot)[-_ ]?\d{3,}/i, /^[^a-z0-9]*$/i];

export function isWeakAlt(alt: string): boolean {
  if (alt === "") return false; // explicitly decorative is allowed
  const a = alt.trim();
  if (a === "") return true;
  return WEAK_ALT.some((re) => re.test(a));
}

/**
 * A slot with no image bound. The bundle renderer always writes a `src` on `<img data-slot>`: a Cloudinary https URL when an asset is bound,
 * otherwise its built-in neutral placeholder (a `data:image/svg+xml` URI, src/bundle/assemble.ts NEUTRAL_IMAGE). So "unfilled" is: no src at all,
 * or a data: image. No import from src/bundle: the QA worker image carries src/qa only.
 */
export function isPlaceholderSrc(src: string | null | undefined): boolean {
  const s = (src ?? "").trim();
  return s === "" || /^data:image\//i.test(s);
}

export function imageFindings(raw: RawPage, net: NetworkRecord[], ctx: Ctx, budget: Budget = DEFAULT_BUDGET): Finding[] {
  const byUrl = new Map(net.map((n) => [n.url, n]));
  const out: Finding[] = [];
  const dimOversized: { sectionId?: string; selector: string; naturalW: number; renderedW: number; src: string }[] = [];
  for (const img of raw.images) {
    const rec = byUrl.get(img.src);
    const here = { sectionId: img.sectionId, selector: img.selector };
    if (img.alt === null && img.role !== "presentation" && img.role !== "none") {
      out.push(mk("QA_IMG_ALT_MISSING", ctx, `An image has no alt text (${img.src.split("/").slice(-1)[0].slice(0, 40)}).`, { ...here, detail: { src: img.src } }));
    } else if (img.alt !== null && isWeakAlt(img.alt)) {
      out.push(mk("QA_IMG_ALT_WEAK", ctx, `An image's alt text "${img.alt.slice(0, 40)}" does not describe it.`, { ...here, detail: { src: img.src, alt: img.alt } }));
    }
    if (img.slot != null && isPlaceholderSrc(img.srcAttr ?? img.src)) {
      out.push(mk("QA_UNFILLED_IMAGE_SLOT", ctx, `The picture spot "${img.slot}" has no image bound, so a placeholder shows.`, { ...here, detail: { slot: img.slot, src: (img.srcAttr ?? img.src ?? "").slice(0, 40) } }));
      continue; // the placeholder is a built-in data: image; its alt and weight are not the owner's to fix
    }
    const failedNet = !rec || rec.status >= 400 || !!rec.failed;
    if (img.complete && img.naturalW === 0 && img.src && failedNet) {
      out.push(mk("QA_IMG_BROKEN", ctx, `An image failed to load (${img.src.slice(0, 80)}).`, { ...here, detail: { src: img.src, status: rec?.status ?? null, failed: rec?.failed ?? null } }));
      continue;
    }
    if (rec && rec.bytes >= budget.imageErrorBytes) {
      out.push(mk("QA_IMG_HUGE", ctx, `An image is ${(rec.bytes / 1e6).toFixed(1)} MB, far too heavy for mobile.`, { ...here, detail: { src: img.src, bytes: rec.bytes, naturalW: img.naturalW, renderedW: img.renderedW } }));
    } else if (rec && rec.bytes >= budget.imageWarnBytes) {
      out.push(mk("QA_IMG_OVERSIZED", ctx, `An image is ${Math.round(rec.bytes / 1000)} KB, larger than needed.`, { ...here, detail: { src: img.src, bytes: rec.bytes, naturalW: img.naturalW, renderedW: img.renderedW } }));
    } else if (!/\.svg(\?|$)/i.test(img.src) && img.visible && img.renderedW > 0 && img.naturalW >= 1200 && img.naturalW >= img.renderedW * 3) {
      dimOversized.push({ ...here, naturalW: img.naturalW, renderedW: img.renderedW, src: img.src });
    }
  }
  // many thumbnails served from one big size is one root cause (no responsive image sizes): one finding per section
  out.push(
    ...group(dimOversized, (items, sectionId) => {
      const w = [...items].sort((a, b) => b.naturalW / b.renderedW - a.naturalW / a.renderedW)[0];
      return mk("QA_IMG_OVERSIZED", ctx, `${items.length} image(s) are served far larger than shown, e.g. ${w.naturalW}px wide displayed at ${Math.round(w.renderedW)}px.`, {
        sectionId,
        detail: { count: items.length, example: w.selector, naturalW: w.naturalW, renderedW: w.renderedW, kind: "dimensions" },
      });
    }),
  );
  return out;
}

// ---------- links ----------

export type LinkStatuses = Map<string, number>;

const SOFT_BLOCK = new Set([401, 403, 405, 429, 999]);

export function linkFindings(raw: RawPage, ctx: Ctx, statuses: LinkStatuses = new Map()): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const l of raw.links) {
    const here = { sectionId: l.sectionId, selector: l.selector };
    const key = l.rawHref + "|" + l.sectionId;
    if (seen.has(key)) continue;
    seen.add(key);
    const raw0 = l.rawHref.trim();
    if (raw0 === "" || raw0 === "#") {
      out.push(mk("QA_LINK_EMPTY", ctx, `A link${l.text ? ` ("${l.text.slice(0, 30)}")` : ""} has no destination.`, { ...here, detail: { href: l.rawHref } }));
      continue;
    }
    const contact = checkContactLink(raw0);
    if (contact && !contact.ok) {
      out.push(mk("QA_LINK_MALFORMED", ctx, `A contact link is malformed (${contact.reason}): ${raw0.slice(0, 60)}.`, { ...here, detail: { href: raw0, reason: contact.reason } }));
      continue;
    }
    if (l.hash !== null && l.hashTargetExists === false) {
      out.push(mk("QA_LINK_ANCHOR_MISSING", ctx, `A link jumps to "#${l.hash}" which is not on the page.`, { ...here, detail: { href: raw0, hash: l.hash } }));
      continue;
    }
    if (/^https?:/i.test(l.href)) {
      const st = statuses.get(l.href.split("#")[0]);
      if (st === undefined) continue;
      if (l.internal && (st === 404 || st === 410 || st >= 500)) out.push(mk("QA_LINK_BROKEN", ctx, `A link to "${raw0.slice(0, 60)}" returns ${st}.`, { ...here, detail: { href: raw0, status: st } }));
      else if (!l.internal && (st === 0 || (st >= 400 && !SOFT_BLOCK.has(st)))) out.push(mk("QA_LINK_EXTERNAL_UNREACHABLE", ctx, `An external link did not answer properly (${st || "no response"}): ${l.href.slice(0, 60)}.`, { ...here, detail: { href: l.href, status: st } }));
    }
  }
  return out;
}

// ---------- network, console, metrics ----------

export type ConsoleRecord = { kind: "console" | "pageerror"; text: string };

/** A console line the browser writes for a blocked-by-policy load. They are reported once, as QA_CSP_VIOLATION, never as a plain console error too. */
export const isCspConsoleText = (text: string) => /Content Security Policy|violates the following|Refused to (?:load|execute|apply|connect|frame|create|evaluate|run|send|navigate)/i.test(text);

/** Console lines the browser logs for a CSP block, as records (the `securitypolicyviolation` event normally gets there first). */
export function cspFromConsole(text: string): CspRecord | null {
  if (!isCspConsoleText(text)) return null;
  // What was blocked is named BEFORE "violates the following directive"/"because it violates": a quoted target, a bare URL (fetch: "Fetch API cannot
  // load <url>. Refused to connect..."), or the words inline/eval. Quotes after that point belong to the directive ('self', 'unsafe-inline').
  const head = text.split(/ violates | because /i)[0];
  const quoted = /'([^']{1,300})'/.exec(head)?.[1];
  const url = /https?:\/\/[^\s'"]+/.exec(head)?.[0]?.replace(/[.,;]+$/, "");
  const blocked = quoted ?? url ?? (/inline/i.test(head) ? "inline" : /eval|string as code/i.test(head) ? "eval" : "unknown");
  const directive = /directive:?\s*"([a-z-]+)/i.exec(text)?.[1] ?? "unknown";
  return { directive, blocked, source: "console" };
}

/** Event records first; a console line only adds a violation the event listener missed (same blocked target = same violation). */
export function mergeCsp(events: CspRecord[], consoleTexts: string[]): CspRecord[] {
  const out = [...events];
  const seen = new Set(events.map((e) => e.blocked));
  for (const t of consoleTexts) {
    const c = cspFromConsole(t);
    if (c && !seen.has(c.blocked)) {
      seen.add(c.blocked);
      out.push(c);
    }
  }
  return out;
}

/**
 * Every CSP violation is an ERROR: the page runs under a policy built to stop exactly these (design 5.5), so a tenant file that trips it
 * is broken for visitors, and the parts runtime and the site's own css/js must produce none. One finding per (directive, blocked target).
 */
export function cspFindings(records: CspRecord[], ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    const blocked = r.blocked.length > 200 ? r.blocked.slice(0, 200) + "…" : r.blocked;
    const key = `${r.directive}|${blocked}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(mk("QA_CSP_VIOLATION", ctx, `The page's security policy blocked ${r.directive === "unknown" ? "something" : `a ${r.directive.replace(/-(elem|attr)$/, "")} load`}: ${blocked}.`, { selector: undefined, detail: { directive: r.directive, blocked, source: r.source, ...(r.file ? { file: r.file.slice(0, 120) } : {}), ...(r.line ? { line: r.line } : {}), ...(r.sample ? { sample: r.sample.slice(0, 80) } : {}) } }));
  }
  return out;
}

export function runtimeFindings(consoleRecords: ConsoleRecord[], net: NetworkRecord[], ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const c of consoleRecords) {
    if (c.kind === "console" && /^Failed to load resource/i.test(c.text)) continue; // covered by the request check
    if (c.kind === "console" && isCspConsoleText(c.text)) continue; // covered by the CSP check
    const key = c.kind + c.text.slice(0, 120);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c.kind === "pageerror" ? mk("QA_PAGE_ERROR", ctx, `A script crashed: ${c.text.slice(0, 160)}`, { detail: { text: c.text.slice(0, 300) } }) : mk("QA_CONSOLE_ERROR", ctx, `The page logged an error: ${c.text.slice(0, 160)}`, { detail: { text: c.text.slice(0, 300) } }));
  }
  const failed = net.filter((n) => (n.failed || n.status >= 400) && n.type !== "image" && n.type !== "document" && !/\/favicon\.ico$/.test(n.url));
  for (const n of failed.slice(0, 5)) out.push(mk("QA_REQUEST_FAILED", ctx, `A file failed to load (${n.status || n.failed}): ${n.url.slice(0, 100)}`, { detail: { url: n.url, status: n.status, type: n.type } }));
  return out;
}

export function metricFindings(m: PageMetrics, ctx: Ctx, budget: Budget = DEFAULT_BUDGET): Finding[] {
  const out: Finding[] = [];
  if (m.cls > budget.cls) out.push(mk("QA_CLS_HIGH", ctx, `The page shifts while loading (CLS ${m.cls.toFixed(2)}).`, { detail: { cls: m.cls } }, m.cls > budget.clsError ? "error" : "warning"));
  if (m.transferBytes > budget.transferBytes) out.push(mk("QA_PERF_TRANSFER", ctx, `The page downloads ${(m.transferBytes / 1e6).toFixed(1)} MB (budget ${(budget.transferBytes / 1e6).toFixed(1)} MB).`, { detail: { transferBytes: m.transferBytes, imageBytes: m.imageBytes, jsBytes: m.jsBytes } }));
  if (m.requests > budget.requests) out.push(mk("QA_PERF_REQUESTS", ctx, `The page makes ${m.requests} requests (budget ${budget.requests}).`, { detail: { requests: m.requests } }));
  if (m.lcpMs !== null && m.lcpMs > budget.lcpMs) out.push(mk("QA_PERF_LCP", ctx, `The main content takes ${Math.round(m.lcpMs)} ms to appear (budget ${budget.lcpMs} ms).`, { detail: { lcpMs: Math.round(m.lcpMs) } }));
  if (m.domNodes > budget.domNodes) out.push(mk("QA_PERF_DOM", ctx, `The page has ${m.domNodes} elements.`, { detail: { domNodes: m.domNodes } }));
  return out;
}

// ---------- axe ----------

export type AxeViolation = { id: string; impact?: string | null; help: string; helpUrl?: string; tags?: string[]; nodes: { target: unknown[]; html?: string }[] };

export function axeFindings(violations: AxeViolation[], ctx: Ctx): Finding[] {
  return violations.map((v) => {
    const best = (v.tags ?? []).includes("best-practice") && !(v.tags ?? []).some((t) => t.startsWith("wcag"));
    const sev: Severity = best ? "info" : v.impact === "critical" ? "error" : v.impact === "serious" ? "warning" : "info";
    const first = v.nodes[0]?.target?.[0];
    return {
      code: axeCode(v.id),
      severity: sev,
      message: `${v.help} (${v.nodes.length} element${v.nodes.length === 1 ? "" : "s"}).`,
      viewports: [ctx.viewportWidth],
      page: ctx.page,
      selector: typeof first === "string" ? first : undefined,
      detail: { rule: v.id, impact: v.impact ?? null, count: v.nodes.length, helpUrl: v.helpUrl },
    } satisfies Finding;
  });
}

// ---------- one page, all deterministic checks ----------

export type PageInput = {
  raw: RawPage;
  net: NetworkRecord[];
  console: ConsoleRecord[];
  metrics: PageMetrics;
  axe: AxeViolation[];
  /** CSP violations collected while the page loaded and its scripts ran (events plus console lines, see mergeCsp). */
  csp?: CspRecord[];
  samples?: ContrastSamples;
  linkStatuses?: LinkStatuses;
  budget?: Budget;
};

export function analyzePage(input: PageInput): Finding[] {
  const ctx: Ctx = { viewportWidth: input.raw.viewport.width, page: input.raw.pageSlug };
  return [
    ...overflowFindings(input.raw, ctx),
    ...navFindings(input.raw, ctx),
    ...sectionCountFindings(input.raw, ctx),
    ...motionFindings(input.raw, ctx),
    ...clipFindings(input.raw, ctx),
    ...overlapFindings(input.raw, ctx),
    ...contrastFindings(input.raw, ctx, input.samples),
    ...tapFindings(input.raw, ctx),
    ...imageFindings(input.raw, input.net, ctx, input.budget),
    ...linkFindings(input.raw, ctx, input.linkStatuses),
    ...runtimeFindings(input.console, input.net, ctx),
    ...cspFindings(input.csp ?? [], ctx),
    ...metricFindings(input.metrics, ctx, input.budget),
    ...axeFindings(input.axe, ctx),
  ];
}

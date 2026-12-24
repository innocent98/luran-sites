/** Shared shapes for the QA worker. Everything here is plain JSON so a report can cross a process boundary. */

export type Severity = "error" | "warning" | "info";

export type Viewport = { width: number; height: number; name: string };

/** 360 = small phone, 768 = tablet, 1280 = laptop. Heights are the visible window, not the page. */
export const DEFAULT_VIEWPORTS: Viewport[] = [
  { width: 360, height: 740, name: "mobile" },
  { width: 768, height: 1024, name: "tablet" },
  { width: 1280, height: 800, name: "desktop" },
];

export type Finding = {
  /** Stable machine code, see codes.ts. Never rename one; add a new code instead. */
  code: string;
  severity: Severity;
  /** Plain-language message an owner could read. */
  message: string;
  /** Viewport widths where it was seen (merged across viewports in the aggregate report). */
  viewports: number[];
  /** Page the finding was seen on ("" = home). */
  page?: string;
  /** Closest section id (`data-section-id`) when known, so a critique/edit can address it. */
  sectionId?: string;
  /** Short CSS-ish path to the element, for debugging. */
  selector?: string;
  /** Code-specific numbers (ratio, size, url...). Small and JSON-safe. */
  detail?: Record<string, unknown>;
};

export type Rect = { x: number; y: number; w: number; h: number };

export type RawText = {
  selector: string;
  sectionId?: string;
  text: string;
  rect: Rect;
  /** Computed text colour as `rgba(r, g, b, a)` (or any CSS colour the browser returned). */
  color: string;
  fontSizePx: number;
  fontWeight: number;
  /** Product of the opacity of the element and its ancestors. */
  opacity: number;
  /** Solid background resolved from the DOM (alpha-blended up the stack), or null when it cannot be. */
  bg: string | null;
  /** True when an image, gradient or video sits under the text, so the DOM colour is not the truth. */
  complex: boolean;
  /** Inside a fixed/sticky ancestor: page-coordinate pixel sampling is not valid. */
  fixed?: boolean;
  /** Inside a horizontally scrollable container (gallery strip): running past the edge is intended. */
  scroller?: boolean;
  /** `-webkit-text-fill-color` (gradient/clip text sets it transparent). */
  textFill?: string;
  /** Element number, and the numbers of its ancestors: lets the overlap check skip a parent against its own inline child. */
  eid?: number;
  anc?: number[];
};

export type RawBox = { selector: string; sectionId?: string; tag: string; text: string; rect: Rect };

export type RawTap = RawBox & { inlineInText: boolean; href?: string };

export type RawImage = {
  selector: string;
  sectionId?: string;
  /** Bundle sites: the `data-slot` name of an image the renderer fills from the bundle's assets; null = not a slot. */
  slot?: string | null;
  /** The raw `src` attribute (null = absent). `src` below is the resolved `currentSrc`. */
  srcAttr?: string | null;
  src: string;
  /** null = the attribute is absent; "" = explicitly decorative. */
  alt: string | null;
  role: string | null;
  naturalW: number;
  naturalH: number;
  renderedW: number;
  renderedH: number;
  complete: boolean;
  visible: boolean;
};

export type RawLink = { selector: string; sectionId?: string; rawHref: string; href: string; text: string; internal: boolean; hash: string | null; hashTargetExists: boolean | null };

export type RawClip = { selector: string; sectionId?: string; text: string; overX: number; overY: number; width: number; height: number; by: string };

export type RawPage = {
  url: string;
  pageSlug: string;
  viewport: { width: number; height: number };
  /** Horizontal extent of <body>: a default 8px margin leaves a white frame around the site. */
  body?: { left: number; right: number };
  /** The header region (what sits in <body> before <main>): visible internal links, and whether it has a menu toggle (luran-nav, details, a button with aria-expanded, a checkbox hack). */
  chrome?: { headerLinksVisible: number; hasToggle: boolean };
  /** Motion seen while the browser asks for reduced motion (the QA browser always does): animations still running, and text that is invisible. */
  motion?: { running: { selector: string; sectionId?: string; name: string }[]; runningCount: number; hidden: { selector: string; sectionId?: string; text: string }[]; hiddenCount: number };
  /** Section boxes (page coordinates) so a critique can map a screenshot region to a section id. */
  sections?: { id: string; type: string; y: number; h: number }[];
  docScrollWidth: number;
  docScrollHeight: number;
  overflowX: (RawBox & { overshoot: number })[];
  texts: RawText[];
  taps: RawTap[];
  images: RawImage[];
  links: RawLink[];
  clips: RawClip[];
  nodeCount: number;
};

/** One Content-Security-Policy violation seen while the page loaded with its scripts running. */
export type CspRecord = { directive: string; blocked: string; source: "event" | "console"; /** where the offending code lives, when the browser says */ file?: string; line?: number; sample?: string };

export type NetworkRecord = { url: string; status: number; type: string; bytes: number; failed?: string };

export type PageMetrics = {
  cls: number;
  lcpMs: number | null;
  fcpMs: number | null;
  requests: number;
  transferBytes: number;
  imageBytes: number;
  jsBytes: number;
  domNodes: number;
  loadMs: number;
};

export type ViewportReport = {
  viewport: Viewport;
  pages: { slug: string; screenshot?: string; metrics: PageMetrics; findingCount: number; sections?: { id: string; type: string; y: number; h: number }[]; pageHeight?: number }[];
};

export type QaReport = {
  id: string;
  target: string;
  startedAt: string;
  durationMs: number;
  viewports: ViewportReport[];
  findings: Finding[];
  summary: { errors: number; warnings: number; info: number };
  /** True when any error-level finding is present: this is the publish gate. */
  blocked: boolean;
  /** Things we could not check, stated plainly so a pass is never mistaken for full coverage. */
  notVerified: string[];
  tools: { playwright: string; axe: string; browser: string };
};

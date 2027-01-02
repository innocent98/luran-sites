/**
 * A local stand-in for the Luran public API that serves docs/public-api.md EXACTLY (shapes, status codes,
 * error codes, ETag/304). The renderer talks to it with LURAN_API_BASE only; switching to the real API is
 * configuration. Not part of the production bundle (scripts/mock-api.ts and tests import it).
 *
 * Secure (checkout) hosts: GET /api/v1/public/sites/secure-host?host= knows `<slug>--secure.localhost` and `secure.moved-demo.example`.
 * `secure.com.ng` is a customer's own PUBLIC domain (of store-fashion), and `secure.secure.com.ng` its secure address.
 *
 * Hosts: `<slug>.localhost` serves sites/<slug>.json, or (chat-first builder) the bundle fixtures/bundles/valid/<slug>.json
 * as `bundle` with `spec: null` and the `partsHash` option as its pinned runtime. Scenario slugs override the state:
 *   unpublished-demo, suspended-abuse-demo, suspended-paused-demo, down-demo (500), moved-demo (primaryHost differs)
 * Control (not part of the contract): POST /__mock/state {slug, state}, POST /__mock/bump {slug}, GET /__mock/stats,
 * GET /__mock/entries (what form submissions stored), POST /__mock/reset-limits, POST /__mock/reset-entries
 *
 * Checkout (the shapes of the API's docs/fe-integration-guide-site-payments.md; Paystack is NOT involved, the authorization_url is a placeholder).
 * A secure host names the same shop, and like the API the mock takes a NEW checkout only there.
 *   POST /api/v1/public/sites/{host}/checkout            -> 201 {authorization_url, reference} | the guide's errors
 *        (optional `expected_total_minor`, `expected_currency`: a new order that would differ is 409 price_changed)
 *        (optional `delivery`, `discount_code`: once a zone or pickup is set up `delivery` is required; a bad code is 422 invalid_discount_code)
 *   POST /api/v1/public/sites/{host}/checkout/quote      -> 200 the figures of a cart, choice and code; stores nothing; 30 a minute per visitor.
 *        A choice that is not offered is quoted as not chosen (`delivery: null`), as the API does.
 *   GET  /api/v1/public/sites/{host}/checkout/config     -> 200 {enabled, currency, mode_ok, checkout_url} (enabled only when payments mode is "ok")
 *   GET  /api/v1/public/sites/{host}/checkout/return?reference=   -> 200 {order} | 404 order_not_found
 *   POST /api/v1/public/sites/{host}/orders/track {token} -> 200 {order} | 404 order_not_found (secure hosts only, offline shops too)
 * Control: POST /__mock/order-link {reference, token?, expired?} -> {token}; /__mock/order also takes {stage}
 *
 * Buyer sign-in (the API table of the shop plan, slice D; off for every shop until /__mock/sign-in). Secure hosts only, offline shops too.
 * secure-host then answers `signIn {enabled, required}` and checkout config `account_url`; `POST checkout` takes `X-Luran-Session`.
 *   POST .../account/link {email} -> 202 | POST .../account/link/peek {token} -> 200 {email} | POST .../account/link/consume {token} -> 200 {session, expires_at}
 *   GET|PUT .../account | POST .../account/sign-out {everywhere} -> 204 | POST .../account/delete {} -> 204     (X-Luran-Session)
 * Control: POST /__mock/sign-in {slug, enabled, required}, GET /__mock/mail -> [{slug, email, token}] (what would have been emailed),
 * POST /__mock/expire-link {token}, POST /__mock/revoke-sessions {}
 * Control: POST /__mock/payments {slug, mode: "ok"|"not_configured"|"test_mode"}, POST /__mock/order {reference, status},
 * POST /__mock/idempotency {inProgressOnce:true} (the next keyed checkout answers 409 checkout_in_progress once; Idempotency-Key as in the guide),
 * GET /__mock/orders (what checkouts stored; buyer data included, it is a mock), POST /__mock/reset-orders,
 * POST /__mock/shop {slug, delivery_zones?, pickup_enabled?, codes?: [{code, kind, value, max_uses?, active?, ends_at?}]} (replaces all three)
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { signStartedAt } from "./started-at";
import { isIP } from "node:net";
import { randomBytes } from "node:crypto";
import path from "node:path";

type State = "published" | "unpublished" | "suspended_abuse" | "suspended_paused" | "down";
/** `startedAt`: how the mock treats the signed "form shown" time, like the API's SITE_FORM_STARTED_AT_MODE (default monitor). */
export type MockOptions = { port?: number; host?: string; key?: string; sitesDir?: string; boundDir?: string; bundlesDir?: string; partsHash?: string | null; widget?: { tenantId: string; publicKey: string } | null; domain?: string; startedAt?: "monitor" | "enforce" };

const SCENARIOS: Record<string, State> = {
  "unpublished-demo": "unpublished",
  "suspended-abuse-demo": "suspended_abuse",
  "suspended-paused-demo": "suspended_paused",
  "down-demo": "down",
};

const emptyBound = () => ({
  offerings: [],
  reviews: { summary: null, items: [] },
  hours: null,
  contact: { whatsapp: null, phone: null, email: null, address: null, geo: null, social: [] },
  collections: [],
});

export function createMockApi(opts: MockOptions = {}): { server: Server; stats: Record<string, number>; listen: () => Promise<number> } {
  const key = opts.key ?? process.env.MOCK_RENDERER_KEY ?? "mock-renderer-key";
  const sitesDir = opts.sitesDir ?? path.join(process.cwd(), "sites");
  const boundDir = opts.boundDir ?? path.join(process.cwd(), "fixtures", "bound");
  const bundlesDir = opts.bundlesDir ?? path.join(process.cwd(), "fixtures", "bundles", "valid");
  const domain = (opts.domain ?? process.env.SITES_DOMAIN ?? "localhost").toLowerCase();
  const startedMode = opts.startedAt ?? (process.env.MOCK_STARTED_AT === "enforce" ? "enforce" : "monitor");
  const signHmacOk = (raw: string, siteId: string, formKey: string, epoch: number) => signStartedAt(key, siteId, formKey, epoch) === raw;
  const states = new Map<string, State>();
  const versions = new Map<string, number>();
  const stats: Record<string, number> = { byHost: 0, hosts: 0, versions: 0, entries: 0 };
  const limits = new Map<string, number[]>();
  const seen = new Set<string>();
  type Priced = { discount_code: string | null; discount_minor: number; delivery_name: string | null; delivery_fee_minor: number };
  type MockOrder = Priced & { stage?: string | null; stage_updated_at?: string | null; reference: string; host: string; slug: string; status: string; currency: string; amount_minor: number; items: { name: string; qty: number; unit_amount_minor: number; line_amount_minor: number; offering_id: string }[]; buyer: Record<string, string>; created_at: string; paid_at: string | null };
  type Zone = { id: string; name: string; fee_minor: number };
  type Code = { code: string; kind: "percent" | "fixed"; value: number; max_uses?: number; active?: boolean; ends_at?: string };
  const shops = new Map<string, { zones: Zone[]; pickup: boolean; codes: Code[]; unavailable?: boolean }>();
  const shopOf = (slug: string) => shops.get(slug) ?? { zones: [], pickup: false, codes: [] };
  const quoteHits = new Map<string, number[]>();
  const orders = new Map<string, MockOrder>();
  const links = new Map<string, { reference: string; expired: boolean }>(); // tracking token -> order (the API keeps only a hash)
  const payments = new Map<string, "ok" | "not_configured" | "test_mode">();
  const idem = new Map<string, { sig: string; reference: string }>(); // `${slug}|${ip}|${key}`
  let inProgressOnce = false;
  // Buyer sign-in. The real API keeps only hashes of links and sessions, and counts more limits than this.
  type SignIn = { enabled: boolean; required: boolean };
  type Who = { slug: string; email: string };
  type Account = { name: string | null; phone: string | null; addresses: string[] };
  const signIns = new Map<string, SignIn>();
  const mail: (Who & { token: string })[] = [];
  const loginLinks = new Map<string, Who & { dead: boolean }>();
  const sessions = new Map<string, Who>();
  const accounts = new Map<string, Account>(); // `${slug}|${email}`
  const signInOf = (slug: string): SignIn => signIns.get(slug) ?? { enabled: false, required: false };
  /** ASCII letters lowered only, as the API does. */
  const emailKey = (email: string) => email.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
  const sessionOf = (req: IncomingMessage, slug: string) => {
    const who = sessions.get(String(req.headers["x-luran-session"] ?? ""));
    return who && who.slug === slug ? who : null;
  };
  const payHits = new Map<string, number[]>();
  const entries: { slug: string; key: string; fields: Record<string, unknown>; ip: string; host: string; page: string; at: string }[] = [];

  const slugOf = (host: string) => (host === "secure.com.ng" ? "store-fashion" : host.endsWith(`.${domain}`) && !host.slice(0, -domain.length - 1).includes(".") ? host.slice(0, -domain.length - 1) : null);
  // The two secure shapes: `<slug>--secure.<domain>`, and `secure.` in front of the custom domains the mock knows.
  const CUSTOM_SECURE: Record<string, { slug: string; publicHost: string }> = {
    "secure.moved-demo.example": { slug: "moved-demo", publicHost: "www.moved-demo.example" },
    "secure.secure.com.ng": { slug: "store-fashion", publicHost: "secure.com.ng" },
  };
  const secureSlugOf = (host: string) => CUSTOM_SECURE[host]?.slug ?? slugOf(host)?.match(/^(.+)--secure$/)?.[1] ?? null;
  type CartLine = { name: string; qty: number; unit: number; currency: string };
  /** The API's cart rules: the lines by offering id, or the refusal. */
  const cartLines = (slug: string, wanted: { offering_id?: unknown; qty?: unknown }[]): Map<string, CartLine> | { code: string; message: string } => {
    if (!wanted.length) return { code: "empty_cart", message: "Your cart is empty." };
    if (wanted.length > 40) return { code: "too_many_items", message: "Too many items." };
    const catalogue = (readBound(slug).offerings ?? []) as { id: string; name: string; price: { amount: number; currency: string } | null; available: boolean }[];
    const lines = new Map<string, CartLine>();
    for (const w of wanted) {
      if (typeof w.qty !== "number" || !Number.isInteger(w.qty) || w.qty < 1 || w.qty > 50) return { code: "invalid_quantity", message: "Each item needs a quantity from 1 to 50." };
      const o = catalogue.find((c) => c.id === w.offering_id);
      if (!o) return { code: "unknown_offering", message: "One of the items is not available." };
      if (!o.available) return { code: "offering_unavailable", message: `${o.name} is not available right now.` };
      if (!o.price) return { code: "not_purchasable", message: "This item has no firm price." };
      const have = lines.get(o.id);
      lines.set(o.id, { name: o.name, qty: Math.min(50, (have?.qty ?? 0) + w.qty), unit: Math.round(o.price.amount * 100), currency: o.price.currency });
    }
    if (new Set([...lines.values()].map((l) => l.currency)).size > 1) return { code: "mixed_currency", message: "A cart can only be paid in one currency." };
    return lines;
  };
  const listed = (lines: Map<string, CartLine>) => [...lines.entries()].map(([offering_id, l]) => ({ offering_id, name: l.name, qty: l.qty, unit_amount_minor: l.unit, line_amount_minor: l.unit * l.qty }));

  /** total = items - discount + delivery. An order waiting to be paid holds one use of its code. */
  const figures = (slug: string, items: number, delivery: unknown, code: unknown) => {
    const shop = shopOf(slug);
    const zone = shop.zones.find((z) => z.id === delivery) ?? null;
    const chosen = zone ? zone.id : delivery === "pickup" && shop.pickup ? "pickup" : null;
    const typed = typeof code === "string" ? code.trim().toUpperCase() : "";
    const found = shop.codes.find((c) => c.code === typed);
    const used = [...orders.values()].filter((o) => o.slug === slug && o.discount_code === typed && (o.status === "pending" || o.status === "paid")).length;
    const ok = found && found.active !== false && (!found.ends_at || Date.parse(found.ends_at) > Date.now()) && used < (found.max_uses ?? 1);
    const discount = !ok ? 0 : found.kind === "percent" ? Math.floor((items * found.value) / 100) : Math.min(found.value, items);
    const fee = zone?.fee_minor ?? 0;
    return {
      shop,
      chosen,
      code: ok ? typed : null,
      badCode: typed !== "" && !ok,
      discount,
      fee,
      name: zone?.name ?? (chosen === "pickup" ? "Pickup" : null),
      total: items - discount + fee,
    };
  };
  const BAD_CODE = "That code is not valid or has ended.";
  /** What the tracking page and the account page may see of an order: no field of the buyer. */
  const trackingView = (o: MockOrder) => ({ reference: o.reference, status: o.status, stage: o.stage ?? null, stage_updated_at: o.stage_updated_at ?? null, paid_at: o.paid_at, currency: o.currency, amount_minor: o.amount_minor, discount_minor: o.discount_minor, delivery_name: o.delivery_name, delivery_fee_minor: o.delivery_fee_minor, items: o.items.map((i) => ({ name: i.name, qty: i.qty, unit_amount_minor: i.unit_amount_minor, line_amount_minor: i.line_amount_minor })) });

  const readSite = (slug: string) => {
    if (!/^[a-z0-9-]{1,40}$/.test(slug)) return null;
    for (const dir of [sitesDir, path.join(path.dirname(boundDir), "mock-sites")]) {
      const f = path.join(dir, `${slug}.json`);
      if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
    }
    return null;
  };
  const readBundle = (slug: string) => {
    if (!/^[a-z0-9-]{1,40}$/.test(slug)) return null;
    const f = path.join(bundlesDir, `${slug}.json`);
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).bundle as unknown) : null;
  };
  const readBound = (slug: string) => {
    const f = path.join(boundDir, `${slug}.json`);
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : emptyBound();
  };

  const send = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", ...extra });
    res.end(text);
  };
  const error = (res: ServerResponse, status: number, code: string, message: string, extra: Record<string, string> = {}, details?: unknown) =>
    send(res, status, { error: { code, message, ...(details ? { details } : {}) } }, extra);

  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let n = 0;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        n += c.length;
        if (n > 16 * 1024) reject(new Error("too large"));
        chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    });

  function envelope(slug: string, host: string) {
    const site = readSite(slug);
    const bundle = site ? null : readBundle(slug);
    if (!site && !bundle) return null;
    const st = states.get(slug) ?? SCENARIOS[slug] ?? "published";
    const v = versions.get(slug) ?? 1;
    const published = st === "published";
    const suspended = st === "suspended_abuse" || st === "suspended_paused";
    const bound = published ? readBound(slug) : null;
    const hash = Buffer.from(JSON.stringify(bound ?? {})).toString("base64").slice(0, 6).replace(/[^a-z0-9]/gi, "x");
    return {
      state: suspended ? "suspended" : published ? "published" : "unpublished",
      siteId: `site_${slug}`,
      versionId: `ver_${slug}_${v}`,
      etag: `"v-${slug}-${v}-${hash}"`,
      schemaVersion: 1,
      host,
      primaryHost: slug === "moved-demo" ? `www.moved-demo.example` : host,
      publishedAt: published ? "2026-12-18T10:15:00Z" : null,
      suspended,
      suspension: suspended ? { reason: st === "suspended_abuse" ? "abuse" : "owner_paused", since: "2026-12-17T08:00:00Z" } : null,
      plan: { poweredByRequired: false },
      spec: published ? (site ?? null) : null,
      ...(bundle ? { bundle: published ? bundle : null, partsHash: published ? (opts.partsHash ?? null) : null, widget: published ? (opts.widget ?? null) : null } : {}),
      bound,
    };
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://mock");
      const p = url.pathname;
      if (p.startsWith("/__mock/")) {
        if (p === "/__mock/stats") return send(res, 200, stats);
        if (p === "/__mock/entries") return send(res, 200, entries);
        if (p === "/__mock/orders") return send(res, 200, [...orders.values()]);
        if (p === "/__mock/mail") return send(res, 200, mail);
        if (p === "/__mock/reset-orders") {
          orders.clear();
          links.clear();
          payHits.clear();
          idem.clear();
          quoteHits.clear();
          inProgressOnce = false;
          signIns.clear();
          mail.length = 0;
          loginLinks.clear();
          sessions.clear();
          accounts.clear();
          return send(res, 200, { ok: true });
        }
        if (p === "/__mock/reset-limits") {
          limits.clear();
          return send(res, 200, { ok: true });
        }
        if (p === "/__mock/reset-entries") {
          entries.length = 0;
          return send(res, 200, { ok: true });
        }
        const b = JSON.parse((await readBody(req)) || "{}");
        if (p === "/__mock/state") states.set(b.slug, b.state);
        if (p === "/__mock/payments") payments.set(b.slug, b.mode);
        if (p === "/__mock/idempotency") inProgressOnce = b.inProgressOnce === true;
        if (p === "/__mock/order") {
          const o = orders.get(b.reference);
          if (o) {
            o.status = b.status;
            o.paid_at = b.status === "paid" ? new Date().toISOString() : null;
            o.stage = b.status === "paid" ? (b.stage ?? "received") : null;
            o.stage_updated_at = o.stage ? new Date().toISOString() : null;
          }
        }
        if (p === "/__mock/order-link") {
          const token = typeof b.token === "string" ? b.token : randomBytes(32).toString("base64url");
          links.set(token, { reference: b.reference, expired: b.expired === true });
          return send(res, 200, { token });
        }
        if (p === "/__mock/shop") shops.set(b.slug, { zones: b.delivery_zones ?? [], pickup: b.pickup_enabled === true, codes: b.codes ?? [], unavailable: b.delivery_unavailable === true });
        if (p === "/__mock/sign-in") signIns.set(b.slug, { enabled: b.enabled === true, required: b.required === true });
        if (p === "/__mock/expire-link") {
          const link = loginLinks.get(b.token);
          if (link) link.dead = true;
        }
        if (p === "/__mock/revoke-sessions") sessions.clear();
        if (p === "/__mock/bump") versions.set(b.slug, (versions.get(b.slug) ?? 1) + 1);
        return send(res, 200, { ok: true });
      }
      if (!p.startsWith("/api/v1/public/")) return error(res, 404, "not_found", "Unknown route.");
      if (req.headers["x-renderer-key"] !== key) return error(res, 401, "unauthorized", "Missing or invalid renderer key.");
      const rest = p.slice("/api/v1/public/".length);

      if (rest === "sites/by-host" && req.method === "GET") {
        stats.byHost++;
        const host = (url.searchParams.get("host") ?? "").toLowerCase();
        if (!/^[a-z0-9.-]{1,253}$/.test(host)) return error(res, 400, "invalid_host", "The host is missing or not a valid hostname.");
        const slug = slugOf(host);
        if (slug && (states.get(slug) ?? SCENARIOS[slug]) === "down") return error(res, 500, "internal_error", "Something went wrong.");
        const body = slug ? envelope(slug, host) : null;
        if (!body) return error(res, 404, "site_not_found", "No site is mapped to this host.");
        if (req.headers["if-none-match"] === body.etag) {
          res.writeHead(304, { etag: body.etag });
          return res.end();
        }
        return send(res, 200, body, { etag: body.etag, "cache-control": "no-cache", vary: "X-Renderer-Key" });
      }

      if (rest === "sites/secure-host" && req.method === "GET") {
        const host = (url.searchParams.get("host") ?? "").toLowerCase();
        const slug = secureSlugOf(host);
        if (slug && (states.get(slug) ?? SCENARIOS[slug]) === "down") return error(res, 500, "internal_error", "Something went wrong.");
        const body = slug ? envelope(slug, host) : null;
        if (!slug || !body) return error(res, 404, "site_not_found", "No site is mapped to this host.");
        const publicHost = CUSTOM_SECURE[host]?.publicHost ?? (slug === "moved-demo" ? "www.moved-demo.example" : `${slug}.${domain}`);
        return send(res, 200, { siteId: body.siteId, publicHost, state: body.state === "published" ? "published" : "offline", signIn: signInOf(slug) }, { "cache-control": "no-store" });
      }

      let m = rest.match(/^sites\/([^/]+)\/hosts$/);
      if (m && req.method === "GET") {
        stats.hosts++;
        const slug = m[1].replace(/^site_/, "");
        if (!readSite(slug) && !readBundle(slug)) return error(res, 404, "site_not_found", "No such site.");
        const h = `${slug}.${domain}`;
        return send(res, 200, { siteId: m[1], hosts: [h], primaryHost: slug === "moved-demo" ? "www.moved-demo.example" : h });
      }

      m = rest.match(/^sites\/([^/]+)\/versions\/([^/]+)$/);
      if (m && req.method === "GET") {
        stats.versions++;
        const slug = m[1].replace(/^site_/, "");
        const site = readSite(slug);
        const bundle = site ? null : readBundle(slug);
        if (!site && !bundle) return error(res, 404, "version_not_found", "No such version.");
        const host = `${slug}.${domain}`;
        const e = { ...envelope(slug, host)!, state: "draft", versionId: m[2], spec: site ?? null, ...(bundle ? { bundle, partsHash: opts.partsHash ?? null } : {}), bound: readBound(slug) };
        return send(res, 200, e);
      }

      m = rest.match(/^sites\/([^/]+)\/collections\/([^/]+)\/entries$/);
      if (m && req.method === "POST") {
        stats.entries++;
        const slug = m[1].replace(/^site_/, "");
        // Order of checks follows the real endpoint (luranai-api site_public.py): body type, headers, site, host, form.
        const ct = req.headers["content-type"] ?? "";
        if (!ct.startsWith("application/json")) return error(res, 415, "unsupported_media_type", "Send application/json.");
        let raw: string;
        try {
          raw = await readBody(req);
        } catch {
          return error(res, 413, "payload_too_large", "Body too large.");
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw);
        } catch {
          return error(res, 422, "validation_failed", "Please check the highlighted fields.", {}, { fields: { body: "invalid_json" } });
        }
        const ip = String(req.headers["x-luran-client-ip"] ?? "").trim();
        if (!isIP(ip)) return error(res, 400, "invalid_request", "X-Luran-Client-Ip must be the visitor's IP address.");
        const hostH = String(req.headers["x-luran-host"] ?? "").trim().toLowerCase();
        if (!/^[a-z0-9.-]{1,253}$/.test(hostH)) return error(res, 400, "invalid_request", "X-Luran-Host must be the site's host.");
        const st = states.get(slug) ?? SCENARIOS[slug] ?? "published";
        if ((!readSite(slug) && !readBundle(slug)) || st !== "published" || hostH !== `${slug}.${domain}`) return error(res, 404, "site_not_found", "No site is mapped to this host.");
        const col = (readBound(slug).collections as { key: string; successMessage: string; fields: { name: string; type: string; required: boolean; maxLength?: number; choices?: string[] }[] }[]).find((c) => c.key === m![2]);
        if (!col) return error(res, 404, "collection_not_found", "That form does not exist on this site.");
        const allowed = new Set(["fields", "hp", "startedAt", "page", "turnstileToken"]);
        const extra = Object.keys(body).filter((k) => !allowed.has(k));
        if (extra.length) return error(res, 422, "validation_failed", "Please check the highlighted fields.", {}, { fields: Object.fromEntries(extra.map((k) => [k, "unknown_field"])) });
        const f = (body.fields && typeof body.fields === "object" ? body.fields : {}) as Record<string, unknown>;
        const problems: Record<string, string> = {};
        for (const k of Object.keys(f)) if (!col.fields.some((x) => x.name === k)) problems[k] = "unknown_field";
        for (const fd of col.fields) {
          const v = f[fd.name];
          if (fd.type === "checkbox") {
            if (v !== undefined && typeof v !== "boolean") problems[fd.name] = "invalid_choice";
            else if (fd.required && v !== true) problems[fd.name] = "required";
            continue;
          }
          if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
            if (fd.required) problems[fd.name] = "required";
            continue;
          }
          const t = String(v).trim();
          if (t.length > (fd.maxLength ?? 5000)) problems[fd.name] = "too_long";
          else if (fd.type === "email" && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(t)) problems[fd.name] = "invalid_email";
          else if (fd.type === "phone" && !(/^[+0-9 ()\-.]+$/.test(t) && t.replace(/\D/g, "").length >= 7 && t.replace(/\D/g, "").length <= 15)) problems[fd.name] = "invalid_phone";
          else if (fd.type === "select" && !fd.choices?.includes(t)) problems[fd.name] = "invalid_choice";
          else if (fd.type === "date" && Number.isNaN(Date.parse(t))) problems[fd.name] = "invalid_date";
          else if (fd.type === "number" && !Number.isFinite(Number(t))) problems[fd.name] = "invalid_number";
        }
        if (Object.keys(problems).length) return error(res, 422, "validation_failed", "Please check the highlighted fields.", {}, { fields: problems });
        const accepted = { status: "received", message: col.successMessage };
        // Spam signals look accepted and store nothing.
        // Like the API (docs/public-api.md section 4): a validly signed time is trusted (under 2 s ago is a bot); in
        // `enforce` mode only a valid, fresh (under 24 h), old-enough signed time is a person; in `monitor` mode anything
        // else keeps the old advisory rule on a readable ISO time. Every drop answers exactly like a stored entry.
        const sa = typeof body.startedAt === "string" ? body.startedAt : "";
        const signedShape = /^(\d{9,11})\.[A-Za-z0-9_-]{22}$/.exec(sa);
        let verdict: "ok" | "too_fast" | "bad" | "unsigned" = "unsigned";
        if (signedShape) {
          const epoch = Number(signedShape[1]);
          const age = Math.floor(Date.now() / 1000) - epoch;
          if (signHmacOk(sa, m[1], m[2], epoch)) verdict = age < -30 || age > 7_200 ? "bad" : age < 2 ? "too_fast" : "ok";
          else verdict = "bad";
        }
        const started = verdict === "unsigned" ? Date.parse(sa) : NaN;
        const dropped = verdict === "too_fast" || (startedMode === "enforce" ? verdict !== "ok" : verdict === "unsigned" && Number.isFinite(started) && Date.now() - started < 2000);
        // 5 a minute per visitor per site. Like the API, a dropped (spam-looking) entry counts against the visitor too.
        const bucket = `${slug}|${ip}`;
        const now = Date.now();
        const hits = (limits.get(bucket) ?? []).filter((t) => now - t < 60_000);
        if (hits.length >= 5) return error(res, 429, "rate_limited", "Too many submissions. Try again in a few minutes.", { "retry-after": "60" }, { retryAfterSeconds: 60 });
        hits.push(now);
        limits.set(bucket, hits);
        if (body.hp || dropped) return send(res, 202, accepted);
        const idem = String(req.headers["idempotency-key"] ?? "");
        const dedupe = idem ? `${slug}|${m[2]}|${idem}` : "";
        if (!dedupe || !seen.has(dedupe)) {
          if (dedupe) seen.add(dedupe);
          entries.push({ slug, key: m[2], fields: f, ip, host: hostH, page: typeof body.page === "string" ? body.page : "", at: new Date().toISOString() });
        }
        return send(res, 202, accepted);
      }
      m = rest.match(/^sites\/([^/]+)\/account(\/link|\/link\/peek|\/link\/consume|\/sign-out|\/delete)?$/);
      if (m) {
        const path_ = m[2] ?? "";
        const slug = secureSlugOf(decodeURIComponent(m[1]).toLowerCase()); // secure hosts only
        const ip = String(req.headers["x-luran-client-ip"] ?? "").trim();
        if (!isIP(ip)) return error(res, 400, "invalid_request", "X-Luran-Client-Ip must be the visitor's IP address.");
        if (!slug || (!readSite(slug) && !readBundle(slug))) return error(res, 404, "site_not_found", "No site is mapped to this host."); // published or not
        if (!signInOf(slug).enabled) return error(res, 404, "sign_in_unavailable", "Sign-in is not available for this shop.");
        const noStore = { "cache-control": "no-store" };
        const none = () => {
          res.writeHead(204, noStore);
          res.end();
        };
        if (path_ === "" ? req.method !== "GET" && req.method !== "PUT" : req.method !== "POST") return error(res, 405, "method_not_allowed", "Method not allowed.");
        let body: Record<string, unknown> = {};
        if (req.method !== "GET") {
          if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return error(res, 415, "unsupported_media_type", "Send application/json.");
          try {
            body = JSON.parse(await readBody(req)) as Record<string, unknown>;
          } catch {
            return error(res, 422, "invalid_json", "The request body is not valid JSON.");
          }
        }
        if (path_ === "/link") {
          const email = typeof body.email === "string" ? emailKey(body.email) : "";
          if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(email) || email.length > 254) return error(res, 422, "validation_failed", "Please check the highlighted fields.", {}, { fields: { email: "invalid" } });
          if (mail.filter((x) => x.slug === slug && x.email === email).length < 3) {
            const token = randomBytes(32).toString("base64url");
            mail.push({ slug, email, token });
            loginLinks.set(token, { slug, email, dead: false });
          }
          return send(res, 202, { ok: true }, noStore);
        }
        if (path_ === "/link/peek" || path_ === "/link/consume") {
          const token = typeof body.token === "string" ? body.token : "";
          const link = loginLinks.get(token);
          if (!link || link.dead || link.slug !== slug) return error(res, 404, "link_invalid", "This link is no longer valid."); // one body for every reason
          if (path_ === "/link/peek") return send(res, 200, { email: link.email }, noStore);
          for (const other of loginLinks.values()) if (other.slug === slug && other.email === link.email) other.dead = true;
          sessions.delete(String(req.headers["x-luran-session"] ?? ""));
          if (!accounts.has(`${slug}|${link.email}`)) accounts.set(`${slug}|${link.email}`, { name: null, phone: null, addresses: [] });
          const session = randomBytes(32).toString("base64url");
          sessions.set(session, { slug, email: link.email });
          return send(res, 200, { session, expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString() }, noStore);
        }
        const who = sessionOf(req, slug);
        if (!who) return error(res, 401, "session_expired", "Your sign-in has ended.");
        const key_ = `${who.slug}|${who.email}`;
        const mine = () => [...sessions.entries()].filter(([, v]) => v.slug === who.slug && v.email === who.email);
        if (path_ === "/sign-out") {
          if (body.everywhere === true) for (const [t] of mine()) sessions.delete(t);
          else sessions.delete(String(req.headers["x-luran-session"]));
          return none();
        }
        if (path_ === "/delete") {
          for (const [t] of mine()) sessions.delete(t);
          for (const link of loginLinks.values()) if (link.slug === slug && link.email === who.email) link.dead = true;
          accounts.delete(key_);
          return none();
        }
        if (req.method === "PUT") {
          const bad: Record<string, string> = {};
          const text = (v: unknown, k: string, max: number) => {
            if (v === null || v === undefined) return null;
            if (typeof v !== "string" || Array.from(v).length > max) bad[k] = "too_long";
            return typeof v === "string" && v.trim() ? v.trim() : null;
          };
          const name = text(body.name, "name", 120);
          const phone = text(body.phone, "phone", 40);
          const list = Array.isArray(body.addresses) ? body.addresses : [];
          if (list.length > 5 || list.some((a) => typeof a !== "string" || Array.from(a).length > 500)) bad.addresses = "too_long";
          if (Object.keys(bad).length) return error(res, 422, "validation_failed", "Please check the highlighted fields.", {}, { fields: bad });
          accounts.set(key_, { name, phone, addresses: list as string[] });
        }
        const seenOrders = [...orders.values()]
          .filter((o) => o.slug === slug && o.status === "paid" && emailKey(o.buyer.email ?? "") === who.email)
          .reverse()
          .slice(0, 50)
          .map((o) => ({ ...trackingView(o), test: o.host.endsWith(`.${domain}`) }));
        return send(res, 200, { account: { email: who.email, ...accounts.get(key_)! }, orders: seenOrders }, noStore);
      }

      m = rest.match(/^sites\/([^/]+)\/checkout(\/return|\/config|\/quote)?$/);
      if (m) {
        const host = decodeURIComponent(m[1]).toLowerCase();
        const slug = secureSlugOf(host) ?? (m[2] && m[2] !== "/quote" ? slugOf(host) : null); // a new checkout and its quote: secure hosts only
        const ip = String(req.headers["x-luran-client-ip"] ?? "").trim();
        if (!isIP(ip)) return error(res, 400, "invalid_request", "X-Luran-Client-Ip must be the visitor's IP address.");
        const st = slug ? (states.get(slug) ?? SCENARIOS[slug] ?? "published") : null;
        if (!slug || st !== "published" || (!readSite(slug) && !readBundle(slug))) return error(res, 404, "site_not_found", "No site is mapped to this host.");
        if (m[2] === "/config") {
          if (req.method !== "GET") return error(res, 405, "method_not_allowed", "Use GET.");
          const on = (payments.get(slug) ?? "ok") === "ok";
          const account_url = on && signInOf(slug).enabled ? `https://${slug}--secure.${domain}/_luran/account` : null;
          return send(res, 200, { enabled: on, currency: on ? "NGN" : null, mode_ok: on, checkout_url: on ? `https://${slug}--secure.${domain}/_luran/checkout` : null, account_url }, { "cache-control": "public, max-age=60" });
        }
        if (m[2] === "/return") {
          if (req.method !== "GET") return error(res, 405, "method_not_allowed", "Use GET.");
          const o = orders.get(url.searchParams.get("reference") ?? "");
          if (!o || o.slug !== slug) return error(res, 404, "order_not_found", "No order with that reference."); // either host of the site
          // The guide's body, buyer_name and all (the renderer must drop it).
          return send(res, 200, { order: { reference: o.reference, status: o.status, currency: o.currency, amount_minor: o.amount_minor, items: o.items.map((i) => ({ name: i.name, qty: i.qty, unit_amount_minor: i.unit_amount_minor, line_amount_minor: i.line_amount_minor })), discount_minor: o.discount_minor, delivery_name: o.delivery_name, delivery_fee_minor: o.delivery_fee_minor, buyer_name: o.buyer.name, created_at: o.created_at, paid_at: o.paid_at } }, { "cache-control": "no-store" });
        }
        if (req.method !== "POST") return error(res, 405, "method_not_allowed", "Use POST.");
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return error(res, 415, "unsupported_media_type", "Send application/json.");
        let body: { items?: { offering_id?: unknown; qty?: unknown; currency?: unknown }[]; buyer?: Record<string, unknown>; expected_total_minor?: unknown; expected_currency?: unknown; delivery?: unknown; discount_code?: unknown };
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return error(res, 422, "invalid_json", "The request body is not valid JSON.");
        }
        const mode = payments.get(slug) ?? "ok";
        const quoting = m[2] === "/quote"; // only a checkout asks whether the shop can be paid
        if (!quoting && mode === "not_configured") return error(res, 409, "payments_not_configured", "This shop has not connected a payment account yet, so it cannot take payments online. Please contact the shop to order.");
        if (!quoting && mode === "test_mode") return error(res, 409, "payments_test_mode", "This shop is not taking real payments yet.");
        const now = Date.now();
        const store = quoting ? quoteHits : payHits;
        const hits = (store.get(`${slug}|${ip}`) ?? []).filter((t) => now - t < 60_000);
        if (hits.length >= (quoting ? 30 : 6)) return error(res, 429, "rate_limited", "Too many attempts. Try again in a minute.", { "retry-after": "60" }, { retryAfterSeconds: 60 });
        hits.push(now);
        store.set(`${slug}|${ip}`, hits);
        const lines = cartLines(slug, Array.isArray(body.items) ? body.items : []);
        if (!(lines instanceof Map)) return error(res, 422, lines.code, lines.message);
        const items = listed(lines);
        const itemsMinor = items.reduce((n, i) => n + i.line_amount_minor, 0);
        const currency = [...lines.values()][0].currency;
        const price = figures(slug, itemsMinor, body.delivery, body.discount_code);
        if (quoting) {
          return send(res, 200, {
            currency,
            items_minor: itemsMinor,
            discount_minor: price.discount,
            delivery_minor: price.fee,
            total_minor: price.total,
            lines: items.map((i) => ({ name: i.name, qty: i.qty, unit_amount_minor: i.unit_amount_minor, line_amount_minor: i.line_amount_minor })),
            delivery_options: price.shop.zones,
            pickup_enabled: price.shop.pickup,
            delivery_unavailable: price.shop.unavailable === true,
            delivery: price.chosen,
            discount: price.code,
            discount_error: price.badCode ? BAD_CODE : null,
          }, { "cache-control": "no-store" });
        }
        // Sign-in, checked before a replay: a session that does not resolve, or none on a shop that requires one, starts nothing.
        const held = req.headers["x-luran-session"] !== undefined;
        const who = signInOf(slug).enabled ? sessionOf(req, slug) : null;
        if (signInOf(slug).enabled && held && !who) return error(res, 401, "session_expired", "Your sign-in has ended.");
        if (signInOf(slug).enabled && !who && signInOf(slug).required) return error(res, 401, "sign_in_required", "Sign in to order from this shop.");
        if (who) body.buyer = { ...(body.buyer ?? {}), email: who.email };
        // Idempotency-Key (guide 4a): optional; the same key from the same visitor on the same site and cart replays the same order.
        const rawKey = req.headers["idempotency-key"];
        const idemKey = typeof rawKey === "string" ? rawKey : "";
        if (rawKey !== undefined && !/^[A-Za-z0-9\-_.:]{8,100}$/.test(idemKey)) return error(res, 422, "invalid_idempotency_key", "The Idempotency-Key is not valid.");
        const sig = JSON.stringify([[...lines.entries()].map(([id, l]) => [id, l.qty]).sort(), body.delivery ?? null, body.discount_code ?? null]);
        const seen = idemKey ? idem.get(`${slug}|${ip}|${idemKey}`) : undefined;
        if (seen && seen.sig !== sig) return error(res, 422, "idempotency_key_reused", "That Idempotency-Key was used for a different cart.");
        if (idemKey && inProgressOnce) {
          inProgressOnce = false;
          return error(res, 409, "checkout_in_progress", "The first request is still being processed.", { "retry-after": "2" });
        }
        if (seen) return send(res, 201, { authorization_url: `https://checkout.paystack.com/${seen.reference.slice(-8)}`, reference: seen.reference }, { "cache-control": "no-store", "idempotent-replayed": "true" });
        const by = body.buyer ?? {};
        const bad: Record<string, string> = {};
        const text = (k: string, max: number, req_: boolean) => {
          const v = typeof by[k] === "string" ? (by[k] as string).trim() : "";
          if (!v) return void (req_ && (bad[k] = "required"));
          if (Array.from(v).length > max) bad[k] = "too_long";
        };
        text("name", 120, true);
        text("address", 500, false);
        text("note", 500, false);
        const phone = typeof by.phone === "string" ? by.phone.trim() : "";
        if (!phone) bad.phone = "required";
        else if (!/^[+0-9 ()\-.]+$/.test(phone) || phone.replace(/\D/g, "").length < 7 || phone.replace(/\D/g, "").length > 15) bad.phone = "invalid";
        const email = typeof by.email === "string" ? by.email.trim() : "";
        if (!email) bad.email = "required";
        else if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(email)) bad.email = "invalid";
        if (Object.keys(bad).length) return error(res, 422, "validation_failed", "Please check the highlighted fields.", {}, { fields: bad });
        if (price.shop.zones.length || price.shop.pickup) {
          if (!body.delivery) return error(res, 422, "delivery_required", "Choose delivery or pickup.");
          if (!price.chosen) return error(res, 422, "unknown_delivery", "That delivery choice is not available.");
          if (price.chosen !== "pickup" && !(typeof by.address === "string" && by.address.trim())) return error(res, 422, "validation_failed", "Please check the highlighted fields.", {}, { fields: { address: "required" } });
        }
        if (price.badCode) return error(res, 422, "invalid_discount_code", BAD_CODE);
        const total = price.total;
        if (total <= 0) return error(res, 422, "order_too_small", "This order is too small to pay for.");
        // Only a NEW order is checked: a replay (above) answers with the order already made.
        if (body.expected_total_minor !== undefined && body.expected_total_minor !== total) return error(res, 409, "price_changed", "The price of something in your cart changed. Check the new total, then pay.");
        if (typeof body.expected_currency === "string" && body.expected_currency.toUpperCase() !== currency) return error(res, 409, "price_changed", "The price of something in your cart changed. Check the new total, then pay.");
        const reference = `lo-${randomBytes(16).toString("hex")}`;
        orders.set(reference, { reference, host, slug, status: "pending", currency, amount_minor: total, items, discount_code: price.code, discount_minor: price.discount, delivery_name: price.name, delivery_fee_minor: price.fee, buyer: Object.fromEntries(Object.entries(by).filter(([, v]) => typeof v === "string")) as Record<string, string>, created_at: new Date().toISOString(), paid_at: null });
        if (idemKey) idem.set(`${slug}|${ip}|${idemKey}`, { sig, reference });
        return send(res, 201, { authorization_url: `https://checkout.paystack.com/${reference.slice(-8)}`, reference }, { "cache-control": "no-store" });
      }

      m = rest.match(/^sites\/([^/]+)\/orders\/track$/);
      if (m) {
        if (req.method !== "POST") return error(res, 405, "method_not_allowed", "Use POST.");
        const slug = secureSlugOf(decodeURIComponent(m[1]).toLowerCase()); // secure hosts only
        const ip = String(req.headers["x-luran-client-ip"] ?? "").trim();
        if (!isIP(ip)) return error(res, 400, "invalid_request", "X-Luran-Client-Ip must be the visitor's IP address.");
        if (!slug || (!readSite(slug) && !readBundle(slug))) return error(res, 404, "site_not_found", "No site is mapped to this host."); // published or not
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return error(res, 415, "unsupported_media_type", "Send application/json.");
        let token: unknown;
        try {
          token = (JSON.parse(await readBody(req)) as { token?: unknown }).token;
        } catch {
          return error(res, 422, "invalid_json", "The request body is not valid JSON.");
        }
        const link = typeof token === "string" ? links.get(token) : undefined;
        const o = link && !link.expired ? orders.get(link.reference) : undefined;
        if (!o || o.slug !== slug) return error(res, 404, "order_not_found", "No order for that link."); // one body for every reason
        return send(res, 200, { order: trackingView(o) }, { "cache-control": "no-store" });
      }

      return error(res, 404, "not_found", "Unknown route.");
    } catch (e) {
      return error(res, 500, "internal_error", (e as Error).message);
    }
  });

  return { server, stats, listen: () => new Promise((r) => server.listen(opts.port ?? 4010, opts.host ?? "127.0.0.1", () => r((server.address() as { port: number }).port))) };
}

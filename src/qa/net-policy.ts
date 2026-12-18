/**
 * Egress policy for everything the QA worker touches. The worker loads pages that tenants influence (image URLs,
 * links), so without this a tenant could aim the browser or the link prober at internal services (cloud metadata,
 * the VPC, localhost) and read the answer back through a screenshot or a status code.
 *
 * Rule: a request is allowed if its origin is the one being tested, or its host resolves ONLY to public addresses.
 * Private, loopback, link-local, CGNAT, multicast and metadata ranges are refused. DNS is checked at connect time for
 * the prober (pinned via `lookup`), and checked-then-cached for the browser; a rebinding race against the browser is a
 * residual risk, so production must ALSO deny the worker egress to private ranges at the network level
 * (see docs/qa/resource-report.md, "Deployment").
 */
import dns from "node:dns";
import net from "node:net";

/** Expands an IPv6 literal (with `::` and an optional dotted IPv4 tail) to 8 hextets, or null if malformed. */
export function ipv6Hextets(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, "");
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[1].split(".").map(Number);
    if (o.length !== 4 || o.some((n) => n > 255)) return null;
    s = s.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array(fill).fill("0"), ...tail].map((h) => parseInt(h, 16));
  return all.length === 8 && all.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? all : null;
}

const v4FromHextets = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/**
 * True when the address must not be requested. IPv4: private, loopback, link-local (incl. cloud metadata), CGNAT,
 * multicast/reserved. IPv6: ONLY global unicast (2000::/3) is allowed, minus teredo and documentation space; the IPv4
 * embedded in IPv4-mapped (::ffff:a.b.c.d, dotted or hex) and 6to4 (2002::/16) forms is checked as IPv4. Everything else
 * (loopback, unique-local, link-local, multicast, NAT64 64:ff9b::, IPv4-compatible ::a.b.c.d) is refused.
 */
export function isPrivateAddress(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (v === 6) {
    const h = ipv6Hextets(ip);
    if (!h) return true;
    if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return isPrivateAddress(v4FromHextets(h[6], h[7])); // ::ffff:a.b.c.d
    if (h[0] === 0x2002) return isPrivateAddress(v4FromHextets(h[1], h[2])); // 6to4
    if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0xdb8)) return true; // teredo, documentation
    return !(h[0] >= 0x2000 && h[0] <= 0x3fff);
  }
  return true; // not an IP: callers pass resolved addresses only
}

type Resolver = (hostname: string, options: dns.LookupAllOptions, cb: (err: NodeJS.ErrnoException | null, addrs: dns.LookupAddress[]) => void) => void;

/** `dns.lookup` replacement that refuses to connect to private addresses (pins the check to the socket's address). `resolve` is a test seam. */
export function makePublicOnlyLookup(resolve: Resolver = dns.lookup as unknown as Resolver): typeof dns.lookup {
  return ((hostname: string, options: unknown, cb: (...a: unknown[]) => void) => {
    const done = typeof options === "function" ? (options as (...a: unknown[]) => void) : cb;
    const opts = typeof options === "function" ? {} : (options as dns.LookupOptions);
    resolve(hostname, { ...opts, all: true }, (err, addrs) => {
      if (err) return done(err);
      const list = addrs as dns.LookupAddress[];
      if (!list.length || list.some((a) => isPrivateAddress(a.address))) return done(Object.assign(new Error(`blocked: ${hostname} resolves to a private address`), { code: "EBLOCKED" }));
      if ((opts as dns.LookupOptions).all) return done(null, list);
      done(null, list[0].address, list[0].family);
    });
  }) as typeof dns.lookup;
}

export const publicOnlyLookup = makePublicOnlyLookup();

export class NetPolicy {
  private cache = new Map<string, Promise<boolean>>();
  constructor(private readonly allowedOrigins: string[], private readonly resolve: Resolver = dns.lookup as unknown as Resolver) {}

  /** True if the worker may request this URL. */
  async allows(rawUrl: string): Promise<boolean> {
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      return false;
    }
    if (u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "about:") return true;
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false; // credentials in a URL are never needed and are a classic parser-confusion vector
    if (this.allowedOrigins.includes(u.origin)) return true;
    // the URL parser has already normalised decimal/octal/hex spellings of an IPv4 address and lower-cased the name
    const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (net.isIP(host)) return !isPrivateAddress(host);
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return false;
    let hit = this.cache.get(host);
    if (!hit) {
      hit = new Promise<boolean>((resolve) =>
        this.resolve(host, { all: true }, (err, addrs) => resolve(!err && addrs.length > 0 && addrs.every((a) => !isPrivateAddress(a.address)))),
      );
      this.cache.set(host, hit);
    }
    return hit;
  }
}

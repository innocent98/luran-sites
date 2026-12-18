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

export function isPrivateAddress(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 || // this-host, private, loopback, multicast/reserved
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // link-local incl. cloud metadata 169.254.169.254
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === "::" || x === "::1") return true;
    if (x.startsWith("::ffff:")) return isPrivateAddress(x.slice(7)); // IPv4-mapped
    return /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith("ff"); // unique-local, link-local, multicast
  }
  return true; // not an IP: callers pass resolved addresses only
}

/** `dns.lookup` replacement that refuses to connect to private addresses (pins the check to the socket's address). */
export const publicOnlyLookup: typeof dns.lookup = ((hostname: string, options: unknown, cb: (...a: unknown[]) => void) => {
  const done = typeof options === "function" ? (options as (...a: unknown[]) => void) : cb;
  const opts = typeof options === "function" ? {} : (options as dns.LookupOptions);
  dns.lookup(hostname, { ...opts, all: true }, (err, addrs) => {
    if (err) return done(err);
    const list = addrs as dns.LookupAddress[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) return done(Object.assign(new Error(`blocked: ${hostname} resolves to a private address`), { code: "EBLOCKED" }));
    if ((opts as dns.LookupOptions).all) return done(null, list);
    done(null, list[0].address, list[0].family);
  });
}) as typeof dns.lookup;

export class NetPolicy {
  private cache = new Map<string, Promise<boolean>>();
  constructor(private readonly allowedOrigins: string[]) {}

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
    if (this.allowedOrigins.includes(u.origin)) return true;
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host)) return !isPrivateAddress(host);
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return false;
    let hit = this.cache.get(host);
    if (!hit) {
      hit = new Promise<boolean>((resolve) =>
        dns.lookup(host, { all: true }, (err, addrs) => resolve(!err && addrs.length > 0 && addrs.every((a) => !isPrivateAddress(a.address)))),
      );
      this.cache.set(host, hit);
    }
    return hit;
  }
}

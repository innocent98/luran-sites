/**
 * Test harness of the secure pages (not imported by the app): the mock Luran API over a catalogue written for these tests, the
 * production-like environment, a record of every call the renderer makes to the API, and of everything it logs.
 */
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMockApi } from "@/api/mock-server";

export const SECURE = "store-fashion--secure.sites.test";
export const PUBLIC = "store-fashion.sites.test";
export const UUID_ITEM = "3f0c9a52-8f4e-4a57-9d6b-1c2e7a0b5d11";

export type ApiCall = { url: string; method: string; headers: Record<string, string>; body: string };

export async function startShop() {
  const dir = mkdtempSync(path.join(tmpdir(), "luran-secure-"));
  const boundDir = path.join(dir, "bound");
  mkdirSync(boundDir);
  cpSync(path.join(process.cwd(), "fixtures/mock-sites"), path.join(dir, "mock-sites"), { recursive: true }); // the offline sites
  const bound = JSON.parse(readFileSync(path.join(process.cwd(), "fixtures/bound/store-fashion.json"), "utf8"));
  const offering = (id: string, name: string, price: { amount: number; currency: string } | null) => ({ id, name, description: null, price, imageUrl: null, category: null, available: true, updatedAt: "2026-12-18T09:00:00Z" });
  bound.offerings.push(
    offering(UUID_ITEM, `<script>alert("x")</script> & 'cap'`, { amount: 2500, currency: "NGN" }),
    offering("off_quote", "Made to order", null),
    offering("off_dollar", "Dollar mug", { amount: 10, currency: "USD" }),
  );
  const boundFile = path.join(boundDir, "store-fashion.json");
  const asWritten = JSON.stringify(bound);
  writeFileSync(boundFile, asWritten);
  /** The owner changes a price: the next read of the catalogue, by the renderer or by the API, sees it. */
  const reprice = (id: string, amount: number) => {
    const now = JSON.parse(readFileSync(boundFile, "utf8"));
    now.offerings.find((o: { id: string }) => o.id === id).price.amount = amount;
    writeFileSync(boundFile, JSON.stringify(now));
  };

  const api = createMockApi({ port: 0, key: "k", domain: "sites.test", boundDir, partsHash: "0123456789ab" });
  const port = await api.listen();
  const base = `http://127.0.0.1:${port}`;
  Object.assign(process.env, { SITES_SOURCE: "api", LURAN_API_BASE: `${base}/api/v1`, RENDERER_KEY: "k", SITES_DOMAIN: "sites.test", NODE_ENV: "production", RENDERER_CLIENT_IP_HEADER: "x-real-ip" });
  delete process.env.SITES_INSECURE_ORIGIN;

  const calls: ApiCall[] = [];
  const logs: string[] = [];
  const realFetch = globalThis.fetch;
  /** Set to answer (or break) the next calls to the API's checkout without the mock. */
  const stub: { checkout: ((call: ApiCall) => Response) | null; quote: ((call: ApiCall) => Response) | null; track: ((call: ApiCall) => Response) | null; account: ((call: ApiCall) => Response | null) | null; beforeCheckout: (() => void) | null } = { checkout: null, quote: null, track: null, account: null, beforeCheckout: null };
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const call: ApiCall = { url: String(input), method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers)), body: typeof init?.body === "string" ? init.body : "" };
    calls.push(call);
    if (stub.checkout && /\/checkout(\/return)?(\?|$)/.test(call.url)) return stub.checkout(call);
    if (stub.quote && call.url.endsWith("/checkout/quote")) return stub.quote(call);
    if (stub.track && call.url.endsWith("/orders/track")) return stub.track(call);
    const stubbed = stub.account && /\/account(\/|$)/.test(call.url) ? stub.account(call) : null; // null: let the mock answer this one
    if (stubbed) return stubbed;
    if (stub.beforeCheckout && call.method === "POST" && call.url.endsWith("/checkout")) stub.beforeCheckout();
    return realFetch(input, init);
  };
  const consoles = ["log", "info", "warn", "error", "debug"] as const;
  const real = consoles.map((k) => console[k]);
  for (const k of consoles) console[k] = (...args: unknown[]) => void logs.push(args.map(String).join(" "));

  const control = (p: string, body?: unknown) => realFetch(`${base}/__mock/${p}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
  const reset = async () => {
    await control("reset-orders", {});
    for (const mode of ["payments"]) await control(mode, { slug: "store-fashion", mode: "ok" });
    await control("shop", { slug: "store-fashion" }); // no zones, no pickup, no codes
    calls.length = 0;
    logs.length = 0;
    stub.checkout = null;
    stub.quote = null;
    stub.track = null;
    stub.account = null;
    stub.beforeCheckout = null;
    writeFileSync(boundFile, asWritten);
    delete (globalThis as { __lsCheckoutLimits?: unknown }).__lsCheckoutLimits;
    delete (globalThis as { __lsSecureGate?: unknown }).__lsSecureGate; // it holds a shop's sign-in setting for a moment
  };
  const stop = () => {
    globalThis.fetch = realFetch;
    consoles.forEach((k, i) => (console[k] = real[i]));
    api.server.close();
    rmSync(dir, { recursive: true, force: true });
  };
  const orders = () => control("orders") as Promise<{ reference: string; host: string; status: string; amount_minor: number; buyer: Record<string, string> }[]>;
  /** The calls that start a payment. */
  const creates = () => calls.filter((c) => c.method === "POST" && c.url.endsWith("/checkout"));
  /** The calls that ask what an order would cost. */
  const quotes = () => calls.filter((c) => c.method === "POST" && c.url.endsWith("/checkout/quote"));
  return { calls, logs, stub, control, reset, reprice, stop, orders, creates, quotes };
}

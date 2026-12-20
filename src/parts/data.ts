/** Same-origin reads of the tenant's live data. The host picks the tenant on the server; nothing here names one. */
const memo = new Map<string, Promise<unknown>>();

/** The JSON for a `/_luran/data/<kind>` call, or null when it fails in any way (a part with no data renders nothing). One request per URL per page. */
export function getData<T>(kind: "products" | "reviews" | "hours" | "contact", params: Record<string, string | number> = {}): Promise<T | null> {
  const qs = Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
  const url = `/_luran/data/${kind}${qs ? `?${qs}` : ""}`;
  let p = memo.get(url);
  if (!p) {
    p = fetch(url, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    memo.set(url, p);
  }
  return p as Promise<T | null>;
}

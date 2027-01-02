/** Test helper (not imported by the app): one browser on a secure host. It keeps the cookies it is given and posts forms as that browser would. */
export type Handler = (req: Request, ctx: { params: Promise<{ host: string }> }) => Promise<Response>;

export const IP = "203.0.113.7";

export function browser(host: string) {
  const jar = new Map<string, string>();
  const take = (res: Response) => {
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (/Max-Age=0(;|$)/.test(line) || !value) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
  const headers = (extra: Record<string, string>) => ({ "x-real-ip": IP, ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}), ...extra });
  const ctx = { params: Promise.resolve({ host }) };
  const get = async (handler: Handler, path: string, extra: Record<string, string> = {}) => take(await handler(new Request(`https://${host}${path}`, { headers: headers(extra) }), ctx));
  /** `fields` as a form sends them; a list sends the name several times. `extra` headers override what this browser would send. */
  const post = async (handler: Handler, path: string, fields: Record<string, string | string[]>, extra: Record<string, string> = {}) => {
    const body = new URLSearchParams(Object.entries(fields).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]])));
    return take(await handler(new Request(`https://${host}${path}`, { method: "POST", headers: headers({ "content-type": "application/x-www-form-urlencoded", origin: "null", "sec-fetch-site": "same-origin", ...extra }), body: body.toString() }), ctx));
  };
  return { jar, get, post };
}

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** The value of the hidden field `name` in a page, or "". */
export const hidden = (html: string, name: string) => unescape(new RegExp(`<input type="hidden" name="${name}" value="([^"]*)">`).exec(html)?.[1] ?? "");

type Mailbox = { control: (path: string) => Promise<unknown> };

/** The whole sign-in, as a buyer does it: ask, read the "mailbox", open the link, press. Answers what the button answered. */
export async function signInAs(shop: Mailbox, at: ReturnType<typeof browser>, email: string): Promise<Response> {
  const signIn = await import("@/app/lsb/secure-sign-in/[host]/route");
  const confirm = await import("@/app/lsb/secure-confirm/[host]/route");
  const form = await (await at.get(signIn.GET, "/_luran/sign-in")).text();
  await (await at.post(signIn.POST, "/_luran/sign-in", { email, csrf: hidden(form, "csrf") })).text();
  const { token } = ((await shop.control("mail")) as { token: string }[]).at(-1)!;
  await at.get(confirm.GET, `/_luran/sign-in/confirm?t=${token}`);
  const page = await (await at.get(confirm.GET, "/_luran/sign-in/confirm")).text();
  return at.post(confirm.POST, "/_luran/sign-in/confirm", { csrf: hidden(page, "csrf"), link: hidden(page, "link") });
}

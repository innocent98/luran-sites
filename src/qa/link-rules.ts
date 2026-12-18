/** Well-formedness rules for contact links. Shared by the render check and the publish smoke check. */

const EMAIL = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]{2,}$/;

export type LinkVerdict = { ok: true } | { ok: false; reason: string };

export function checkContactLink(href: string): LinkVerdict | null {
  const h = href.trim();
  if (/^tel:/i.test(h)) {
    const body = decodeURIComponent(h.slice(4));
    const digits = body.replace(/[^0-9]/g, "");
    if (!/^\+?[0-9 ()\-.]+$/.test(body)) return { ok: false, reason: "phone number contains letters or symbols" };
    if (digits.length < 7 || digits.length > 15) return { ok: false, reason: `phone number has ${digits.length} digits (expected 7 to 15)` };
    return { ok: true };
  }
  if (/^mailto:/i.test(h)) {
    const addr = decodeURIComponent(h.slice(7).split("?")[0]);
    return EMAIL.test(addr) ? { ok: true } : { ok: false, reason: "email address is not valid" };
  }
  let u: URL | null = null;
  try {
    u = new URL(h);
  } catch {
    return null;
  }
  if (u.hostname === "wa.me") {
    const num = u.pathname.replace(/^\//, "");
    if (!/^[0-9]{8,15}$/.test(num)) return { ok: false, reason: "WhatsApp number must be 8 to 15 digits, no plus or spaces" };
    return { ok: true };
  }
  if (u.hostname === "api.whatsapp.com" || u.hostname === "web.whatsapp.com") {
    const phone = u.searchParams.get("phone") ?? "";
    return /^[0-9]{8,15}$/.test(phone) ? { ok: true } : { ok: false, reason: "WhatsApp phone parameter must be 8 to 15 digits" };
  }
  return null;
}

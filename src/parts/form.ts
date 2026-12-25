import { STARTED_AT_SHAPE, startedPlan, type Started } from "../blocks/lib/started";
import { el, fill, inPreview } from "./dom";
import { clip, parseFields, safeFormName, type FieldSpec } from "./logic";

const ERRORS: Record<string, string> = {
  required: "This is required.",
  too_long: "This is too long.",
  too_short: "This is too short.",
  invalid_email: "Enter a valid email address.",
  invalid_phone: "Enter a valid phone number.",
  invalid_choice: "Choose one of the options.",
  invalid_number: "Enter a number.",
  invalid_date: "Enter a valid date.",
  captcha_failed: "Please try again.",
};
const GENERIC = "We could not send that just now. What you typed is still here. Please try again.";

const control = (f: FieldSpec, id: string) => {
  const common = { id, name: f.name, "aria-describedby": `${id}-err` };
  // The delivery address is a short multi-line field: at most 500 characters (the same limit as the checkout drawer's), offered by the browser's address autofill.
  if (f.type === "textarea" && f.name === "address") return el("textarea", { ...common, rows: "3", maxlength: "500", autocomplete: "street-address" });
  if (f.type === "textarea") return el("textarea", { ...common, maxlength: "2000" });
  if (f.type === "select") return el("select", common, undefined, el("option", { value: "" }, "Select…"), ...(f.choices ?? []).map((c) => el("option", { value: c }, c)));
  const t = f.type === "phone" ? "tel" : f.type === "number" ? "number" : f.type;
  return el("input", { ...common, type: t, maxlength: "200", autocomplete: f.type === "email" ? "email" : f.type === "phone" ? "tel" : f.name === "name" ? "name" : "off" });
};

/** `<luran-form name fields submit success>` renders the form and posts to this site's own `/_luran/forms/<name>` (the existing protocol). */
export function renderForm(host: HTMLElement, uid: string) {
  const key = safeFormName(host.getAttribute("name"));
  const fields = parseFields(host.getAttribute("fields"));
  if (!key || !fields) return fill(host); // refused: an invalid key or a secret-like field draws nothing at all
  const submitText = clip(host.getAttribute("submit"), 40) || "Send";
  const successText = clip(host.getAttribute("success"), 160) || "Thank you. We will be in touch.";
  const preview = inPreview();

  const status = el("p", { class: "lp-msg", role: "status", "aria-live": "polite" });
  const button = el("button", { type: "submit" }, submitText);
  const hp = el("div", { class: "lp-hp", "aria-hidden": "true" }, undefined, el("input", { type: "text", name: "website", tabindex: "-1", autocomplete: "off" }));
  const errs = new Map<string, HTMLElement>();
  const rows = fields.map((f) => {
    const id = `${uid}-${f.name}`;
    const err = el("span", { class: "lp-err", id: `${id}-err` });
    errs.set(f.name, err);
    return el("label", { for: id }, undefined, el("span", {}, f.label), control(f, id), err);
  });
  const form = el("form", { novalidate: true }, undefined, ...rows, hp, button, status);

  let started: Promise<Started | null> = Promise.resolve(null);
  let idem = crypto.randomUUID();
  const mint = async (): Promise<Started | null> => {
    try {
      const res = await fetch(`/_luran/forms/${key}/start`, { cache: "no-store" });
      const body = res.ok ? await res.json().catch(() => null) : null;
      return typeof body?.startedAt === "string" && STARTED_AT_SHAPE.test(body.startedAt) ? { token: body.startedAt, at: Date.now() } : null;
    } catch {
      return null;
    }
  };
  if (!preview) started = mint();

  const fail = (msg: string) => {
    button.disabled = false;
    status.textContent = msg;
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (button.disabled || preview) return;
    const data = new FormData(form);
    const out: Record<string, string> = {};
    for (const f of fields) {
      const v = String(data.get(f.name) ?? "").trim();
      if (v) out[f.name] = v;
    }
    button.disabled = true;
    status.textContent = "";
    for (const err of errs.values()) err.textContent = "";
    try {
      let held = await started;
      if (startedPlan(held, Date.now()).mint) {
        started = mint();
        held = await started;
      }
      if (!held) return fail(GENERIC);
      const wait = startedPlan(held, Date.now()).waitMs;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const res = await fetch(`/_luran/forms/${key}`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idem },
        body: JSON.stringify({ fields: out, hp: String(data.get("website") ?? ""), startedAt: held.token, page: location.pathname }),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 202) {
        form.reset();
        idem = crypto.randomUUID();
        started = mint();
        button.disabled = false;
        status.textContent = typeof body?.message === "string" ? clip(body.message, 300) : successText;
        return;
      }
      if (res.status === 422 && body?.error?.details?.fields) {
        const f = body.error.details.fields as Record<string, string>;
        let first = true;
        for (const spec of fields) {
          const code = f[spec.name];
          if (!code) continue;
          errs.get(spec.name)!.textContent = ERRORS[code] ?? "Please check this.";
          if (first) form.querySelector<HTMLElement>(`[name="${spec.name}"]`)?.focus();
          first = false;
        }
        return fail("Please check the highlighted fields.");
      }
      if (res.status === 429) {
        const secs = Number(res.headers.get("retry-after")) || body?.error?.details?.retryAfterSeconds || 300;
        const mins = Math.max(1, Math.ceil(secs / 60));
        return fail(`Too many messages from this connection. Please try again in ${mins} minute${mins === 1 ? "" : "s"}.`);
      }
      fail(GENERIC);
    } catch {
      fail("We could not reach the site. Check your connection and try again; what you typed is still here.");
    }
  });
  fill(host, form);
}

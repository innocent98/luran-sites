"use client";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import type { BoundCollection } from "@/api/schema";
import { INPUT } from "../lib/forms";
import { STARTED_AT_SHAPE, startedPlan, type Started } from "../lib/started";

const noSubscribe = () => () => {};

type Status = "idle" | "sending" | "sent" | "error";

const MESSAGES: Record<string, string> = {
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

/**
 * The visitor form. The page is ISR, so nothing time- or visitor-specific can be rendered on the server:
 * `startedAt` (when the form appeared) is SIGNED by the renderer when the form mounts (`GET /_luran/forms/<key>/start`,
 * src/api/started-at.ts) and sent back with the entry, so the API can trust it; the idempotency key (one per view,
 * reused for retries so a double tap or a dropped connection never stores two entries) is made in the browser.
 * The API drops an entry shown less than 2 seconds ago, so a very fast submit waits out the rest instead (src/blocks/lib/started.ts).
 *
 * Failure behaviour: field errors from the API are shown on their field and the first is focused; a rate limit says
 * how long to wait; anything else keeps what the visitor typed and offers a retry. Nothing typed is ever lost.
 */
export function LeadForm({ collection, preview }: { collection: BoundCollection; preview: boolean }) {
  const uid = useId();
  const formRef = useRef<HTMLFormElement>(null);
  // The signed time the form was shown (a promise, so a submit during the first request waits for it). Null result = could not get one.
  const started = useRef<Promise<Started | null>>(Promise.resolve(null));
  const idem = useRef<string>("");
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  // The page is server-rendered, so the form exists before its script has run. Until it has, the submit button is
  // disabled (which also blocks Enter-to-submit): a tap on a slow connection must never fall back to a native form
  // submit that would put what the visitor typed into the URL.
  const ready = useSyncExternalStore(noSubscribe, () => true, () => false);

  const mintStarted = async (): Promise<Started | null> => {
    try {
      const res = await fetch(`/_luran/forms/${collection.key}/start`, { cache: "no-store" });
      const body = res.ok ? await res.json().catch(() => null) : null;
      // `at` is taken when the answer ARRIVES: the signed time is earlier, so the real age is never less than we measure.
      return typeof body?.startedAt === "string" && STARTED_AT_SHAPE.test(body.startedAt) ? { token: body.startedAt, at: Date.now() } : null;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    idem.current = crypto.randomUUID();
    if (!preview) started.current = mintStarted();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per view: the key and the form do not change
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "sending" || preview) return;
    const data = new FormData(e.currentTarget);
    const fields: Record<string, string | boolean> = {};
    for (const f of collection.fields) {
      if (f.type === "checkbox") fields[f.name] = data.get(f.name) === "on";
      else {
        const v = String(data.get(f.name) ?? "").trim();
        if (v) fields[f.name] = v;
      }
    }
    setStatus("sending");
    setErrors({});
    setMessage("");
    try {
      // The signed "form shown" time. Never send without one: the API would take an unsigned entry for a bot and drop it
      // silently, and the visitor would think it was sent. No time (the renderer unreachable) is an ordinary error.
      let held = await started.current;
      if (startedPlan(held, Date.now()).mint) {
        started.current = mintStarted();
        held = await started.current;
      }
      if (!held) {
        setStatus("error");
        setMessage("We could not send that just now. What you typed is still here. Please try again.");
        return;
      }
      const wait = startedPlan(held, Date.now()).waitMs;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const res = await fetch(`/_luran/forms/${collection.key}`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idem.current || crypto.randomUUID() },
        body: JSON.stringify({ fields, hp: String(data.get("website") ?? ""), startedAt: held.token, page: window.location.pathname }),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 202) {
        setStatus("sent");
        setMessage(typeof body?.message === "string" ? body.message : collection.successMessage);
        formRef.current?.reset();
        idem.current = crypto.randomUUID(); // a second, deliberate submission is a new entry
        started.current = mintStarted(); // the next, deliberate submission is shown from now
        return;
      }
      setStatus("error");
      if (res.status === 422 && body?.error?.details?.fields) {
        const f = body.error.details.fields as Record<string, string>;
        setErrors(f);
        setMessage("Please check the highlighted fields.");
        const first = collection.fields.find((x) => f[x.name]);
        if (first) formRef.current?.querySelector<HTMLElement>(`[name="${first.name}"]`)?.focus();
      } else if (res.status === 429) {
        const secs = Number(res.headers.get("retry-after")) || body?.error?.details?.retryAfterSeconds || 300;
        const mins = Math.max(1, Math.ceil(secs / 60));
        setMessage(`Too many messages from this connection. Please try again in ${mins} minute${mins === 1 ? "" : "s"}.`);
      } else {
        setMessage("We could not send that just now. What you typed is still here. Please try again.");
      }
    } catch {
      setStatus("error");
      setMessage("We could not reach the site. Check your connection and try again; what you typed is still here.");
    }
  }

  if (status === "sent") {
    return (
      <div className="lform lform--sent" role="status">
        <p className="lform__done">{message}</p>
        <button type="button" className="link" onClick={() => setStatus("idle")}>
          Send another
        </button>
      </div>
    );
  }

  const fid = (n: string) => `${uid}-${n}`;
  return (
    <form ref={formRef} className="lform" method="post" action={`/_luran/forms/${collection.key}`} onSubmit={onSubmit} aria-label={collection.title}>
      <div className="lform__fields">
        {collection.fields.map((f) => {
          const id = fid(f.name);
          const err = errors[f.name];
          const common = {
            id,
            name: f.name,
            required: f.required,
            "aria-invalid": err ? true : undefined,
            "aria-describedby": err ? `${id}-err` : undefined,
          } as const;
          const kind = INPUT[f.type];
          return (
            <div key={f.name} className={`lform__field lform__field--${f.type}`} data-invalid={err ? "1" : undefined}>
              {f.type === "checkbox" ? (
                <label className="lform__check" htmlFor={id}>
                  <input type="checkbox" id={id} name={f.name} required={f.required} aria-invalid={err ? true : undefined} aria-describedby={err ? `${id}-err` : undefined} />
                  <span>{f.label}</span>
                </label>
              ) : (
                <>
                  <label htmlFor={id}>
                    {f.label}
                    {f.required ? null : <span className="lform__opt"> (optional)</span>}
                  </label>
                  {f.type === "textarea" ? (
                    <textarea {...common} rows={5} maxLength={f.maxLength} />
                  ) : f.type === "select" ? (
                    <select {...common} defaultValue="">
                      <option value="" disabled={f.required}>
                        {f.required ? "Choose one" : "No preference"}
                      </option>
                      {f.choices!.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input {...common} type={kind.type} inputMode={kind.inputMode} autoComplete={kind.autoComplete} maxLength={f.maxLength} />
                  )}
                </>
              )}
              {err ? (
                <p className="lform__err" id={`${id}-err`}>
                  {MESSAGES[err] ?? "Please check this."}
                </p>
              ) : null}
            </div>
          );
        })}
        {/* honeypot: people never see or reach it; most bots fill every input they find */}
        <div className="lform__trap" aria-hidden="true">
          <label htmlFor={fid("website")}>Leave this empty</label>
          <input id={fid("website")} name="website" type="text" tabIndex={-1} autoComplete="off" />
        </div>
      </div>
      <div className="lform__foot">
        <button type="submit" className="btn btn--primary" disabled={!ready || status === "sending" || preview}>
          <span>{status === "sending" ? "Sending…" : collection.submitLabel}</span>
        </button>
        {preview ? <p className="lform__note">Submissions are switched off in the preview.</p> : null}
        <p className="lform__msg" role={status === "error" ? "alert" : undefined} aria-live="polite">
          {status === "error" ? message : ""}
        </p>
      </div>
    </form>
  );
}

/**
 * The signed "when was this form shown" value (docs/public-api.md section 4, "Signed startedAt").
 *
 * Pages are ISR, so the server cannot know when a visitor saw a form; the browser asks `GET /_luran/forms/<key>/start`
 * on its own origin when the form appears, and this module signs the moment:
 *
 *   startedAt = "<epoch seconds>.<22 characters of base64url>"        33 characters; the API's limit is 40
 *   mac       = HMAC-SHA256( HMAC-SHA256(RENDERER_KEY, "luran-form-started-at-v1"), "<siteId>\n<formKey>\n<epoch>" )
 *               first 128 bits, base64url without padding
 *
 * The key is the one the renderer already uses to call the API (`X-Renderer-Key`), which the API also holds, so no new
 * secret exists. The value is bound to one form of one site; it is not bound to a visitor and may be reused until the
 * API's age limit (2 h), because it proves "this form was shown at least this long ago", nothing more. It is a speed bump for
 * bots, not a one-use token: one value fetched from `/start` can be reused by any client until it expires.
 * The Python side is `app/site_builder/collections.py` (`sign_started_at`); both are pinned to the same test vector.
 */
import { createHmac } from "node:crypto";

const CONTEXT = "luran-form-started-at-v1";

export function signStartedAt(key: string, siteId: string, formKey: string, epochSeconds: number): string {
  const derived = createHmac("sha256", key).update(CONTEXT).digest();
  const mac = createHmac("sha256", derived).update(`${siteId}\n${formKey}\n${epochSeconds}`).digest("base64url").slice(0, 22);
  return `${epochSeconds}.${mac}`;
}

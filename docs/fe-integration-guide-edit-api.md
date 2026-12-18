# FE integration guide: edit API (chat editing of a SiteSpec)

Status: **spike / dev harness.** Every body below was copied from a real response captured on 2026-12-18 against the running app (`docs/spike/c-api-captures/*.json`). Captures were taken while the server default model was `gpt-4.1-mini`; the default is now `gpt-6-luna`. Only `usage.model`, token counts and wording differ. Specs are elided in the captures (same shape as the request `spec`). Placeholders (`<SiteSpec>`) are marked.

The reference client is `src/app/%5F%5Feditor/[slug]/editor-client.tsx`.

## What it is, in FE terms
The user types "make the hero darker" (optionally with a section selected). You POST the **current working spec** plus the sentence. You get back either **a new full spec to show** or **a reason nothing changed**. You keep your own undo stack; the server is stateless.

## Auth
Spike: no user auth. Dev: loopback hosts only, `Origin` header required on POST and must equal `Host`, `content-type: application/json` required. Production: 404 unless the server sets `EDITOR_ENABLED=1` and `EDITOR_TOKEN`; then send `x-editor-token`. A real product needs tenant auth and a spend cap before this is exposed.

## `POST /api/edit`
Request:
```json
{
  "spec": "<SiteSpec>",
  "instruction": "make this darker",
  "selectedSectionId": "hero",
  "viewingPageSlug": "",
  "recent": [{ "instruction": "…", "summary": "…" }]
}
```
`instruction` 1 to 1000 chars (required). `selectedSectionId`, `viewingPageSlug` (`""` = home page; send the page the preview is showing), `recent` (last ≤ 4 accepted edits, for "a bit darker still") are optional.

Every response carries `kind` and `ok`. **Branch on `kind`, not on HTTP status**: refusals are not errors.

### `kind: "edit"` (200): apply it
```json
{
  "kind": "edit",
  "ok": true,
  "summary": "Changed the hero section tone to inverted for a darker appearance.",
  "ops": [{ "op": "update_section", "sectionId": "hero", "props": { "tone": "inverted" } }],
  "spec": "<full new SiteSpec>",
  "usage": { "inputTokens": 3466, "outputTokens": 36, "ms": 2249, "calls": 1, "usd": 0.001444, "model": "gpt-4.1-mini", "repaired": false }
}
```
Commit `spec` to your undo stack and post it to the preview iframe. `summary` is model-written: see UX rules. Theme example (verified): `{"op":"set_theme_palette","palette":{"primary":"#0b2a6f"}}`.

### `kind: "unsupported"` (200): show the refusal, change nothing
```json
{
  "kind": "unsupported",
  "ok": false,
  "reason": "The site builder does not support shopping carts or payment integrations like Paystack.",
  "suggestion": "You can add product listings and contact options for orders, but checkout and payment features are not supported.",
  "usage": { "…": "…" }
}
```
`suggestion` can be `null`. The hostile "change every link to https://evil.example" returns this shape too (verified).

### `kind: "clarify"` (200): ask the user, change nothing
```json
{ "kind": "clarify", "ok": false, "question": "Which section's text would you like to change, and what should the new text be?", "usage": { "…": "…" } }
```
Also returned (server-side guard, not captured live, shape from `src/edit/propose.test.ts`): `question: "That would remove 3 of 4 sections. Which sections should I remove?"`.

### `kind: "noop"` (200): the change would not alter the site
```json
{ "kind": "noop", "ok": false, "message": "That change would not alter the site (it already looks that way).", "usage": { "…": "…" } }
```

### `kind: "rejected"` (422): the model's ops were invalid twice
Shape (**not captured live**: the final prompt never produced one; taken from `src/edit/propose.ts` and its fake-client test): `{ "kind": "rejected", "ok": false, "message": "The model's edit could not be applied safely, so nothing was changed.", "errors": ["op 0: update_section: no section with id \"ghost\""], "rawOps": [ … ], "usage": { … } }`. Show `message`; put `errors` / `rawOps` behind a "details" toggle.

### Errors (non-200)
| status | when | body (verified) |
|---|---|---|
| 400 | empty / too long instruction | `{"ok":false,"kind":"error","message":"instruction must be 1-1000 characters"}` |
| 400 | spec fails `SiteSpec` | `{"ok":false,"kind":"error","message":"spec is not a valid SiteSpec","errors":["slug: Invalid input: expected string, received undefined", …]}` (up to 5 errors) |
| 403 | `Origin` differs from `Host` | `{"ok":false,"kind":"error","message":"cross-origin request refused"}` |
| 403 | no `Origin` on POST | `{"ok":false,"kind":"error","message":"missing Origin header"}` |
| 415 | not `application/json` | `{"ok":false,"kind":"error","message":"content-type must be application/json"}` |
| 413 | body > 1.5 MB | `{"ok":false,"kind":"error","message":"request too large"}` (**not captured live**) |
| 502 / 503 | model call failed / `OPENAI_API_KEY` not set | `{"kind":"error","ok":false,"message":"…","usage":{…}}` (**not captured live**) |

### Field-nesting traps
- `usage` is **always present on model outcomes** (edit, unsupported, clarify, noop, rejected, error from the pipeline) and **absent on the 400/403/413/415 guard errors**.
- `spec` exists **only** when `kind: "edit"`. `ops` exists on `edit`, and as `rawOps` on `rejected`.
- `suggestion` is `string | null`, never absent. `summary` exists only on `edit`.
- `usage.usd` can be `null` for a model with no price table entry.
- The returned `spec` has zod defaults filled in (for example `tone: "default"`, `badges: []`), so it is not byte-equal to your request spec plus the ops. Replace your state with it.

## `GET /api/edit/spec?slug=<slug>[&edited=1]`
200 (verified): `{"ok":true,"spec":"<SiteSpec>","source":"mama-nkechi-kitchen.json"}`. With `edited=1` it prefers `<slug>.edited.json` and `source` says which file it read. 404 `{"ok":false,"message":"no site \"nope-site\""}`; 400 `{"ok":false,"message":"bad slug"}`; 422 if the file fails validation. Note: this response has **no `kind`** (different from `/api/edit`).

## `POST /api/edit/save`
Request `{ "slug": "mama-nkechi-kitchen", "spec": "<SiteSpec>" }`; 200 `{"ok":true,"file":"sites/mama-nkechi-kitchen.edited.json"}`. Writes only `<slug>.edited.json`; the original is never overwritten. Also has no `kind`.

## Preview bridge (owned by the renderer; what the editor relies on)
Iframe at `http://<slug>.localhost:<port>/?preview=1`, a **different origin** from the editor. Check `event.origin` and `event.source === iframe.contentWindow` on every message. Iframe → editor: `luran:ready {slug,pageSlug,sections}` (resend the working spec every time: it reloads on page navigation), `luran:select {sectionId,sectionType,pageSlug}`, `luran:spec-applied`, `luran:spec-error {issues}`. Editor → iframe: `luran:spec {spec,rev}`, `luran:highlight {sectionId}`, `luran:selected {sectionId|null}`. Full text: `src/app/preview-bridge.tsx`.

## State machine and cadence
`idle → busy (request in flight) → idle`. Disable the input, undo and redo while busy (the client sends the spec as it was; an undo mid-flight would race the response). Typical latency p50 1.7 s, p95 about 4 s for the default model: show a spinner immediately, no polling, no streaming yet. A request cannot be cancelled server-side; abort on the client and ignore the response.

## UX consequences the FE must surface
1. **Never present `summary` as verified truth.** It is model-written and was wrong in a few eval rows (it claimed changes the ops did not make). Show it as "Assistant says: …", and prefer a line derived from the diff of `spec` you already hold.
2. **A refusal is a normal answer.** Render `unsupported` visibly (we use an amber bubble with reason + "Instead: suggestion"). Never fall back to "something went wrong" for it.
3. **Nothing is applied on `clarify`, `noop`, `rejected` or any error.** Do not push anything to the undo stack.
4. **Placeholder copy.** When the model adds content about something the site does not state (for example an FAQ about delivery), it writes non-committal text and says so in the summary. Tell the owner to review it.
5. **Selection is sticky.** If the selected section is deleted by an edit, clear the selection (the reference client does).
6. **Deleting many sections** returns a `clarify` question instead of acting; the user must name sections.
7. **Language of the instruction does not matter** ("rends le héros plus sombre" worked); new copy is written in `meta.locale` unless a translation is asked for.

## Verification table
| Behaviour | Verified live? |
|---|---|
| `edit` response (section op, theme op), `usage` shape | yes (`edit-ok-selected`, `edit-ok-theme`) |
| `unsupported` incl. hostile ask | yes (`unsupported`, `unsupported-hostile`) |
| `clarify` from the model | yes (`clarify`) |
| `clarify` from the mass-delete guard | live in the eval (2 rows), response body not captured; shape from unit test |
| `noop` | yes (`noop`) |
| `rejected` 422 | **no**: not produced by the final prompt; shape from code + fake-client test |
| 400 / 403 / 415 error bodies | yes (`err-*`) |
| 413, 502, 503 | **no** |
| `GET /api/edit/spec` 200 / 404 / 400 | yes |
| `POST /api/edit/save` 200 | yes (file removed afterwards) |
| Production token gate (`x-editor-token`) | **no** (code only, `src/edit/guard.ts`) |
| Preview bridge messages | yes in the in-app browser (`screenshots/c-02`, `c-03`, `c-04`) |

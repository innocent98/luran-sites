"use client";
/**
 * Editor harness: iframe preview (different origin: <slug>.localhost) + chat panel.
 *
 * Source of truth is `history.present.state` (the working SiteSpec). Every change goes through
 *  - the model route (/api/edit, which already validated + applied the ops server-side), or
 *  - direct manipulation (move/delete from the chip), applied locally by the same applyEditOps,
 * and is committed to the undo stack. The iframe is only ever a view: after each commit we post
 * `luran:spec`, and we re-post whenever the iframe announces `luran:ready` (it reloads on page nav).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { SiteSpec } from "../../../spec";
import { applyEditOps } from "../../../edit/apply";
import { canRedo, canUndo, commit, createHistory, redo, undo, type History } from "../../../edit/history";
import "./editor.css";

type Msg = {
  id: number;
  role: "user" | "assistant" | "note";
  tone?: "ok" | "refusal" | "error";
  text: string;
  ops?: unknown;
  meta?: string;
};

type Selected = { id: string; type: string } | null;

const HINTS = ["Make the hero darker", "Rewrite the headline warmer and shorter", "Add an FAQ about delivery", "Change the primary colour to deep blue", "Swap to a more elegant font"];

function summarise(u: { inputTokens: number; outputTokens: number; ms: number; usd: number | null; model: string; repaired: boolean }) {
  const cost = u.usd == null ? "" : ` · $${u.usd.toFixed(4)}`;
  return `${u.model} · ${(u.ms / 1000).toFixed(1)}s · ${u.inputTokens}→${u.outputTokens} tok${cost}${u.repaired ? " · repaired" : ""}`;
}

export function EditorClient({ slug }: { slug: string }) {
  const [hist, setHist] = useState<History<SiteSpec> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Selected>(null);
  const [mobile, setMobile] = useState(false);
  const [changed, setChanged] = useState<string | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  // iframe origin (<slug>.localhost:<port>): only known in the browser, null during SSR.
  const origin = useSyncExternalStore(
    () => () => {},
    () => `${window.location.protocol}//${slug}.localhost${window.location.port ? `:${window.location.port}` : ""}`,
    () => null,
  );
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);
  const recent = useRef<{ instruction: string; summary: string }[]>([]);
  const histRef = useRef<History<SiteSpec> | null>(null);
  const selectedRef = useRef<Selected>(null);
  const rev = useRef(0);
  const pageSlugRef = useRef<string | null>(null);

  const spec = hist?.present.state ?? null;
  useEffect(() => {
    histRef.current = hist;
    selectedRef.current = selected;
  });

  const addMsg = useCallback((m: Omit<Msg, "id">) => setMsgs((prev) => [...prev, { ...m, id: nextId.current++ }]), []);

  // ----- load the spec -----
  useEffect(() => {
    let live = true;
    fetch(`/api/edit/spec?slug=${encodeURIComponent(slug)}`)
      .then((r) => r.json())
      .then((j) => {
        if (!live) return;
        if (!j.ok) return setLoadError(j.message ?? "could not load the site");
        const parsed = SiteSpec.safeParse(j.spec);
        if (!parsed.success) return setLoadError("site spec failed validation");
        setHist(createHistory(parsed.data, "Original"));
      })
      .catch(() => live && setLoadError("could not reach the editor API"));
    return () => {
      live = false;
    };
  }, [slug]);

  // ----- talk to the iframe -----
  const postToFrame = useCallback(
    (message: Record<string, unknown>) => {
      const win = iframeRef.current?.contentWindow;
      if (win && origin) win.postMessage(message, origin);
    },
    [origin],
  );

  const sendSpec = useCallback(() => {
    const h = histRef.current;
    if (!h) return;
    postToFrame({ type: "luran:spec", spec: h.present.state, rev: ++rev.current });
    postToFrame({ type: "luran:selected", sectionId: selectedRef.current?.id ?? null });
  }, [postToFrame]);

  useEffect(() => {
    if (!origin) return;
    function onMessage(e: MessageEvent) {
      if (e.origin !== origin || e.source !== iframeRef.current?.contentWindow) return;
      const d = e.data as { type?: string; sectionId?: string; sectionType?: string; issues?: { path: string; message: string }[] } | null;
      if (!d || typeof d.type !== "string") return;
      if (d.type === "luran:ready") {
        pageSlugRef.current = (d as { pageSlug?: string }).pageSlug ?? null;
        sendSpec();
      } else if (d.type === "luran:select" && typeof d.sectionId === "string") {
        setSelected({ id: d.sectionId, type: d.sectionType ?? "section" });
        postToFrame({ type: "luran:selected", sectionId: d.sectionId });
      } else if (d.type === "luran:spec-error") {
        setBridgeError((d.issues ?? []).slice(0, 3).map((i) => `${i.path}: ${i.message}`).join("; ") || "preview rejected the spec");
      } else if (d.type === "luran:spec-applied") {
        setBridgeError(null);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, sendSpec, postToFrame]);

  // After every committed change, push it to the preview.
  useEffect(() => {
    if (hist) sendSpec();
  }, [hist, sendSpec]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [msgs, busy]);

  // ----- editing -----
  const pageOf = useMemo(() => {
    const map = new Map<string, string[]>();
    spec?.pages.forEach((p) => p.sections.forEach((s) => map.set(s.id, p.sections.map((x) => x.id))));
    return map;
  }, [spec]);

  /** Highlight the first section an accepted edit touched (best effort). */
  const highlightFor = useCallback(
    (ops: unknown, newSpec: SiteSpec) => {
      if (!Array.isArray(ops)) return;
      const ids = new Set(newSpec.pages.flatMap((p) => p.sections.map((s) => s.id)));
      for (const o of ops as Record<string, unknown>[]) {
        const id = (o.sectionId ?? (o.section as { id?: string } | undefined)?.id) as string | undefined;
        if (id && ids.has(id)) return postToFrame({ type: "luran:highlight", sectionId: id });
      }
    },
    [postToFrame],
  );

  async function send(text?: string) {
    const instruction = (text ?? input).trim();
    if (!instruction || busy || !spec) return;
    setInput("");
    setBusy(true);
    setSaved(null);
    addMsg({ role: "user", text: instruction + (selected ? `\n[selected: ${selected.id}]` : "") });
    try {
      const res = await fetch("/api/edit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ spec, instruction, selectedSectionId: selected?.id ?? null, viewingPageSlug: pageSlugRef.current, recent: recent.current }),
      });
      const j = await res.json();
      const meta = j.usage ? summarise(j.usage) : undefined;
      if (j.ok && j.kind === "edit") {
        const parsed = SiteSpec.safeParse(j.spec);
        if (!parsed.success) {
          addMsg({ role: "assistant", tone: "error", text: "The server returned a spec that failed validation, so nothing was applied.", meta });
        } else {
          setHist((h) => (h ? commit(h, parsed.data, j.summary) : h));
          setChanged(j.summary);
          recent.current = [...recent.current, { instruction, summary: j.summary }].slice(-4);
          addMsg({ role: "assistant", tone: "ok", text: j.summary, ops: j.ops, meta });
          highlightFor(j.ops, parsed.data);
          if (selectedRef.current && !parsed.data.pages.some((p) => p.sections.some((s) => s.id === selectedRef.current?.id))) setSelected(null);
        }
      } else if (j.kind === "unsupported") {
        addMsg({ role: "assistant", tone: "refusal", text: `I can't do that: ${j.reason}${j.suggestion ? `\n\nInstead: ${j.suggestion}` : ""}`, meta });
      } else if (j.kind === "noop") {
        addMsg({ role: "assistant", text: j.message, meta });
      } else if (j.kind === "clarify") {
        addMsg({ role: "assistant", text: j.question, meta });
      } else if (j.kind === "rejected") {
        addMsg({ role: "assistant", tone: "error", text: `${j.message}\n${(j.errors ?? []).join("\n")}`, ops: j.rawOps, meta });
      } else {
        addMsg({ role: "assistant", tone: "error", text: j.message ?? `Request failed (${res.status}).`, meta });
      }
    } catch {
      addMsg({ role: "assistant", tone: "error", text: "Could not reach the edit service." });
    } finally {
      setBusy(false);
    }
  }

  function direct(label: string, ops: unknown[]) {
    if (!spec || busy) return;
    const r = applyEditOps(spec, ops);
    if (!r.ok) return addMsg({ role: "assistant", tone: "error", text: r.errors.map((e) => e.message).join("\n") });
    setHist((h) => (h ? commit(h, r.spec, label) : h));
    setChanged(label);
    addMsg({ role: "note", text: label });
    const id = (ops[0] as { sectionId?: string }).sectionId;
    if (id && label !== "Deleted") postToFrame({ type: "luran:highlight", sectionId: id });
  }

  function move(dir: -1 | 1) {
    if (!selected) return;
    const order = pageOf.get(selected.id);
    if (!order) return;
    const i = order.indexOf(selected.id);
    const j = i + dir;
    if (j < 0 || j >= order.length) return;
    const after = dir === -1 ? (i - 2 >= 0 ? order[i - 2] : null) : order[i + 1];
    direct(`Moved ${selected.id} ${dir === -1 ? "up" : "down"}`, [{ op: "move_section", sectionId: selected.id, afterSectionId: after }]);
  }

  function remove() {
    if (!selected) return;
    const id = selected.id;
    direct(`Deleted ${id}`, [{ op: "remove_section", sectionId: id }]);
    setSelected(null);
    postToFrame({ type: "luran:selected", sectionId: null });
  }

  function doUndo() {
    if (!hist || !canUndo(hist) || busy) return;
    addMsg({ role: "note", text: `Undid: ${hist.present.label}` });
    setChanged(`Undid: ${hist.present.label}`);
    setHist(undo(hist));
  }
  function doRedo() {
    if (!hist || !canRedo(hist) || busy) return;
    const label = hist.future[0].label;
    addMsg({ role: "note", text: `Redid: ${label}` });
    setChanged(`Redid: ${label}`);
    setHist(redo(hist));
  }

  async function save() {
    if (!spec) return;
    const r = await fetch("/api/edit/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug, spec }) });
    const j = await r.json();
    setSaved(j.ok ? `Saved to ${j.file}` : `Save failed: ${j.message}`);
  }

  function clearSelection() {
    setSelected(null);
    postToFrame({ type: "luran:selected", sectionId: null });
  }

  if (loadError) {
    return (
      <div className="ed" style={{ display: "grid", placeItems: "center" }}>
        <div>
          <strong>Cannot open the editor for “{slug}”.</strong>
          <p>{loadError}</p>
        </div>
      </div>
    );
  }

  const order = selected ? pageOf.get(selected.id) : undefined;
  const idx = selected && order ? order.indexOf(selected.id) : -1;

  return (
    <div className="ed">
      <div className="ed-stage">
        <div className="ed-bar">
          <h1>{spec?.meta.name ?? slug} · editor</h1>
          <button className={!mobile ? "on" : ""} onClick={() => setMobile(false)}>Desktop</button>
          <button className={mobile ? "on" : ""} onClick={() => setMobile(true)}>Mobile</button>
          <span className="sp" />
          <span style={{ color: "#777", fontSize: 12 }}>click a section to select it</span>
        </div>
        {bridgeError && <div className="ed-banner">Preview rejected the spec: {bridgeError}</div>}
        <div className="ed-frame-wrap">
          {origin && (
            <iframe ref={iframeRef} className={`ed-frame${mobile ? " mobile" : ""}`} title="Site preview" src={`${origin}/?preview=1`} onLoad={() => sendSpec()} />
          )}
        </div>
      </div>

      <div className="ed-panel">
        <div className="ed-tools">
          <button onClick={doUndo} disabled={!hist || !canUndo(hist) || busy} title={hist && canUndo(hist) ? `Undo: ${hist.present.label}` : "Nothing to undo"}>↶ Undo</button>
          <button onClick={doRedo} disabled={!hist || !canRedo(hist) || busy}>↷ Redo</button>
          <span className="sp" />
          <button onClick={save} disabled={!spec}>Save</button>
        </div>

        <div className="ed-log" ref={logRef}>
          {msgs.length === 0 && <div className="ed-msg note">Describe a change, or click a section in the preview and say what to do with it.</div>}
          {msgs.map((m) => (
            <div key={m.id} className={`ed-msg ${m.role}${m.tone === "refusal" ? " refusal" : m.tone === "error" ? " error" : ""}`}>
              {m.text}
              {m.meta && <span className="meta">{m.meta}</span>}
              {m.ops !== undefined && (
                <details>
                  <summary>show ops</summary>
                  <pre>{JSON.stringify(m.ops, null, 2)}</pre>
                </details>
              )}
            </div>
          ))}
          {busy && (
            <div className="ed-msg assistant">
              <span className="ed-spin" />
              Editing…
            </div>
          )}
        </div>

        {saved && <div className="ed-changed">{saved}</div>}
        {changed && !saved && <div className="ed-changed">Changed: {changed}</div>}

        {msgs.length === 0 && (
          <div className="ed-hint">
            {HINTS.map((h) => (
              <button key={h} onClick={() => send(h)} disabled={busy || !spec}>
                {h}
              </button>
            ))}
          </div>
        )}

        <div className="ed-compose">
          <div className="ed-chip">
            {selected ? (
              <>
                <span className="tag">
                  Editing: {selected.type} · {selected.id}
                  <button onClick={clearSelection} aria-label="Clear selection" title="Clear selection">×</button>
                </span>
                <button className="tiny" onClick={() => move(-1)} disabled={busy || idx <= 0} title="Move up (no AI call)">↑</button>
                <button className="tiny" onClick={() => move(1)} disabled={busy || !order || idx >= order.length - 1} title="Move down (no AI call)">↓</button>
                <button className="tiny" onClick={remove} disabled={busy || !order || order.length <= 1} title="Delete section (undoable)">Delete</button>
              </>
            ) : (
              <span className="none">No section selected: edits apply to the whole site.</span>
            )}
          </div>
          <div className="ed-row">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={selected ? `What should change in “${selected.id}”?` : "What should change?"}
              disabled={busy || !spec}
              maxLength={1000}
            />
            <button className="primary" onClick={() => send()} disabled={busy || !spec || !input.trim()}>
              Send
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

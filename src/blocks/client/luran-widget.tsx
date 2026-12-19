"use client";
/**
 * Injects the real Luran chat widget and calls `Luran.init({ tenantId, apiKey })`.
 *
 * Script source: the production CDN by default; set LURAN_WIDGET_SRC=/luran-widget.js to use the local
 * build copied into /public (works offline). Optional overrides for pointing the widget at another
 * stack: LURAN_WIDGET_ENV (production|staging), LURAN_WIDGET_API_BASE, LURAN_WIDGET_CHAT_APP_URL.
 *
 * These are RUNTIME settings read on the server (`widgetConfig()`, passed down as a prop), not
 * NEXT_PUBLIC_* build-time values, so one container image serves staging and production and only the
 * environment differs. The NEXT_PUBLIC_* names still work as a fallback for local development.
 *
 * What it needs to really answer: a real tenant UUID + a `pk_live_...` public key whose config the
 * Luran API returns (GET <api>/widget/public/config/<tenantId>). The launcher only appears after
 * that config request succeeds; without it the widget silently stays hidden and the chat buttons
 * fall back to WhatsApp.
 */
import Script from "next/script";
import { useCallback } from "react";

const DEFAULT_SRC = "https://cdn.luranai.com/widget/v1/widget.js";

/** Where the widget script comes from and which stack it talks to. Plain strings, so it can cross the server/client line. */
export type WidgetConfig = { src?: string; env?: string; apiBase?: string; chatAppUrl?: string };

export function LuranWidget({ tenantId, publicKey, config = {} }: { tenantId: string; publicKey: string; config?: WidgetConfig }) {
  const { env, apiBase, chatAppUrl } = config;
  const start = useCallback(() => {
    const w = window.Luran;
    if (!w || w.isInitialized()) return;
    const opts: Record<string, unknown> = { tenantId, apiKey: publicKey };
    if (env) opts.env = env;
    if (apiBase) opts.apiBaseUrl = apiBase;
    if (chatAppUrl) opts.chatAppUrl = chatAppUrl;
    w.init(opts);
  }, [tenantId, publicKey, env, apiBase, chatAppUrl]);

  return <Script id="luran-widget" src={config.src || DEFAULT_SRC} strategy="afterInteractive" onLoad={start} onReady={start} />;
}

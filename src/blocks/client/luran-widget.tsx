"use client";
/**
 * Injects the real Luran chat widget and calls `Luran.init({ tenantId, apiKey })`.
 *
 * Script source: the production CDN by default; set NEXT_PUBLIC_LURAN_WIDGET_SRC=/luran-widget.js
 * to use the local build copied into /public (works offline). Optional overrides for pointing the
 * widget at another stack: NEXT_PUBLIC_LURAN_ENV (production|staging), NEXT_PUBLIC_LURAN_API_BASE,
 * NEXT_PUBLIC_LURAN_CHAT_APP_URL.
 *
 * What it needs to really answer: a real tenant UUID + a `pk_live_...` public key whose config the
 * Luran API returns (GET <api>/widget/public/config/<tenantId>). The launcher only appears after
 * that config request succeeds; without it the widget silently stays hidden and the chat buttons
 * fall back to WhatsApp.
 */
import Script from "next/script";
import { useCallback } from "react";

const SRC = process.env.NEXT_PUBLIC_LURAN_WIDGET_SRC || "https://cdn.luranai.com/widget/v1/widget.js";

export function LuranWidget({ tenantId, publicKey }: { tenantId: string; publicKey: string }) {
  const start = useCallback(() => {
    const w = window.Luran;
    if (!w || w.isInitialized()) return;
    const opts: Record<string, unknown> = { tenantId, apiKey: publicKey };
    if (process.env.NEXT_PUBLIC_LURAN_ENV) opts.env = process.env.NEXT_PUBLIC_LURAN_ENV;
    if (process.env.NEXT_PUBLIC_LURAN_API_BASE) opts.apiBaseUrl = process.env.NEXT_PUBLIC_LURAN_API_BASE;
    if (process.env.NEXT_PUBLIC_LURAN_CHAT_APP_URL) opts.chatAppUrl = process.env.NEXT_PUBLIC_LURAN_CHAT_APP_URL;
    w.init(opts);
  }, [tenantId, publicKey]);

  return <Script id="luran-widget" src={SRC} strategy="afterInteractive" onLoad={start} onReady={start} />;
}

import type { WidgetConfig } from "../client/luran-widget";

/**
 * Chat-widget settings, read at RUNTIME on the server (the page that renders a site, including ISR renders) so a single
 * container image serves staging and production. Unset values keep the widget's own defaults (production CDN and API).
 * The NEXT_PUBLIC_* names are a development-only fallback; in a container they are baked at build time and not used.
 */
export function widgetConfig(env: Record<string, string | undefined> = process.env): WidgetConfig {
  const pick = (runtime: string | undefined, buildTime: string | undefined) => runtime?.trim() || buildTime?.trim() || undefined;
  return {
    src: pick(env.LURAN_WIDGET_SRC, env.NEXT_PUBLIC_LURAN_WIDGET_SRC),
    env: pick(env.LURAN_WIDGET_ENV, env.NEXT_PUBLIC_LURAN_ENV),
    apiBase: pick(env.LURAN_WIDGET_API_BASE, env.NEXT_PUBLIC_LURAN_API_BASE),
    chatAppUrl: pick(env.LURAN_WIDGET_CHAT_APP_URL, env.NEXT_PUBLIC_LURAN_CHAT_APP_URL),
  };
}

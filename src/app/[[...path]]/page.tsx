import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { isRendererHost, normalizeHost } from "@/api/host";
import { listSiteSlugs } from "../site-store";
import { LandingPage } from "../system-pages";

// Renderer hosts only (tenant hosts are rewritten to /t/<host> by the proxy): a landing page at "/".
export default async function Landing({ params }: { params: Promise<{ path?: string[] }> }) {
  const { path } = await params;
  const host = (await headers()).get("host");
  const h = normalizeHost(host);
  if ((path ?? []).length > 0 || !h || !isRendererHost(h)) notFound();
  return <LandingPage slugs={await listSiteSlugs()} host={host ?? "localhost"} />;
}

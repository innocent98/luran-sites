import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { SiteRenderer } from "@/blocks/site-renderer";
import { PreviewBridge } from "../preview-bridge";
import { listSiteSlugs, loadSite, slugFromHost } from "../site-store";
import { InvalidSpecPage, LandingPage } from "../system-pages";

type Params = { path?: string[] };
type Search = { [key: string]: string | string[] | undefined };

async function resolve(params: Promise<Params>) {
  const host = (await headers()).get("host");
  const { path } = await params;
  const slug = slugFromHost(host);
  const pageSlug = (path ?? []).join("/");
  return { host, slug, pageSlug };
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug, pageSlug } = await resolve(params);
  if (!slug) return { title: "Luran Sites" };
  const res = await loadSite(slug);
  if (res.status !== "ok") return { title: "Luran Sites" };
  const page = res.spec.pages.find((p) => p.slug === pageSlug);
  if (!page) return { title: res.spec.meta.name };
  const isHome = page.slug === "";
  return {
    title: isHome && res.spec.meta.tagline ? `${res.spec.meta.name}: ${res.spec.meta.tagline}` : `${page.title} · ${res.spec.meta.name}`,
    description: page.description ?? res.spec.meta.description,
  };
}

export default async function SitePage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  const { host, slug, pageSlug } = await resolve(params);
  const query = await searchParams;
  const preview = query.preview === "1";

  // Bare host (localhost:3100): a small landing page that lists the sites on disk.
  if (!slug) return <LandingPage slugs={await listSiteSlugs()} host={host ?? "localhost:3100"} />;

  const res = await loadSite(slug);
  if (res.status === "not_found") notFound();
  if (res.status === "invalid") return <InvalidSpecPage slug={slug} issues={res.issues} />;

  const spec = res.spec;
  const page = spec.pages.find((p) => p.slug === pageSlug);
  if (!page) notFound();

  return preview ? (
    <PreviewBridge initialSpec={spec} pageSlug={page.slug} />
  ) : (
    <SiteRenderer spec={spec} pageSlug={page.slug} />
  );
}

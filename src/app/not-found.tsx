import { headers } from "next/headers";
import { loadSite, slugFromHost } from "./site-store";
import { UnknownSitePage } from "./system-pages";

/** A 404 on a real site says "that page"; a 404 on an unknown subdomain says "no site here". */
export default async function NotFound() {
  const slug = slugFromHost((await headers()).get("host"));
  const res = slug ? await loadSite(slug) : null;
  return res?.status === "ok" ? <UnknownSitePage kind="page" name={res.spec.meta.name} /> : <UnknownSitePage kind="site" />;
}

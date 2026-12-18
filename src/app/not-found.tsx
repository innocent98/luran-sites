import { UnknownSitePage } from "./system-pages";

/** Reached for a missing page on a real site (tenant routes) and for any unknown path on a renderer host. */
export default function NotFound() {
  return <UnknownSitePage kind="page" />;
}

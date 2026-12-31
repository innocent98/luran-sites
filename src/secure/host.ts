/**
 * A site's SECURE address: the host where Luran's own pages live (checkout), with no script and nothing the tenant or the AI wrote.
 *   <slug>--secure.<sites domain>     always there (a slug cannot contain `--`, so no site can ever be this name)
 *   secure.<customer domain>          when the owner added the record (the API refuses `secure.` names as public domains)
 * `host` is a normalised hostname (normalizeHost). The API decides WHICH site it is (peekSecureHost); this only says which
 * rules the host lives under.
 */
import { sitesDomain } from "@/api/config";

export function isSecureHost(host: string): boolean {
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (labels[0].endsWith("--secure")) return true;
  // Two names starting with `secure` are ordinary public sites: a platform slug `secure`, and the apex `secure.com` (which the API
  // lets a customer connect). Neither is ever a secure address: those are `secure.` IN FRONT of a customer's domain.
  return labels[0] === "secure" && labels.length >= 3 && host !== `secure.${sitesDomain()}`;
}

/**
 * Whether a host may also be an ordinary website, so that "no secure address here" means "look for the public site". A `secure.`
 * name may be a customer's own domain (`secure.com.ng` is an apex); a `--secure` label cannot, as no slug holds `--`.
 */
export const mayBeWebsite = (host: string): boolean => !host.split(".")[0].endsWith("--secure");

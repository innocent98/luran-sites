/** Header and footer: the site frame. Server components; the mobile menu is CSS-only (checkbox). */
import type { SiteSpec } from "@/spec";
import { pageHref, whatsappHref } from "./lib/actions";
import { SocialIcon } from "./lib/social-icons";
import { safeHref, telHref } from "./lib/url-guard";
import { OpenNow } from "./client/open-now";
import { reportUrl } from "./lib/forms";
import { Btn, Img, type Ctx } from "./ui";

const SOCIAL_LABEL: Record<SiteSpec["contact"]["social"][number]["network"], string> = {
  instagram: "Instagram", facebook: "Facebook", x: "X", tiktok: "TikTok", youtube: "YouTube", linkedin: "LinkedIn",
};

export function SiteHeader({ ctx }: { ctx: Ctx }) {
  const { site, page, preview } = ctx;
  return (
    <header className="hdr" data-tone="default">
      <div className="hdr__in wrap">
        <a className="brand" href={pageHref("", preview)}>
          {site.meta.logo ? <Img image={site.meta.logo} className="brand__logo" eager sizes="96px" /> : null}
          <span className="brand__name">{site.meta.name}</span>
        </a>
        <input id="nav-toggle" className="hdr__toggle" type="checkbox" aria-label="Open menu" />
        <label className="hdr__burger" htmlFor="nav-toggle" aria-hidden="true">
          <span />
          <span />
        </label>
        <nav className="hdr__nav" aria-label="Main">
          {site.nav.map((n) => (
            <a key={n.pageSlug} href={pageHref(n.pageSlug, preview)} aria-current={n.pageSlug === page.slug ? "page" : undefined}>
              {n.label}
            </a>
          ))}
        </nav>
        <div className="hdr__cta">
          <Btn cta={site.headerCta} ctx={ctx} kind="primary" />
        </div>
      </div>
    </header>
  );
}

export function SiteFooter({ ctx }: { ctx: Ctx }) {
  const { site, preview } = ctx;
  const c = site.contact;
  const tel = telHref(c.phone);
  const mail = c.email ? safeHref(`mailto:${c.email}`) : null;
  const wa = c.whatsapp ? whatsappHref(c.whatsapp) : null;
  const tone = { atelier: "default", pulse: "inverted", bloom: "primary", slate: "surface" }[site.theme.style] as "default";
  const socials = c.social.map((s) => ({ ...s, safe: safeHref(s.url) })).filter((s) => s.safe);

  return (
    <footer className="ftr" data-tone={tone}>
      <div className="wrap">
        <div className="ftr__grid">
          <div className="ftr__brand">
            <p className="ftr__name">{site.meta.name}</p>
            {site.meta.tagline ? <p className="ftr__tag">{site.meta.tagline}</p> : null}
            {socials.length > 0 && (
              <ul className="ftr__social">
                {socials.map((s) => {
                  return (
                    <li key={s.network}>
                      <a href={s.safe!} target="_blank" rel="noopener noreferrer" aria-label={SOCIAL_LABEL[s.network]}>
                        <SocialIcon network={s.network} />
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {site.nav.length > 0 && (
            <nav className="ftr__col" aria-label="Footer">
              <p className="ftr__h">Explore</p>
              <ul>
                {site.nav.map((n) => (
                  <li key={n.pageSlug}>
                    <a href={pageHref(n.pageSlug, preview)}>{n.label}</a>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          <div className="ftr__col">
            <p className="ftr__h">Talk to us</p>
            <ul>
              {wa ? (
                <li>
                  <a href={wa} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                </li>
              ) : null}
              {tel && c.phone ? (
                <li>
                  <a href={tel}>{c.phone}</a>
                </li>
              ) : null}
              {mail && c.email ? (
                <li>
                  <a href={mail}>{c.email}</a>
                </li>
              ) : null}
              {c.address ? <li className="ftr__addr">{c.address}</li> : null}
            </ul>
          </div>
          {c.hours.length > 0 && (
            <div className="ftr__col">
              <p className="ftr__h">Opening hours</p>
              {ctx.bound.hours && ctx.bound.hours.weekly.length ? <OpenNow hours={ctx.bound.hours} /> : null}
              <dl className="hours">
                {c.hours.map((h, i) => (
                  <div key={i}>
                    <dt>{h.days}</dt>
                    <dd>{h.hours}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>
        <div className="ftr__base">
          <p>
            © {new Date().getFullYear()} {site.meta.name}
            {site.footer.note ? <span className="ftr__note">{site.footer.note}</span> : null}
          </p>
          {ctx.host && !preview ? (
            <a className="ftr__report" href={reportUrl(ctx.host)} target="_blank" rel="noopener noreferrer nofollow">
              Report this site
            </a>
          ) : null}
          {site.footer.showPoweredBy ? (
            <a className="ftr__luran" href="https://luranai.com" target="_blank" rel="noopener noreferrer">
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="M5 11V5h1.8v4.6H11V11z" fill="currentColor" />
              </svg>
              <span>Powered by Luran</span>
            </a>
          ) : null}
        </div>
      </div>
    </footer>
  );
}

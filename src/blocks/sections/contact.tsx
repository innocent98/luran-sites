import type { Section } from "@/spec";
import { Clock, Mail, MapPin, Phone } from "lucide-react";
import { whatsappHref } from "../lib/actions";
import { safeHref, telHref } from "../lib/url-guard";
import { OpenNow } from "../client/open-now";
import { ActionBtn, Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "contact" }>;

export function Contact({ s, ctx }: { s: S; ctx: Ctx }) {
  const c = ctx.site.contact;
  const tel = telHref(c.phone);
  const mail = c.email ? safeHref(`mailto:${c.email}`) : null;
  const waLink = c.whatsapp ? whatsappHref(c.whatsapp, `Hi ${ctx.site.meta.name}, `) : null;
  const mapHref = c.address ? safeHref(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.address)}`) : null;

  const details = (
    <ul className="contact__list">
      {c.address ? (
        <li>
          <MapPin size={19} strokeWidth={1.6} aria-hidden="true" />
          <div>
            <p className="contact__label">Visit</p>
            <p>{c.address}</p>
            {s.showMap && mapHref ? (
              <a className="link" href={mapHref} target="_blank" rel="noopener noreferrer">
                Open in Google Maps
              </a>
            ) : null}
          </div>
        </li>
      ) : null}
      {tel && c.phone ? (
        <li>
          <Phone size={19} strokeWidth={1.6} aria-hidden="true" />
          <div>
            <p className="contact__label">Call</p>
            <a className="link" href={tel}>{c.phone}</a>
          </div>
        </li>
      ) : null}
      {mail && c.email ? (
        <li>
          <Mail size={19} strokeWidth={1.6} aria-hidden="true" />
          <div>
            <p className="contact__label">Email</p>
            <a className="link" href={mail}>{c.email}</a>
          </div>
        </li>
      ) : null}
      {s.showHours && c.hours.length > 0 ? (
        <li>
          <Clock size={19} strokeWidth={1.6} aria-hidden="true" />
          <div>
            <p className="contact__label">Hours</p>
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
        </li>
      ) : null}
    </ul>
  );

  const actions = (
    <div className="actions">
      {s.showWhatsappButton && waLink ? (
        <ActionBtn label="Message on WhatsApp" action={{ kind: "whatsapp", message: `Hi ${ctx.site.meta.name}, ` }} ctx={ctx} kind="primary" />
      ) : null}
      {s.showChatButton ? <ActionBtn label="Ask our AI assistant" action={{ kind: "chat" }} ctx={ctx} kind="secondary" /> : null}
    </div>
  );

  return (
    <SectionShell s={s} className={`contact contact--${s.variant}`}>
      <div className="contact__grid">
        <div className="contact__intro">
          <Head eyebrow={s.eyebrow} heading={s.heading} sub={s.body} />
          {actions}
        </div>
        <div className="contact__card">{details}</div>
      </div>
    </SectionShell>
  );
}

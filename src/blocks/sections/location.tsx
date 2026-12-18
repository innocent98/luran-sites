import type { Section } from "@/spec";
import { Clock, MapPin, ParkingCircle } from "lucide-react";
import { safeHref } from "../lib/url-guard";
import { OpenNow } from "../client/open-now";
import { Btn, Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "location" }>;

/** Directions without a map embed: no third-party iframe, so nothing loads or tracks until the visitor taps the link. */
export function Location({ s, ctx }: { s: S; ctx: Ctx }) {
  const c = ctx.site.contact;
  const mapHref = c.address ? safeHref(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.address)}`) : null;
  const hasHours = s.showHours && c.hours.length > 0;
  return (
    <SectionShell s={s} className={`loc loc--${s.variant}`}>
      <div className="loc__grid">
        <div className="loc__intro">
          <Head eyebrow={s.eyebrow} heading={s.heading} sub={s.body} />
          {s.directions.length > 0 ? (
            <div className="loc__ways">
              <h3 className="loc__sub">Getting here</h3>
              <ol className="loc__steps">
                {s.directions.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
        <div className="loc__card">
          {c.address ? (
            <div className="loc__row">
              <MapPin size={19} strokeWidth={1.6} aria-hidden="true" />
              <div>
                <p className="contact__label">Address</p>
                <p className="loc__address">{c.address}</p>
                {s.landmark ? <p className="loc__landmark">{s.landmark}</p> : null}
                {s.showMapsLink && mapHref ? (
                  <a className="link" href={mapHref} target="_blank" rel="noopener noreferrer">Open in Google Maps</a>
                ) : null}
              </div>
            </div>
          ) : null}
          {s.parking ? (
            <div className="loc__row">
              <ParkingCircle size={19} strokeWidth={1.6} aria-hidden="true" />
              <div>
                <p className="contact__label">Parking</p>
                <p>{s.parking}</p>
              </div>
            </div>
          ) : null}
          {hasHours ? (
            <div className="loc__row">
              <Clock size={19} strokeWidth={1.6} aria-hidden="true" />
              <div>
                <p className="contact__label">Opening hours</p>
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
            </div>
          ) : null}
          {s.cta ? (
            <div className="actions loc__cta">
              <Btn cta={s.cta} ctx={ctx} kind="primary" />
            </div>
          ) : null}
        </div>
      </div>
    </SectionShell>
  );
}

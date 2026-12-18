import type { Section } from "@/spec";
import { Head, Img, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "team" }>;

/** Up to two initials, used when a person has no photo. */
export function initials(name: string): string {
  const parts = name.replace(/\b(dr|mr|mrs|ms|prof|chief|barr|engr)\.?\s/gi, "").trim().split(/\s+/).filter(Boolean);
  const letters = [parts[0], parts.length > 1 ? parts[parts.length - 1] : ""].map((p) => (p ? Array.from(p)[0] : "")).join("");
  return letters.toUpperCase();
}

export function Team({ s }: { s: S; ctx: Ctx }) {
  return (
    <SectionShell s={s} className={`team team--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} sub={s.subheading} />
      <ul className="team__members" data-count={s.members.length}>
        {s.members.map((m, i) => (
          <li key={i} className="team__member">
            <div className="team__photo">
              {m.image ? <Img image={m.image} sizes="(max-width: 700px) 50vw, 320px" /> : <span className="team__initials" aria-hidden="true">{initials(m.name)}</span>}
            </div>
            <div className="team__text">
              <h3>{m.name}</h3>
              <p className="team__role">{m.role}</p>
              {m.bio ? <p className="team__bio">{m.bio}</p> : null}
            </div>
          </li>
        ))}
      </ul>
    </SectionShell>
  );
}

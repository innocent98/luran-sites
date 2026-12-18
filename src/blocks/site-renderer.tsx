// TEMPORARY stub: replaced by the real block renderer in the next commit.
import type { SiteSpec } from "@/spec";

export function SiteRenderer({ spec, pageSlug, preview }: { spec: SiteSpec; pageSlug: string; preview?: boolean }) {
  const page = spec.pages.find((p) => p.slug === pageSlug) ?? spec.pages[0];
  return (
    <div className="lsite" data-style={spec.theme.style} data-preview={preview ? "1" : undefined}>
      <main>
        {page.sections.map((s) => (
          <section key={s.id} data-section-id={s.id} data-section-type={s.type} style={{ padding: 48 }}>
            <h2>{"heading" in s ? s.heading : s.type}</h2>
          </section>
        ))}
      </main>
    </div>
  );
}

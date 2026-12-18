/**
 * Friendly system pages: unknown site (404), unknown page, invalid spec, landing.
 * Never show a stack trace or raw error; the invalid-spec page lists plain-language issues only.
 */
import Link from "next/link";
import type { ReactNode } from "react";

const wrap: React.CSSProperties = {
  minHeight: "100vh",
  display: "grid",
  placeItems: "center",
  padding: "48px 24px",
  background: "#f6f4ef",
  color: "#17171a",
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
};
const card: React.CSSProperties = { maxWidth: 560, width: "100%" };

function Shell({ children }: { children: ReactNode }) {
  return (
    <div style={wrap}>
      <div style={card}>
        <p style={{ fontSize: 12, letterSpacing: "0.2em", textTransform: "uppercase", color: "#6b6b66", margin: "0 0 28px" }}>
          Luran Sites
        </p>
        {children}
      </div>
    </div>
  );
}

const h1: React.CSSProperties = { fontSize: "clamp(2rem, 6vw, 3rem)", lineHeight: 1.05, margin: "0 0 16px", fontWeight: 600, letterSpacing: "-0.02em" };
const p: React.CSSProperties = { fontSize: 17, lineHeight: 1.6, color: "#4a4a45", margin: "0 0 24px" };

export function UnknownSitePage({ kind, name }: { kind: "site" | "page"; name?: string }) {
  return (
    <Shell>
      <h1 style={h1}>{kind === "site" ? "There's no site at this address" : "That page doesn't exist"}</h1>
      <p style={p}>
        {kind === "site"
          ? "Check the link you were given. The site may have moved, or it may not have been published yet."
          : `We couldn't find that page on ${name ?? "this site"}. Try the home page.`}
      </p>
      <Link href="/" style={{ color: "#17171a", fontWeight: 600 }}>
        Go to the home page
      </Link>
    </Shell>
  );
}

export function InvalidSpecPage({ slug, issues }: { slug: string; issues: { path: string; message: string }[] }) {
  return (
    <Shell>
      <h1 style={h1}>This site needs a quick fix</h1>
      <p style={p}>
        The design for <strong>{slug}</strong> has a problem, so we are not showing it until it is corrected. Nothing is lost.
      </p>
      <ul style={{ ...p, paddingLeft: 20, fontSize: 14 }}>
        {issues.map((i, n) => (
          <li key={n}>
            <code style={{ background: "#ebe8e0", padding: "1px 6px", borderRadius: 4 }}>{i.path}</code> {i.message}
          </li>
        ))}
      </ul>
    </Shell>
  );
}

export function LandingPage({ slugs, host }: { slugs: string[]; host: string }) {
  const port = host.includes(":") ? `:${host.split(":")[1]}` : "";
  const base = host.split(":")[0];
  return (
    <Shell>
      <h1 style={h1}>Sites on this server</h1>
      <p style={p}>Each site is served from its own subdomain. Pick one:</p>
      <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 10 }}>
        {slugs.map((s) => (
          <li key={s}>
            <a
              href={`http://${s}.${base}${port}`}
              style={{ display: "block", padding: "14px 18px", border: "1px solid #d9d5c9", borderRadius: 10, color: "#17171a", textDecoration: "none", background: "#fff" }}
            >
              <strong>{s}</strong>
              <span style={{ color: "#6b6b66" }}>{`.${base}${port}`}</span>
            </a>
          </li>
        ))}
        {slugs.length === 0 && <li style={p}>No sites yet. Add a spec to the sites folder.</li>}
      </ul>
    </Shell>
  );
}

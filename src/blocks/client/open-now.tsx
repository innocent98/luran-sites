"use client";
import { useEffect, useState } from "react";
import type { Bound } from "@/api/schema";
import { openStatus } from "../lib/bound";

/** Server HTML is cached for up to a minute, so "open now" is computed in the browser after hydration. */
export function OpenNow({ hours }: { hours: NonNullable<Bound["hours"]> }) {
  const [s, setS] = useState<{ open: boolean; text: string } | null>(null);
  useEffect(() => {
    const tick = () => setS(openStatus(hours, new Date()));
    tick();
    const t = setInterval(tick, 60_000);
    return () => clearInterval(t);
  }, [hours]);
  if (!s) return null;
  return (
    <p className="opennow" data-open={s.open ? "1" : "0"} role="status">
      <span className="opennow__dot" aria-hidden="true" />
      {s.text}
    </p>
  );
}

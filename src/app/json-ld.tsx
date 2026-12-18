import { safeJson } from "./seo";

/** Structured data as a text child of <script>: no dangerouslySetInnerHTML (React neutralises `</script`, and safeJson removes every `<`). */
export function JsonLd({ data }: { data: unknown[] }) {
  return (
    <>
      {data.map((d, i) => (
        <script key={i} type="application/ld+json">
          {safeJson(d)}
        </script>
      ))}
    </>
  );
}

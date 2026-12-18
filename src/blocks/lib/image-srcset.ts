/**
 * Responsive image candidates for tenant images, WITHOUT an image proxy: we only rewrite URLs of CDNs
 * that resize on the URL itself, so the renderer never fetches or transforms arbitrary hosts (no SSRF,
 * no `remotePatterns` allow-list to maintain). Anything else is served as given (no srcset).
 *
 * Input is always a URL that already passed `safeImageSrc`. Output URLs keep https and the same host.
 */

export const SRCSET_WIDTHS = [320, 480, 640, 800, 1024, 1280, 1600] as const;

type Rewriter = (url: URL, width: number) => string | null;

/** picsum.photos: /seed/<s>/<w>/<h> | /id/<n>/<w>/<h> | /<w>/<h>. Keeps the aspect ratio. */
const picsum: Rewriter = (url, width) => {
  const m = url.pathname.match(/^(.*?)\/(\d{2,4})\/(\d{2,4})$/);
  if (!m) return null;
  const w0 = Number(m[2]);
  const h0 = Number(m[3]);
  if (width >= w0) return null;
  const out = new URL(url.toString());
  out.pathname = `${m[1]}/${width}/${Math.max(1, Math.round((h0 * width) / w0))}`;
  return out.toString();
};

/** Cloudinary delivery URLs: insert a width transformation right after /upload/. */
const cloudinary: Rewriter = (url, width) => {
  const i = url.pathname.indexOf("/image/upload/");
  if (i < 0) return null;
  const at = i + "/image/upload/".length;
  const out = new URL(url.toString());
  out.pathname = `${url.pathname.slice(0, at)}w_${width},c_limit,q_auto,f_auto/${url.pathname.slice(at)}`;
  return out.toString();
};

/** Unsplash imgix URLs: `w` param plus automatic format and quality. */
const unsplash: Rewriter = (url, width) => {
  const out = new URL(url.toString());
  out.searchParams.set("w", String(width));
  out.searchParams.set("q", "75");
  out.searchParams.set("auto", "format");
  out.searchParams.set("fit", "max");
  return out.toString();
};

const REWRITERS: [RegExp, Rewriter][] = [
  [/^picsum\.photos$/, picsum],
  [/^res\.cloudinary\.com$/, cloudinary],
  [/^images\.unsplash\.com$/, unsplash],
];

/** `srcset` for an https image URL on a known resizing CDN, or undefined. */
export function imageSrcSet(src: string): string | undefined {
  if (!/^https:\/\//i.test(src)) return undefined;
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return undefined;
  }
  const rule = REWRITERS.find(([host]) => host.test(url.hostname.toLowerCase()));
  if (!rule) return undefined;
  const parts: string[] = [];
  for (const w of SRCSET_WIDTHS) {
    const u = rule[1](url, w);
    if (u) parts.push(`${u} ${w}w`);
  }
  // picsum drops widths >= the original's own size, so add the original as the largest candidate.
  if (rule[1] === picsum) {
    const m = url.pathname.match(/\/(\d{2,4})\/\d{2,4}$/);
    if (m) parts.push(`${url.toString()} ${m[1]}w`);
  }
  return parts.length ? parts.join(", ") : undefined;
}

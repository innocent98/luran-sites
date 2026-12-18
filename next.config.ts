import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async headers() {
    // public/fonts files are content-hashed by scripts/gen-fonts.py, so they can be cached forever.
    return [{ source: "/fonts/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

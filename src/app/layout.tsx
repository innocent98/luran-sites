import type { Metadata, Viewport } from "next";
import "../theme/base.css";
import "../theme/blocks.css";
import "../theme/families.css";

export const metadata: Metadata = {
  title: "Luran Sites",
  description: "Websites built with Luran.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

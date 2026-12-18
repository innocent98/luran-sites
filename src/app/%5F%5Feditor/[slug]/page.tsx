import { EditorClient } from "./editor-client";

export const metadata = { title: "Luran Sites editor", robots: { index: false } };

export default async function EditorPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <EditorClient slug={slug} />;
}

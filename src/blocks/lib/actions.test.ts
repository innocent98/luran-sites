// Run: npx tsx --test src/blocks/lib/*.test.ts   (node:test, no extra dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageHref, resolveAction, whatsappHref, withPreview, type ActionContext } from "./actions";

function ctx(over: { contact?: Record<string, string>; chatEnabled?: boolean; pageSlug?: string; preview?: boolean } = {}): ActionContext {
  return {
    pageSlug: over.pageSlug ?? "",
    preview: over.preview,
    site: {
      contact: { whatsapp: "2348100000001", phone: "+234 810 000 0001", ...(over.contact ?? {}) },
      chat: { enabled: over.chatEnabled ?? true },
      pages: [
        { slug: "", sections: [{ id: "hero" }, { id: "contact" }] },
        { slug: "shop", sections: [{ id: "grid" }] },
      ],
    },
  } as unknown as ActionContext;
}

test("whatsapp builds a wa.me link with the encoded message", () => {
  const r = resolveAction({ kind: "whatsapp", message: "Hi, I'd like 2 & more" }, ctx());
  assert.deepEqual(r, { kind: "href", href: "https://wa.me/2348100000001?text=Hi%2C%20I'd%20like%202%20%26%20more", external: true });
});

test("whatsapp without a message has no query string", () => {
  assert.equal(whatsappHref("2348100000001"), "https://wa.me/2348100000001");
});

test("whatsapp resolves to null when the site has no valid number (no dead buttons)", () => {
  assert.equal(resolveAction({ kind: "whatsapp" }, ctx({ contact: { whatsapp: "" } })), null);
  assert.equal(resolveAction({ kind: "whatsapp" }, ctx({ contact: { whatsapp: "+234-bad" } })), null);
});

test("call resolves to tel: and is null without a usable phone", () => {
  assert.deepEqual(resolveAction({ kind: "call" }, ctx()), { kind: "href", href: "tel:+2348100000001", external: false });
  assert.equal(resolveAction({ kind: "call" }, ctx({ contact: { phone: "n/a" } })), null);
});

test("link: https is external, relative is internal, javascript: is dropped", () => {
  assert.deepEqual(resolveAction({ kind: "link", href: "https://example.com" }, ctx()), { kind: "href", href: "https://example.com", external: true });
  assert.deepEqual(resolveAction({ kind: "link", href: "/shop" }, ctx()), { kind: "href", href: "/shop", external: false });
  assert.equal(resolveAction({ kind: "link", href: "javascript:alert(1)" } as never, ctx()), null);
});

test("anchor stays #id on its own page and gains the page path from another page", () => {
  assert.deepEqual(resolveAction({ kind: "anchor", sectionId: "contact" }, ctx({ pageSlug: "" })), { kind: "href", href: "#contact", external: false });
  assert.deepEqual(resolveAction({ kind: "anchor", sectionId: "grid" }, ctx({ pageSlug: "" })), { kind: "href", href: "/shop#grid", external: false });
  assert.deepEqual(resolveAction({ kind: "anchor", sectionId: "hero" }, ctx({ pageSlug: "shop" })), { kind: "href", href: "/#hero", external: false });
});

test("anchor to a section that does not exist resolves to null", () => {
  assert.equal(resolveAction({ kind: "anchor", sectionId: "nope" }, ctx()), null);
});

test("chat opens the widget (with the optional prompt) only when chat is enabled", () => {
  assert.deepEqual(resolveAction({ kind: "chat", prompt: "Do you deliver?" }, ctx()), { kind: "chat", prompt: "Do you deliver?" });
  assert.equal(resolveAction({ kind: "chat" }, ctx({ chatEnabled: false })), null);
});

test("preview mode keeps internal links in preview, leaves external ones alone", () => {
  assert.equal(withPreview("/shop", true), "/shop?preview=1");
  assert.equal(withPreview("/shop?x=1#a", true), "/shop?x=1&preview=1#a");
  assert.equal(withPreview("/shop", false), "/shop");
  assert.equal(withPreview("https://example.com", true), "https://example.com");
  assert.equal(withPreview("#a", true), "#a");
  assert.equal(pageHref("", true), "/?preview=1");
  assert.equal(pageHref("shop", true), "/shop?preview=1");
  assert.deepEqual(resolveAction({ kind: "anchor", sectionId: "grid" }, ctx({ preview: true })), { kind: "href", href: "/shop?preview=1#grid", external: false });
});

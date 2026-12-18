/**
 * Minimal Anthropic Messages API adapter that LOOKS like the slice of the OpenAI client `proposeEdit` uses
 * (`chat.completions.create`), so Claude goes through exactly the same validation, apply and safety pipeline.
 * Only what the critique needs: system prompt, text and base64 image parts, a text reply, token usage.
 * The key is read by the caller from the environment and is never logged; errors carry the HTTP status only.
 */
import type OpenAI from "openai";

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type Msg = { role: "system" | "user" | "assistant"; content: string | Part[] };

export class AnthropicHttpError extends Error {
  constructor(public readonly status: number) {
    super(`anthropic request failed with HTTP ${status}`);
    this.name = "AnthropicHttpError";
  }
}

function toBlocks(content: string | Part[]): unknown[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return content.map((p) => {
    if (p.type === "text") return { type: "text", text: p.text };
    const m = /^data:(image\/[a-z+.-]+);base64,([\s\S]*)$/.exec(p.image_url.url);
    if (!m) throw new Error("only base64 data URLs are supported as images");
    return { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } };
  });
}

export function anthropicClient(apiKey: string, opts: { fetchImpl?: typeof fetch; baseUrl?: string; maxTokens?: number } = {}): OpenAI {
  const doFetch = opts.fetchImpl ?? fetch;
  const create = async (params: { model: string; messages: Msg[]; response_format?: unknown }) => {
    const system = params.messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : "")).join("\n\n");
    const body = {
      model: params.model,
      max_tokens: opts.maxTokens ?? 3000,
      system: params.response_format ? `${system}\n\nReply with the single JSON object only, no prose and no code fences.` : system,
      messages: params.messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: toBlocks(m.content) })),
    };
    const res = await doFetch(`${opts.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new AnthropicHttpError(res.status);
    const j = (await res.json()) as { content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
    const text = (j.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
    return { choices: [{ message: { content: text } }], usage: { prompt_tokens: j.usage?.input_tokens ?? 0, completion_tokens: j.usage?.output_tokens ?? 0 } };
  };
  return { chat: { completions: { create } } } as unknown as OpenAI;
}

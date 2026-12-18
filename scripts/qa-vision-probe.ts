/**
 * Which models on the local OpenAI key accept images, and read them correctly? Sends a 96x96 PNG (left half blue,
 * right half red, a white diagonal) and asks which colour is on the left. Writes docs/qa/vision-probe.json.
 *   OPENAI_API_KEY=... npx tsx scripts/qa-vision-probe.ts [model ...]
 */
import { writeFileSync } from "node:fs";
import OpenAI from "openai";
import { PNG } from "pngjs";

const MODELS = process.argv.slice(2).length ? process.argv.slice(2) : ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1", "gpt-5.4-nano", "gpt-5.4-mini", "gpt-5.5", "gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.3-astra"];
const reasoning = (m: string) => ["o1", "o3", "o4", "gpt-5", "gpt-6"].some((p) => m.startsWith(p));

function png(): string {
  const p = new PNG({ width: 96, height: 96 });
  for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
    const i = (y * 96 + x) * 4;
    const diag = Math.abs(x - y) < 3;
    const [r, g, b] = diag ? [255, 255, 255] : x < 48 ? [20, 40, 220] : [220, 30, 30];
    p.data[i] = r; p.data[i + 1] = g; p.data[i + 2] = b; p.data[i + 3] = 255;
  }
  return PNG.sync.write(p).toString("base64");
}

async function main() {
  const client = new OpenAI();
  const img = `data:image/png;base64,${png()}`;
  const out: unknown[] = [];
  for (const model of MODELS) {
    const t0 = Date.now();
    try {
      const res = await client.chat.completions.create({
        model,
        messages: [{ role: "user", content: [{ type: "text", text: 'Which colour fills the LEFT half of this image? Answer with JSON {"left":"<colour>"}.' }, { type: "image_url", image_url: { url: img, detail: "low" } }] }],
        response_format: { type: "json_object" },
        ...(reasoning(model) ? { max_completion_tokens: 600, reasoning_effort: "low" as const } : { max_tokens: 60 }),
      });
      const text = res.choices[0].message.content ?? "";
      out.push({ model, accepted: true, correct: /blue/i.test(text), answer: text.slice(0, 80), inTokens: res.usage?.prompt_tokens, outTokens: res.usage?.completion_tokens, ms: Date.now() - t0 });
    } catch (e) {
      const err = e as { status?: number; message?: string };
      out.push({ model, accepted: false, status: err.status, error: (err.message ?? "").slice(0, 160), ms: Date.now() - t0 });
    }
    console.log(JSON.stringify(out[out.length - 1]));
  }
  writeFileSync("docs/qa/vision-probe.json", JSON.stringify({ at: new Date().toISOString(), results: out }, null, 1));
}
main();

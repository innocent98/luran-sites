/**
 * Model providers for the critique loop. The loop only needs "given a spec, an instruction and screenshots, return a
 * ProposeResult" (validated EditOps through the same engine and safety filters as the chat editor).
 */
import OpenAI from "openai";
import { proposeEdit, type ProposeResult } from "../../edit/propose";
import type { SiteSpec } from "../../spec";

export type CritiqueArgs = { spec: SiteSpec; instruction: string; images: string[]; extraSystem: string };

export interface CritiqueProvider {
  id: string;
  model: string;
  /** false = never exercised against the real API in this repo. */
  tested: boolean;
  critique(args: CritiqueArgs): Promise<ProposeResult>;
}

export function openAiProvider(model: string, client?: OpenAI): CritiqueProvider {
  return {
    id: `openai:${model}`,
    model,
    tested: true,
    critique: (a) => proposeEdit({ spec: a.spec, instruction: a.instruction, images: a.images, extraSystem: a.extraSystem, fullContext: true, model, client }),
  };
}

/**
 * UNTESTED placeholder: no Anthropic key was available (open item O5). Wiring it needs (1) a Messages API call with
 * image blocks (base64) and the same JSON-only reply contract, (2) the reply fed through classify/validate/applyEditOps
 * exactly as proposeEdit does (extract that tail from propose.ts into a shared function first), (3) the price in
 * src/edit/pricing.ts. Until then it refuses loudly instead of pretending.
 */
export function claudeProvider(model = "claude-sonnet-5-5"): CritiqueProvider {
  return {
    id: `anthropic:${model}`,
    model,
    tested: false,
    critique: async () => {
      throw new Error("Claude provider is not implemented/tested: ANTHROPIC_API_KEY (O5) was not available when this harness was built");
    },
  };
}

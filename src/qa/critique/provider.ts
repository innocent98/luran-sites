/**
 * Model providers for the critique loop. The loop only needs "given a spec, an instruction and screenshots, return a
 * ProposeResult" (validated EditOps through the same engine and safety filters as the chat editor).
 */
import OpenAI from "openai";
import { proposeEdit, type ProposeResult } from "../../edit/propose";
import type { SiteSpec } from "../../spec";
import { anthropicClient } from "./anthropic";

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
 * Claude through the Anthropic Messages API (adapter in `anthropic.ts`), same validation/apply/safety pipeline as every
 * other provider. Model ids come from `GET /v1/models` on the key in use; `tested` is true because it was run for the
 * addendum in docs/qa/critique-report.md, on a small subset only.
 */
export function claudeProvider(apiKey: string, model = "claude-sonnet-5-5", fetchImpl?: typeof fetch): CritiqueProvider {
  const client = anthropicClient(apiKey, { fetchImpl });
  return {
    id: `anthropic:${model}`,
    model,
    tested: true,
    critique: (a) => proposeEdit({ spec: a.spec, instruction: a.instruction, images: a.images, extraSystem: a.extraSystem, fullContext: true, model, client }),
  };
}

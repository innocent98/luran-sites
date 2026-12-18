# API spend log (stream QA and the edit loop)

Two sources, and they disagree where it matters:
- **Result files** (`docs/spike/c-eval-*.json`, `docs/qa/critique/**`): real token counts from the API `usage` fields, but **USD is my estimate** at assumed prices.
- **OpenAI dashboard, Luran project, read by the lead on 2026-12-18: $7.16 total.** This is the authority. It covers every session that uses the project key (the backend, the stream B spike and others as well as mine), so it cannot be split by session; only the rows below that my own files account for are mine.

## Dashboard against my estimate
| Model | Dashboard | My estimate (files) | Reading |
|---|---|---|---|
| gpt-5.5 (judge) | **$3.41** | about $1.39 (guessed $1.25 / $10 per 1M) | **My guess was too low by a factor of about 2.5.** Logged judge usage: 936k input and 21k output tokens over 119 calls (v1 56, v2 53, addendum 10). If all of the $3.41 is my judge, the effective rate is about $3.1 in / $24.5 out per 1M, not $1.25 / $10. I do not know the real list price; `spend-guard.ts` uses this derived rate (not official). |
| gpt-4.1 | $2.29 | $2.29 for Q3 v1 + v2 (49 and 53 calls at the assumed $2 / $8) | matches, so the assumed price was right. **Note:** my earlier edit-loop eval also used gpt-4.1 (about $0.50 est.) and is not visible in this figure, so the dashboard window or key may not include it |
| gpt-6-luna | $0.57 | about $0.15 mine | other sessions also use luna (generation spike, backend); the rest is not mine |
| gpt-4.1-mini | $0.48 | about $0.10 mine (edit-loop eval) | same: shared project |
| gpt-4o, 4o-mini, 5.4-mini, 5.4-nano, 6.x probes | small | under $0.01 (my one-image probe, 11 models, 11 calls) | not separable |

**Why the judge was so far off, and one claim I could not confirm.** The lead's note says hidden reasoning tokens are billed but absent from my counts. In my code the count is `usage.completion_tokens`, which on the Chat Completions API normally includes reasoning tokens, so I can neither confirm nor rule it out from the files (the judge ran with `reasoning_effort: low`). What I can say: (1) the price I used was a guess, and the dashboard says it was low; (2) failed or dropped calls that the SDK retried (`maxRetries: 4`, and several network resets during v1/v2) are billed if they completed server-side but appear in no file; (3) gpt-5.5 was the most expensive model I used and I chose it as judge without checking its price. Treat the dashboard figure, not the files, as the cost of the work.

## What my files account for (tokens real, USD estimated)
| Work | Model | Calls | Input tok | Output tok | Est. USD | Price basis |
|---|---|---|---|---|---|---|
| Edit-loop eval (28 + 12 + 12 instructions x 3 models) | gpt-6-luna | 52 | 227,545 | 6,120 | 0.026 | real |
| | gpt-4.1 | 52 | 235,341 | 3,876 | 0.50 | assumed |
| | gpt-4.1-mini | 52 | 234,229 | 3,716 | 0.10 | assumed |
| Vision probe (11 models, one tiny image each) | 11 models | 11 | about 3,300 | about 300 | < 0.01 | assumed |
| Q3 critique v1 | gpt-6-luna | 50 | 573,950 | 14,550 | 0.065 | real |
| | gpt-4.1 | 49 | 538,326 | 3,232 | 1.10 | assumed |
| | gpt-5.5 (judge) | 56 | 440,440 | 10,792 | about 1.63 (was 0.66) | derived from dashboard |
| Q3 critique v2 | gpt-6-luna | 46 | 521,792 | 11,219 | 0.058 | real |
| | gpt-4.1 | 53 | 582,117 | 3,374 | 1.19 | assumed |
| | gpt-5.5 (judge) | 53 | 416,845 | 8,701 | about 1.51 (was 0.61) | derived from dashboard |
| Claude addendum | claude-sonnet-5-5 | 5 | 95,526 | 2,767 | 0.219 | **real** ($2 / $10, Anthropic pricing page) |
| | gpt-6-luna (same 5 cases) | 6 | 70,064 | 1,665 | 0.008 | real |
| | gpt-5.5 (judge, 10 loops) | 10 | 78,650 | 1,916 | about 0.29 (was 0.12) | derived from dashboard |

**Corrected cumulative for my work: about $6.7 estimated** (edit loop $0.63, Q3 $5.6, Claude addendum $0.52), against the dashboard's $7.16 for the whole project. By the dashboard itself, what is attributable to my work is about $5.9 on OpenAI (gpt-5.5 $3.41, gpt-4.1 $2.29, plus about $0.15 luna) and $0.22 on Anthropic. The Claude addendum stayed under its $1 cap even at the corrected judge price, but **it used gpt-5.5 as judge because that was the script default**, which is the mistake the guard below prevents. Only the Claude row is at an official price.

## Every paid run since the $2 cap message (2026-12-18)
Only one, the approved Claude addendum, run as invocations of `scripts/qa-critique-eval.ts`:
| Invocation | Model | Calls | Note |
|---|---|---|---|
| first start (case loader rejected old-format specs) | none | 0 | crashed before any API call |
| `--models claude-sonnet-5-5 --max-usd 0.6`, 5 cases | claude-sonnet-5-5 | 5 | one round per loop |
| | gpt-5.5 (judge, default at the time) | 5 | |
| `--models gpt-6-luna --max-usd 0.3`, same 5 cases | gpt-6-luna | 6 | one loop needed 2 rounds |
| | gpt-5.5 (judge, default at the time) | 5 | |

Also one `GET /v1/models` on the Anthropic key to read the model ids (free). Nothing since. **No QA script or background process is running** (checked: no `qa-critique-eval`, `qa-vision-probe` or `tsx scripts/qa*` process; my renderer and QA containers were stopped earlier). The unit tests use fake fetch and make no network calls.

## Guard now in place (`src/qa/critique/spend-guard.ts`, unit tested)
- The judge defaults to **`gpt-6-luna`**; `QA_JUDGE_MODEL` is ignored. Any other judge needs `--judge <model>`, and an expensive one also needs `--approve-usd <n>`.
- `--models` defaults to `gpt-6-luna` alone (it used to be luna plus gpt-4.1).
- Before any call the script prints an estimate; a run estimated **above $0.50 is refused** unless `--approve-usd <n>` covers it (get the lead's OK first). An unpriced model is refused, not assumed free.

## How to update
Add rows here for any new run, with the price marked real, assumed or derived, and compare with the dashboard when the lead reads it. `npx tsx scripts/qa-critique-eval.ts --report` summarises cost per loop from the result files.

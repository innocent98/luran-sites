# API spend log (stream QA and the edit loop)

Reconstructed from the result files on 2026-12-18 (token counts are real, from API usage fields; **USD is an estimate**). Only `gpt-6-luna` has a real price ($0.10 in / $0.50 out per 1M, backend config). Every other price is an assumption: `gpt-4.1` $2 / $8, `gpt-4.1-mini` $0.40 / $1.60 (both in `src/edit/pricing.ts`, `estimate: true`), and `gpt-5.5` (judge) **$1.25 / $10, my guess, not in any repo file**. If the real prices differ the USD moves, the token counts do not. Calls that errored or timed out used few or no recorded tokens and are not in the files, so the totals are slightly low. Do not count the QA checker or the seeded benchmark: they make no API calls.

| Work | Model | Calls | Input tok | Output tok | Est. USD | Price |
|---|---|---|---|---|---|---|
| Edit-loop eval (28 + 12 + 12 instructions x 3 models) | gpt-6-luna | 52 | 227,545 | 6,120 | 0.026 | real |
| | gpt-4.1 | 52 | 235,341 | 3,876 | 0.50 | assumed |
| | gpt-4.1-mini | 52 | 234,229 | 3,716 | 0.10 | assumed |
| Vision probe (11 models, one tiny image each) | 11 models | 11 | about 3,300 | about 300 | < 0.01 | assumed |
| Q3 critique v1 (34 loops x 2 critics, 48 to 50 calls each) | gpt-6-luna | 50 | 573,950 | 14,550 | 0.065 | real |
| | gpt-4.1 | 49 | 538,326 | 3,232 | 1.10 | assumed |
| | gpt-5.5 (judge) | 56 | 440,440 | 10,792 | about 0.66 | **guessed** |
| **Claude addendum** (5 cases, 2026-12-18) | claude-sonnet-5-5 | 5 | 95,526 | 2,767 | 0.219 | **real** ($2 / $10, Anthropic pricing page) |
| | gpt-6-luna (same 5 cases) | 6 | 70,064 | 1,665 | 0.008 | real |
| | gpt-5.5 (judge, 10 loops) | 10 | 78,650 | 1,916 | about 0.12 | **guessed** |
| Q3 critique v2 (same cases, final) | gpt-6-luna | 46 | 521,792 | 11,219 | 0.058 | real |
| | gpt-4.1 | 53 | 582,117 | 3,374 | 1.19 | assumed |
| | gpt-5.5 (judge) | 53 | 416,845 | 8,701 | about 0.61 | **guessed** |

**Cumulative: about $4.6 estimated** (edit-loop $0.63, Q3 $3.7, Claude addendum $0.34 against its own $1 cap). Of that, only about $0.38 is at a real price (`gpt-6-luna` and the Claude run); the rest rests on the assumed prices above.

## Against the new cap
The Q3 comparison already cost about **$3.7 by estimate, against the $2 cap**. The two `gpt-4.1` critic runs ($2.29 together) and the `gpt-5.5` judge ($1.27 together) are the cost; `gpt-6-luna` was $0.12 for both runs. These runs finished before the cap was set (the cap message arrived after v2 completed). **No further paid runs are planned.** Anything more (Claude when `ANTHROPIC_API_KEY` exists, a re-run on the 20 benchmark briefs) should use `gpt-6-luna` or a small subset, and any single run estimated above $0.50 needs the lead's OK first.

## How to update
`npx tsx scripts/qa-critique-eval.ts --report` summarises cost per loop; add rows here for any new run, with the price marked real or assumed.

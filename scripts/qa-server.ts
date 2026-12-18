/** `npx tsx scripts/qa-server.ts` — starts the QA worker (see src/qa/server.ts for the contract and env). */
import { configFromEnv, startServer } from "../src/qa/server";

const cfg = configFromEnv();
startServer(cfg);
console.log(`qa worker on ${cfg.host}:${cfg.port} (concurrency ${cfg.concurrency}, timeout ${cfg.jobTimeoutMs}ms, token ${cfg.token ? "required" : "NOT set"})`);

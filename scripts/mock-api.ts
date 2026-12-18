/** Local mock of the Luran public API (docs/public-api.md). `npx tsx scripts/mock-api.ts` -> http://127.0.0.1:4010 */
import { createMockApi } from "../src/api/mock-server";

const port = Number(process.env.MOCK_API_PORT ?? 4010);
createMockApi({ port })
  .listen()
  .then((p) => console.log(`mock public API on http://127.0.0.1:${p}/api/v1 (renderer key: ${process.env.MOCK_RENDERER_KEY ?? "mock-renderer-key"})`));

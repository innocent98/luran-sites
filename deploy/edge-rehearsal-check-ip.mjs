// Rehearsal stand-in for scripts/check_smoke_client_ip.py (API repo): what did the mock API STORE as the visitor address?
// Env: MOCK_PORT, SMOKE_MY_IP (the address the edge must have seen: the caller's), REH_EDGE_IPS (space separated addresses of the
// stack's own containers: nginx, renderer, ...). Exit 0 only if every stored entry carries exactly the caller's address.
const port = process.env.MOCK_PORT;
const mine = process.env.SMOKE_MY_IP ?? "";
const edge = new Set((process.env.REH_EDGE_IPS ?? "").split(/\s+/).filter(Boolean));
if (!port || !mine) { console.error("MOCK_PORT and SMOKE_MY_IP are required"); process.exit(2); }
if (edge.has(mine)) { console.error("the caller's address is one of the stack's own: the check would prove nothing"); process.exit(2); }
const entries = await (await fetch(`http://127.0.0.1:${port}/__mock/entries`)).json();
if (!entries.length) { console.error("no stored entries"); process.exit(1); }
const stored = new Set(entries.map((e) => e.ip));
const onEdge = [...stored].filter((ip) => edge.has(ip));
if (onEdge.length) { console.error(`the API stored the EDGE's address (${onEdge.join(", ")}), not the visitor's`); process.exit(1); }
const other = [...stored].filter((ip) => ip !== mine);
if (other.length) { console.error(`${entries.length} entries; stored address(es) other than the caller's: ${other.join(", ")} (expected ${mine})`); process.exit(1); }
console.log(`all ${entries.length} stored entries carry the caller's address (${mine})`);

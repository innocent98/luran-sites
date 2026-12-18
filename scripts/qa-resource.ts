/**
 * Chromium cost per QA workload: peak RSS of the WHOLE process tree (node + every Chromium process), CPU-seconds, wall time,
 * at concurrency 1 and 2. Works on macOS (CPU from /usr/bin/time -l) and inside a Linux container (CPU from the cgroup).
 *   npx tsx scripts/qa-resource.ts --label host [--reps 3]
 *   (in Docker) node ... scripts/qa-resource.ts --label docker-1536m-2cpu
 * The renderer is NOT part of the measured tree: in production it runs elsewhere, so this is the QA worker's own cost.
 */
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const arg = (n: string, d?: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const label = arg("--label", "host")!;
const reps = Number(arg("--reps", "3"));
const SITE = arg("--site", "gen-adebayo-fashion")!;
const cgroup = existsSync("/sys/fs/cgroup/cpu.stat");
const OUT = path.resolve("docs/qa/resource");

const cpuUsec = () => Number(/usage_usec (\d+)/.exec(readFileSync("/sys/fs/cgroup/cpu.stat", "utf8"))![1]);

function tree(rootPids: number[]): number {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map<number, number[]>();
  for (const [pid, ppid] of rows) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  const rss = new Map(rows.map(([pid, , r]) => [pid, r]));
  let total = 0;
  const stack = [...rootPids];
  while (stack.length) { const p = stack.pop()!; total += rss.get(p) ?? 0; stack.push(...(kids.get(p) ?? [])); }
  return total / 1024; // MB
}

type Run = { wallsMs: number[][]; peakRssMb: number; cgroupPeakMb?: number; cpuSec: number; totalWallS: number };

/** Memory the cgroup (and the OOM killer) sees, which charges shared pages once. Only inside a container. */
const cgroupMemMb = () => { try { return Number(readFileSync("/sys/fs/cgroup/memory.current", "utf8")) / 1048576; } catch { return 0; } };

async function measure(scenario: string, conc: number, runs: number, cold: boolean): Promise<Run> {
  const cmd = cgroup ? "node_modules/.bin/tsx" : "/usr/bin/time";
  const childArgs = ["scripts/qa-resource-child.ts", scenario, SITE, String(runs), ...(cold ? ["--cold"] : [])];
  const args = cgroup ? childArgs : ["-l", "node_modules/.bin/tsx", ...childArgs];
  const cpu0 = cgroup ? cpuUsec() : 0;
  const t0 = Date.now();
  const kids = Array.from({ length: conc }, () => {
    const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let out = "", err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    const done = new Promise<{ out: string; err: string }>((res) => c.on("close", () => res({ out, err })));
    return { c, done };
  });
  let peak = 0;
  let cgPeak = 0;
  const timer = setInterval(() => { cgPeak = Math.max(cgPeak, cgroupMemMb()); try { peak = Math.max(peak, tree(kids.map((k) => k.c.pid!))); } catch { /* ps raced a dying process */ } }, 120);
  const results = await Promise.all(kids.map((k) => k.done));
  clearInterval(timer);
  const wallsMs: number[][] = [];
  let cpu = 0;
  for (const r of results) {
    const line = r.out.trim().split("\n").filter((l) => l.startsWith("{")).pop();
    if (!line) throw new Error(`child failed: ${r.err.slice(-300)}`);
    wallsMs.push(JSON.parse(line).walls);
    if (!cgroup) { const m = /([\d.]+)\s+real\s+([\d.]+)\s+user\s+([\d.]+)\s+sys/.exec(r.err); if (m) cpu += Number(m[2]) + Number(m[3]); }
  }
  if (cgroup) cpu = (cpuUsec() - cpu0) / 1e6;
  return { wallsMs, peakRssMb: Math.round(peak), ...(cgroup ? { cgroupPeakMb: Math.round(cgPeak) } : {}), cpuSec: Math.round(cpu * 100) / 100, totalWallS: Math.round((Date.now() - t0) / 100) / 10 };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function main() {
  mkdirSync(OUT, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  for (const scenario of ["generate", "publish"]) {
    for (const conc of [1, 2]) {
      const cold: Run[] = [];
      const warm: Run[] = [];
      try {
        for (let i = 0; i < reps; i++) cold.push(await measure(scenario, conc, 1, true));
        for (let i = 0; i < reps; i++) warm.push(await measure(scenario, conc, 3, false));
      } catch (e) {
        // inside a memory-limited container a job can be OOM-killed: record that as the result instead of aborting the run
        const row = { scenario, concurrency: conc, site: SITE, reps, failed: (e as Error).message.slice(0, 300), completedCold: cold.length, completedWarm: warm.length };
        rows.push(row);
        console.log(JSON.stringify(row));
        continue;
      }
      const perRunWarmWall = warm.map((r) => r.wallsMs.flat().slice(0).filter((_, i) => i % 3 !== 0)).flat(); // runs 2 and 3 of each child
      const row = {
        scenario, concurrency: conc, site: SITE, reps,
        cold: { cgroupPeakMbMedian: cgroup ? median(cold.map((r) => r.cgroupPeakMb ?? 0)) : undefined, wallMsMedian: median(cold.map((r) => r.wallsMs.flat()).flat()), peakRssMbMedian: median(cold.map((r) => r.peakRssMb)), peakRssMbMax: Math.max(...cold.map((r) => r.peakRssMb)), cpuSecPerRunMedian: median(cold.map((r) => r.cpuSec / conc)) },
        warm: { cgroupPeakMbMedian: cgroup ? median(warm.map((r) => r.cgroupPeakMb ?? 0)) : undefined, wallMsMedian: median(perRunWarmWall), peakRssMbMedian: median(warm.map((r) => r.peakRssMb)), peakRssMbMax: Math.max(...warm.map((r) => r.peakRssMb)), cpuSecPer3RunsMedian: median(warm.map((r) => r.cpuSec / conc)) },
        raw: { cold, warm },
      };
      rows.push(row);
      console.log(JSON.stringify({ ...row, raw: undefined }));
    }
  }
  const env = { label, loadAvgAtEnd: os.loadavg().map((x) => Math.round(x * 100) / 100), platform: `${os.platform()} ${os.arch()}`, cpus: os.cpus().length, totalMemGb: Math.round(os.totalmem() / 1e8) / 10, cgroup, node: process.version, at: new Date().toISOString() };
  writeFileSync(path.join(OUT, `${label}.json`), JSON.stringify({ env, rows }, null, 1));
}
main().catch((e) => { console.error(e); process.exit(2); });

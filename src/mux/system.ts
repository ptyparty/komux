import { readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";

export type CpuTimes = { idle: number; total: number };
export type Memory = { total: number; available: number };

export function parseCpuTimes(stat: string): CpuTimes {
  const line = stat.split("\n").find((candidate) => candidate.startsWith("cpu "));
  if (!line) return { idle: 0, total: 0 };
  const fields = line.trim().split(/\s+/).slice(1).map(Number);
  return { idle: (fields[3] ?? 0) + (fields[4] ?? 0), total: fields.slice(0, 8).reduce((sum, value) => sum + value, 0) };
}

export function busy(before: CpuTimes, after: CpuTimes): number {
  const total = after.total - before.total;
  if (total <= 0) return 0;
  return Math.min(Math.max(1 - (after.idle - before.idle) / total, 0), 1);
}

export function parseMemory(meminfo: string): Memory {
  const values = new Map<string, number>();
  for (const line of meminfo.split("\n")) {
    const match = /^(\w+):\s+(\d+)/.exec(line);
    if (match) values.set(match[1]!, Number(match[2]) * 1024);
  }
  return { total: values.get("MemTotal") ?? 0, available: values.get("MemAvailable") ?? values.get("MemFree") ?? 0 };
}

export function memoryUsed(memory: Memory): number {
  return memory.total === 0 ? 0 : (memory.total - memory.available) / memory.total;
}

export function sumCpuTimes(times: { user: number; nice: number; sys: number; idle: number; irq: number }[]): CpuTimes {
  return times.reduce(
    (sum, { user, nice, sys, idle, irq }) => ({ idle: sum.idle + idle, total: sum.total + user + nice + sys + idle + irq }),
    { idle: 0, total: 0 },
  );
}

export function parseVmStat(vmStat: string, total: number): Memory {
  const pageSize = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1] ?? 0);
  const pages = new Map<string, number>();
  for (const line of vmStat.split("\n")) {
    const match = /^"?([^":]+)"?:\s+(\d+)/.exec(line);
    if (match) pages.set(match[1]!, Number(match[2]));
  }
  const page = (name: string) => {
    const count = pages.get(name);
    if (count === undefined) throw new Error(`vm_stat did not report ${name}`);
    return count;
  };
  if (pageSize === 0) throw new Error("vm_stat did not report a page size");
  const appMemory = page("Anonymous pages") - page("Pages purgeable");
  const used = (appMemory + page("Pages wired down") + page("Pages occupied by compressor")) * pageSize;
  return { total, available: Math.max(total - used, 0) };
}

export function readCpu(): CpuTimes {
  if (process.platform === "darwin") return sumCpuTimes(cpus().map((cpu) => cpu.times));
  return parseCpuTimes(readProc("/proc/stat"));
}

export async function readMemory(): Promise<Memory> {
  if (process.platform === "darwin") return parseVmStat(await readVmStat(), totalmem());
  return parseMemory(readProc("/proc/meminfo"));
}

export function systemMonitor(which: (program: string) => string | null = Bun.which): string[] {
  return [["btop", "htop"].find((program) => which(program) !== null) ?? "top"];
}

async function readVmStat(): Promise<string> {
  const child = Bun.spawn(["vm_stat"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: 1000 });
  const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  if (code !== 0) throw new Error(`vm_stat exited ${code}`);
  return output;
}

function readProc(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

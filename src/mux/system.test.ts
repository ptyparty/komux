import { describe, expect, test } from "bun:test";
import { busy, memoryUsed, parseCpuTimes, parseMemory, parseVmStat, sumCpuTimes, systemMonitor } from "./system.ts";

describe("system stats", () => {
  test("reads total CPU time, counting iowait as idle", () => {
    expect(parseCpuTimes("cpu  10 0 10 30 10 0 0 0 0 0\ncpu0 5 0 5 15 5 0 0 0 0 0\n")).toEqual({ idle: 40, total: 60 });
  });

  test("measures how busy the CPU was between two readings", () => {
    expect(busy({ idle: 0, total: 0 }, { idle: 25, total: 100 })).toBe(0.75);
    expect(busy({ idle: 5, total: 5 }, { idle: 5, total: 5 })).toBe(0);
  });

  test("reads memory in bytes and counts available memory as free", () => {
    const memory = parseMemory("MemTotal:       1000 kB\nMemFree:         100 kB\nMemAvailable:    250 kB\n");
    expect(memory).toEqual({ total: 1_024_000, available: 256_000 });
    expect(memoryUsed(memory)).toBe(0.75);
  });

  test("adds up CPU time across macOS cores", () => {
    const core = { user: 10, nice: 0, sys: 5, idle: 25, irq: 0 };
    expect(sumCpuTimes([core, core])).toEqual({ idle: 50, total: 80 });
  });

  test("counts app, wired, and compressed memory as used on macOS", () => {
    const vmStat = [
      "Mach Virtual Memory Statistics: (page size of 1000 bytes)",
      "Pages free:                                     100.",
      "Pages inactive:                                 300.",
      "Pages wired down:                               100.",
      "Pages purgeable:                                 50.",
      '"Translation faults":                          9999.',
      "Anonymous pages:                                350.",
      "Pages occupied by compressor:                   100.",
    ].join("\n");
    const memory = parseVmStat(vmStat, 1_000_000);
    expect(memory).toEqual({ total: 1_000_000, available: 500_000 });
    expect(memoryUsed(memory)).toBe(0.5);
    expect(() => parseVmStat(vmStat.replace(/^Anonymous pages.*$/m, ""), 1_000_000)).toThrow("Anonymous pages");
    expect(() => parseVmStat("", 1_000_000)).toThrow("page size");
  });

  test("opens the best installed system monitor", () => {
    const installed = (programs: string[]) => (program: string) => (programs.includes(program) ? `/usr/bin/${program}` : null);
    expect(systemMonitor(installed(["htop", "btop"]))).toEqual(["btop"]);
    expect(systemMonitor(installed(["htop"]))).toEqual(["htop"]);
    expect(systemMonitor(installed([]))).toEqual(["top"]);
  });
});

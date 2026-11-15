export class JobLogLines {
  private offset = 0;
  private pending = "";
  private decoder = new TextDecoder();

  constructor(private readonly path: string) {}

  async read(final = false): Promise<string[]> {
    const file = Bun.file(this.path);
    if ((await file.exists()) && file.size < this.offset) {
      this.offset = 0;
      this.pending = "";
      this.decoder = new TextDecoder();
    }
    const bytes = await file.slice(this.offset).bytes();
    this.offset += bytes.length;
    const text = this.pending + this.decoder.decode(bytes, { stream: !final });
    const end = final ? text.length : text.lastIndexOf("\n") + 1;
    this.pending = text.slice(end);
    if (end === 0) return [];
    const lines = plain(text.slice(0, end)).split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines;
  }

  get partial(): string {
    return plain(this.pending);
  }
}

function plain(text: string): string {
  return Bun.stripANSI(text)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n");
}

export type JobProgress = { running: boolean; code: number | null; closed?: boolean };

export type WaitOutcome =
  | { kind: "ready"; line: string; already: boolean; afterMs: number }
  | { kind: "exited"; code: number | null; closed: boolean; tail: string[] }
  | { kind: "timeout"; tail: string[] };

export type WaitOptions = { timeoutMs?: number; pollMs?: number; settleMs?: number; now?: () => number };

const tailLines = 20;

export async function waitForLine(pattern: RegExp, log: Pick<JobLogLines, "read" | "partial">, progress: () => Promise<JobProgress>, options: WaitOptions = {}): Promise<WaitOutcome> {
  const { timeoutMs = Number.POSITIVE_INFINITY, pollMs = 250, settleMs = 300, now = Date.now } = options;
  const started = now();
  const tail: string[] = [];
  for (let first = true; ; first = false) {
    const status = await progress();
    if (!status.running && !first) await Bun.sleep(settleMs);
    for (const line of await log.read(!status.running)) {
      if (pattern.test(line)) return { kind: "ready", line, already: first, afterMs: now() - started };
      tail.push(line);
      if (tail.length > tailLines) tail.shift();
    }
    if (status.running && log.partial && pattern.test(log.partial)) return { kind: "ready", line: log.partial, already: first, afterMs: now() - started };
    if (!status.running) return { kind: "exited", code: status.code, closed: status.closed ?? false, tail };
    if (now() - started >= timeoutMs) return { kind: "timeout", tail };
    await Bun.sleep(pollMs);
  }
}

export function parseDuration(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(text.trim());
  if (!match) return undefined;
  const scale = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[match[2] ?? "s"]!;
  return Number(match[1]) * scale;
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

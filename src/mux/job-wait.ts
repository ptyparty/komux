export class LogGoneError extends Error {}

export type LogStart = "start" | "end" | number;

const defaultTailBytes = 4_000_000;

export class JobLogLines {
  private offset = 0;
  private pending = "";
  private decoder = new TextDecoder();
  private positioned = false;
  private dropFirst = false;

  constructor(
    private readonly path: string,
    private readonly from: LogStart = "start",
    private readonly tailBytes = defaultTailBytes,
  ) {}

  async read(final = false, limit?: number): Promise<string[]> {
    const file = Bun.file(this.path);
    let bytes: Uint8Array;
    try {
      const size = (await file.stat()).size;
      if (!this.positioned) this.position(size);
      else if (size < this.offset) this.startOver();
      bytes = await file.slice(this.offset, limit === undefined ? undefined : Math.max(limit, this.offset)).bytes();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new LogGoneError(this.path);
      throw error;
    }
    this.offset += bytes.length;
    let text = this.pending + this.decoder.decode(bytes, { stream: !final });
    if (this.dropFirst) {
      const newline = text.indexOf("\n");
      if (newline < 0 && !final) {
        this.pending = text;
        return [];
      }
      this.dropFirst = false;
      text = newline < 0 ? "" : text.slice(newline + 1);
    }
    const end = final ? text.length : text.lastIndexOf("\n") + 1;
    this.pending = text.slice(end);
    if (end === 0) return [];
    const lines = plain(text.slice(0, end)).split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines;
  }

  private position(size: number): void {
    this.positioned = true;
    if (this.from === "end") this.offset = size;
    else if (typeof this.from === "number") this.offset = this.from;
    else if (size > this.tailBytes) {
      this.offset = size - this.tailBytes;
      this.dropFirst = true;
    }
  }

  startOver(): void {
    this.positioned = true;
    this.offset = 0;
    this.pending = "";
    this.dropFirst = false;
    this.decoder = new TextDecoder();
  }
}

function plain(text: string): string {
  return Bun.stripANSI(text)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n");
}

export type JobProgress = { running: boolean; code: number | null; closed?: boolean; run?: number };

export type WaitOutcome =
  | { kind: "ready"; line: string; already: boolean; afterMs: number }
  | { kind: "exited"; code: number | null; closed: boolean; tail: string[] }
  | { kind: "timeout"; tail: string[] };

export type WaitOptions = { timeoutMs?: number; pollMs?: number; settleMs?: number; now?: () => number; before?: number };

const tailLines = 20;

export async function waitForLine(pattern: RegExp, log: Pick<JobLogLines, "read" | "startOver">, progress: () => Promise<JobProgress>, options: WaitOptions = {}): Promise<WaitOutcome> {
  const { timeoutMs = Number.POSITIVE_INFINITY, pollMs = 250, settleMs = 300, now = Date.now } = options;
  const started = now();
  const tail: string[] = [];
  const keep = (line: string) => {
    tail.push(line);
    if (tail.length > tailLines) tail.shift();
  };
  let before = options.before;
  let run: number | undefined;
  for (let first = true; ; first = false) {
    const status = await progress();
    if (run !== undefined && status.run !== undefined && status.run !== run) {
      log.startOver();
      before = undefined;
    }
    run = status.run ?? run;
    if (!status.running && !first) await Bun.sleep(settleMs);
    const earlier = before !== undefined && status.running;
    let lines: string[];
    try {
      lines = await log.read(!status.running, earlier ? before : undefined);
    } catch (error) {
      if (error instanceof LogGoneError) return { kind: "exited", code: status.code, closed: true, tail };
      throw error;
    }
    if (!status.running) {
      lines.forEach(keep);
      return { kind: "exited", code: status.code, closed: status.closed ?? false, tail };
    }
    for (const line of lines) {
      if (pattern.test(line)) return { kind: "ready", line, already: earlier, afterMs: now() - started };
      keep(line);
    }
    if (earlier) {
      before = undefined;
      continue;
    }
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

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { komuxStateDir } from "../claude/hooks-setup.ts";

export type SavedReply = { text: string; at: number; unread?: boolean };

const keptSessions = 300;
const saveDelayMs = 1000;

const saved = z.record(z.string(), z.array(z.object({ text: z.string(), at: z.number(), unread: z.boolean().optional() })));

export function repliesPath(): string {
  return join(komuxStateDir(), "replies.json");
}

export function loadReplies(path = repliesPath()): Map<string, SavedReply[]> {
  try {
    const result = saved.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return new Map(result.success ? Object.entries(result.data) : []);
  } catch {
    return new Map();
  }
}

export class ReplyStore {
  private readonly sessions: Map<string, SavedReply[]>;
  private timer: Timer | undefined;
  private closed = false;

  constructor(
    private readonly path = repliesPath(),
    private readonly delayMs = saveDelayMs,
  ) {
    this.sessions = loadReplies(path);
  }

  replies(session: string): SavedReply[] {
    return this.sessions.get(session) ?? [];
  }

  keep(session: string, replies: SavedReply[]): void {
    if (this.closed) return;
    this.sessions.delete(session);
    this.sessions.set(session, replies);
    for (const [oldest] of this.sessions) {
      if (this.sessions.size <= keptSessions) break;
      this.sessions.delete(oldest);
    }
    this.timer ??= setTimeout(() => this.flush(), this.delayMs);
  }

  close(): void {
    this.flush();
    this.closed = true;
  }

  flush(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    const staging = `${this.path}.${process.pid}`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(staging, `${JSON.stringify(Object.fromEntries(this.sessions))}\n`);
      renameSync(staging, this.path);
    } catch {
      return;
    }
  }
}

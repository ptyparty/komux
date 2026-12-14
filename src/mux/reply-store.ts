import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { komuxStateDir } from "../claude/hooks-setup.ts";

export type SavedReply = { text: string; at: number; unread?: boolean; dismissed?: boolean };

const keptSessions = 300;
const saveDelayMs = 1000;

const saved = z.record(z.string(), z.array(z.object({ text: z.string(), at: z.number(), unread: z.boolean().optional(), dismissed: z.boolean().optional() })));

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
  private readonly changed = new Map<string, SavedReply[]>();
  private timer: Timer | undefined;
  private closed = false;

  constructor(
    private readonly path = repliesPath(),
    private readonly delayMs = saveDelayMs,
  ) {}

  replies(session: string): SavedReply[] {
    const replies = this.changed.get(session) ?? loadReplies(this.path).get(session) ?? [];
    if (replies.length > 0) this.keep(session, replies);
    return replies;
  }

  keep(session: string, replies: SavedReply[]): void {
    if (this.closed) return;
    this.changed.delete(session);
    this.changed.set(session, replies);
    this.timer ??= setTimeout(() => this.flush(), this.delayMs);
  }

  close(): void {
    this.flush();
    this.closed = true;
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.changed.size === 0) return;
    const sessions = loadReplies(this.path);
    for (const [session, replies] of this.changed) {
      sessions.delete(session);
      sessions.set(session, replies);
    }
    this.changed.clear();
    for (const [oldest] of sessions) {
      if (sessions.size <= keptSessions) break;
      sessions.delete(oldest);
    }
    const staging = `${this.path}.${process.pid}`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(staging, `${JSON.stringify(Object.fromEntries(sessions))}\n`);
      renameSync(staging, this.path);
    } catch {
      return;
    }
  }
}

import { z } from "zod";
import type { FormResult } from "../form/controller.ts";
import { writeLog } from "../log.ts";

export const inboxSource = z
  .object({
    stream: z.array(z.string()).min(1).describe("Long-running program printing the whole Inbox as {\"items\": [...]} JSON, a line each time it changes; an item with a form spec opens as that form"),
    handle: z.array(z.string()).min(1).describe("Program komux runs with an item's id and a verb (read, unread, done, declined, progress, archive, unarchive) appended, and --text TEXT for an answer"),
    open: z.array(z.string()).min(1).optional().describe("Program komux runs with an item's id appended, for an item it can't show itself"),
  })
  .strict();

export type InboxSource = z.infer<typeof inboxSource>;

export const inboxItem = z.object({
  id: z.string().min(1),
  title: z.string(),
  at: z.number(),
  read: z.boolean().default(false),
  answerNeeded: z.boolean().default(false),
  session: z.string().optional(),
  detail: z.string().optional(),
  text: z.string().optional(),
  form: z.unknown().optional(),
});

export type InboxItem = z.infer<typeof inboxItem>;

export const inboxVerbs = ["read", "unread", "done", "declined", "progress", "archive", "unarchive"] as const;

export type InboxVerb = (typeof inboxVerbs)[number];

export function formAnswer(result: FormResult): { verb: InboxVerb; text: string } | undefined {
  if (result.status === "submitted") return { verb: "done", text: JSON.stringify(result) };
  if (result.status === "deferred") return { verb: "progress", text: JSON.stringify(result) };
  return undefined;
}

const inboxLine = z.object({ items: z.array(z.unknown()) });

export function parseInboxLine(line: string): InboxItem[] | undefined {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return undefined;
  }
  const parsed = inboxLine.safeParse(json);
  if (!parsed.success) return undefined;
  return parsed.data.items.flatMap((entry) => {
    const item = inboxItem.safeParse(entry);
    return item.success ? [item.data] : [];
  });
}

export function afterVerb(items: InboxItem[], id: string, verb: InboxVerb): InboxItem[] {
  if (verb === "done" || verb === "declined" || verb === "archive") return items.filter((item) => item.id !== id);
  if (verb === "read" || verb === "progress") return items.map((item) => (item.id === id ? { ...item, read: true } : item));
  if (verb === "unread") return items.map((item) => (item.id === id ? { ...item, read: false } : item));
  return items;
}

const restartMs = 5000;

export class InboxFeed {
  items: InboxItem[] | undefined;
  private readonly children = new Set<Bun.Subprocess>();
  private stopped = false;
  private handled = Promise.resolve();

  constructor(
    private readonly source: InboxSource,
    private readonly env: Record<string, string>,
    private readonly onChange: () => void,
  ) {}

  start(): void {
    void this.follow();
  }

  stop(): void {
    this.stopped = true;
    for (const child of this.children) child.kill();
  }

  handle(id: string, verb: InboxVerb, text?: string): void {
    if (this.items) this.show(afterVerb(this.items, id, verb));
    this.handled = this.handled.then(() => this.run([...this.source.handle, id, verb, ...(text ? ["--text", text] : [])]));
  }

  open(id: string): boolean {
    if (!this.source.open) return false;
    void this.run([...this.source.open, id]);
    return true;
  }

  private async run(command: string[]): Promise<void> {
    try {
      const child = Bun.spawn(command, { env: { ...process.env, ...this.env }, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
      const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
      if (code !== 0) writeLog(`inbox ${command.join(" ")} exited ${code}${stderr.trim() ? `: ${stderr.trim().slice(-500)}` : ""}`);
    } catch (error) {
      writeLog(`inbox ${command.join(" ")} could not start: ${(error as Error).message}`);
    }
  }

  private async follow(): Promise<void> {
    while (!this.stopped) {
      let child: Bun.Subprocess<"ignore", "pipe", "ignore"> | undefined;
      try {
        child = Bun.spawn(this.source.stream, { env: { ...process.env, ...this.env }, stdout: "pipe", stderr: "ignore", stdin: "ignore" });
        this.children.add(child);
        let buffer = "";
        const decoder = new TextDecoder();
        for await (const chunk of child.stdout) {
          buffer += decoder.decode(chunk, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop()!;
          const items = lines.map(parseInboxLine).findLast((parsed) => parsed !== undefined);
          if (items) this.show(items);
        }
        await child.exited;
      } catch (error) {
        writeLog(`inbox ${this.source.stream.join(" ")} could not start: ${(error as Error).message}`);
      }
      if (child) this.children.delete(child);
      if (this.stopped) return;
      this.show(undefined);
      await Bun.sleep(restartMs);
    }
  }

  private show(items: InboxItem[] | undefined): void {
    if (this.stopped) return;
    this.items = items;
    this.onChange();
  }
}

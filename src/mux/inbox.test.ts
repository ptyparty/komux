import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterVerb, formAnswer, InboxFeed, parseInboxLine, type InboxItem } from "./inbox.ts";

const item = (id: string, read = false): InboxItem => ({ id, title: id, at: 1, read, answerNeeded: false });

describe("inbox lines", () => {
  test("keep the items that parse and drop the rest, and refuse what isn't an inbox", () => {
    expect(parseInboxLine(JSON.stringify({ items: [{ id: "r1", title: "Claude replied", at: 5, session: "s1" }, { title: "no id" }] }))).toEqual([
      { id: "r1", title: "Claude replied", at: 5, read: false, answerNeeded: false, session: "s1" },
    ]);
    expect(parseInboxLine("not json")).toBeUndefined();
    expect(parseInboxLine(JSON.stringify({ text: "a tray line" }))).toBeUndefined();
  });

  test("a verb takes handled and archived items out and flips read on the rest", () => {
    const items = [item("a"), item("b", true)];
    expect(afterVerb(items, "a", "done").map((kept) => kept.id)).toEqual(["b"]);
    expect(afterVerb(items, "b", "archive").map((kept) => kept.id)).toEqual(["a"]);
    expect(afterVerb(items, "a", "read")[0]?.read).toBe(true);
    expect(afterVerb(items, "b", "unread")[1]?.read).toBe(false);
  });
});

describe("a form's answer", () => {
  test("is done with the values, on it for not right now, and nothing when the form is closed", () => {
    expect(formAnswer({ status: "submitted", values: { go: true } })).toEqual({ verb: "done", text: '{"status":"submitted","values":{"go":true}}' });
    expect(formAnswer({ status: "deferred", reason: "later" })).toEqual({ verb: "progress", text: '{"status":"deferred","reason":"later"}' });
    expect(formAnswer({ status: "cancelled" })).toBeUndefined();
  });
});

describe("the inbox feed", () => {
  test("shows the stream's latest inbox, and nothing once the stream exits", async () => {
    const shown: (InboxItem[] | undefined)[] = [];
    const lines = [{ items: [item("a")] }, { items: [item("a"), item("b")] }].map((line) => JSON.stringify(line)).join("\n");
    const feed = new InboxFeed({ stream: ["sh", "-c", `printf '%s\\n' '${lines}'`], handle: ["true"] }, {}, () => shown.push(feed.items));
    feed.start();
    for (let tries = 0; tries < 100 && (shown.length === 0 || shown.at(-1) !== undefined); tries++) await Bun.sleep(20);
    feed.stop();
    expect(shown.some((items) => items?.map((kept) => kept.id).join() === "a,b")).toBe(true);
    expect(shown.at(-1)).toBeUndefined();
  });

  test("runs the handle command with the item, the verb and any text, and changes its own list at once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "komux-inbox-"));
    const out = `${dir}/handled`;
    const feed = new InboxFeed({ stream: ["sh", "-c", `echo '${JSON.stringify({ items: [item("a")] })}'; sleep 5`], handle: ["sh", "-c", `printf '%s|' "$@" > ${out}`, "handle"], open: ["true"] }, {}, () => {});
    feed.start();
    for (let tries = 0; tries < 100 && !feed.items; tries++) await Bun.sleep(20);
    feed.handle("a", "done", "yes please");
    expect(feed.items).toEqual([]);
    for (let tries = 0; tries < 100 && !(await Bun.file(out).exists()); tries++) await Bun.sleep(20);
    feed.stop();
    expect(await Bun.file(out).text()).toBe("a|done|--text|yes please|");
    expect(feed.open("a")).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReplyStore } from "./reply-store.ts";

describe("the reply store", () => {
  test("keeps replies by session across a restart, and forgets the oldest sessions past its limit", () => {
    const path = join(mkdtempSync(join(tmpdir(), "komux-replies-")), "replies.json");
    const store = new ReplyStore(path, 60_000);
    for (let n = 0; n < 301; n += 1) store.keep(`s${n}`, [{ text: `reply ${n}`, at: n }]);
    store.keep("s0", [{ text: "again", at: 400 }]);
    store.flush();
    const reopened = new ReplyStore(path);
    expect(reopened.replies("s0")).toEqual([{ text: "again", at: 400 }]);
    expect(reopened.replies("s1")).toEqual([]);
    expect(reopened.replies("s300")).toEqual([{ text: "reply 300", at: 300 }]);
  });

  test("saves nothing once closed, so panes torn down at shutdown don't change what was saved", () => {
    const path = join(mkdtempSync(join(tmpdir(), "komux-replies-")), "replies.json");
    const store = new ReplyStore(path, 60_000);
    store.keep("s1", [{ text: "unseen", at: 1, unread: true }]);
    store.close();
    store.keep("s1", [{ text: "unseen", at: 1 }]);
    store.flush();
    expect(new ReplyStore(path).replies("s1")).toEqual([{ text: "unseen", at: 1, unread: true }]);
  });

  test("two komux sessions saving at once keep each other's replies, and reading a conversation counts as using it", () => {
    const path = join(mkdtempSync(join(tmpdir(), "komux-replies-")), "replies.json");
    const work = new ReplyStore(path, 60_000);
    const personal = new ReplyStore(path, 60_000);
    work.keep("s1", [{ text: "work", at: 1 }]);
    work.flush();
    personal.keep("s2", [{ text: "personal", at: 2 }]);
    personal.flush();
    const reopened = new ReplyStore(path, 60_000);
    expect(reopened.replies("s1")).toEqual([{ text: "work", at: 1 }]);
    expect(reopened.replies("s2")).toEqual([{ text: "personal", at: 2 }]);
    for (let n = 0; n < 299; n += 1) reopened.keep(`other ${n}`, [{ text: "x", at: n }]);
    reopened.replies("s1");
    reopened.flush();
    expect(new ReplyStore(path).replies("s1")).toEqual([{ text: "work", at: 1 }]);
    expect(new ReplyStore(path).replies("s2")).toEqual([]);
  });

  test("starts empty when the file is missing or unreadable", () => {
    const dir = mkdtempSync(join(tmpdir(), "komux-replies-"));
    expect(new ReplyStore(join(dir, "none.json")).replies("s1")).toEqual([]);
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{");
    expect(new ReplyStore(bad).replies("s1")).toEqual([]);
  });
});

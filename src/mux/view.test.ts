import { describe, expect, test } from "bun:test";
import { dockedAgentText } from "./view.ts";

describe("a docked Claude's row", () => {
  test("shows what Claude is doing while it works, and its reply once it's done", () => {
    expect(dockedAgentText("working", "▸ Bash  bun test", "Earlier reply")).toEqual({ text: "▸ Bash  bun test", live: true });
    expect(dockedAgentText("working", undefined, "Earlier reply")).toBeUndefined();
    expect(dockedAgentText("done", undefined, "New reply")).toEqual({ text: "New reply", live: false });
    expect(dockedAgentText(undefined, undefined, "Seen reply")).toEqual({ text: "Seen reply", live: false });
    expect(dockedAgentText("waiting", undefined, undefined)).toBeUndefined();
  });
});

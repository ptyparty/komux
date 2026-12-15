import { describe, expect, test } from "bun:test";
import { shellQuote } from "./hosts.ts";

describe("hosts", () => {
  test("shell quoting", () => {
    expect(shellQuote(["a", "b c", "it's", "--x=1"])).toBe(`a 'b c' 'it'\\''s' --x=1`);
  });
});

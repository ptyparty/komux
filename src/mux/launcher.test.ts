import { afterEach, describe, expect, test } from "bun:test";
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing";
import { Launcher } from "./launcher.ts";
import type { Prompt, SwitchEntry } from "./workspace.ts";

let setup: TestRendererSetup | undefined;

afterEach(() => {
  setup?.renderer.destroy();
  setup = undefined;
});

describe("the workspace picker", () => {
  test("scrolling back to the top shows the current workspace again", async () => {
    setup = await createTestRenderer({ width: 100, height: 24 });
    const launcher = new Launcher(setup.renderer, () => ({}));
    const entries: SwitchEntry[] = [
      { kind: "tab", name: "here", dir: "/w/here", current: true },
      ...Array.from({ length: 12 }, (_, index): SwitchEntry => ({ kind: "closed", name: `old ${index + 1}`, dir: `/w/old${index + 1}` })),
    ];
    const prompt: Prompt = { kind: "switch", title: "Workspaces", text: "", candidates: entries, matches: entries, marked: [], selected: 1 };
    const show = async (selected: number) => {
      launcher.render({ ...prompt, selected });
      await setup!.renderOnce();
      return setup!.captureCharFrame();
    };
    expect(await show(1)).toContain("current");
    expect(await show(12)).not.toContain("current");
    expect(await show(1)).toContain("current");
  });
});

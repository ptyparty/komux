import { describe, expect, test } from "bun:test";
import { backgroundReporter, countBackground, hasBackground, sameBackground, type Background } from "./background.ts";

describe("background work", () => {
  test("counts what a Stop hook lists, leaving out monitors and housekeeping", () => {
    const tasks = [
      { id: "a1", type: "subagent", status: "running", description: "review the diff", agent_type: "general-purpose" },
      { id: "a2", type: "subagent", status: "running", description: "find callers" },
      { id: "b1", type: "shell", status: "running", description: "bun test", command: "bun test" },
      { id: "m1", type: "monitor", status: "running", description: "watch CI" },
      { id: "d1", type: "dream", status: "running", description: "" },
      { id: "a3", type: "subagent", status: "completed", description: "done already" },
      { id: "b2", type: "shell", status: "killed", description: "stopped" },
      { id: "a4", type: "subagent", status: "pending", description: "about to start" },
    ];
    expect(countBackground(tasks)).toEqual({ agents: 3, tasks: 1 });
    expect(countBackground([])).toEqual({ agents: 0, tasks: 0 });
    expect(countBackground(undefined)).toBeUndefined();
  });

  test("counts the Agent SDK's live list, leaving out ambient tasks", () => {
    const tasks = [
      { task_id: "a1", task_type: "local_agent", subagent_type: "Explore", description: "search" },
      { task_id: "w1", task_type: "local_workflow", description: "review" },
      { task_id: "b1", task_type: "local_bash", description: "watcher", ambient: true },
      { task_id: "s1", task_type: "local_agent", subagent_type: "main-session", description: "this session" },
    ];
    expect(countBackground(tasks)).toEqual({ agents: 1, tasks: 1 });
  });

  test("treats no counts and zero counts the same", () => {
    expect(hasBackground({ agents: 0, tasks: 0 })).toBe(false);
    expect(hasBackground({ agents: 0, tasks: 1 })).toBe(true);
    expect(sameBackground(undefined, { agents: 0, tasks: 0 })).toBe(true);
    expect(sameBackground({ agents: 1, tasks: 0 }, { agents: 0, tasks: 1 })).toBe(false);
  });
});

describe("backgroundReporter", () => {
  test("sends each change once, keeps retrying one that failed, and only then counts it sent", async () => {
    const sent: Background[] = [];
    let up = true;
    const report = backgroundReporter(async (background) => {
      sent.push(background);
      return up;
    }, 10);
    report({ agents: 1, tasks: 0 });
    await Bun.sleep(5);
    report({ agents: 1, tasks: 0 });
    up = false;
    report(undefined);
    await Bun.sleep(35);
    up = true;
    await Bun.sleep(30);
    report({ agents: 0, tasks: 0 });
    await Bun.sleep(5);
    const zeros = sent.filter((background) => background.agents === 0);
    expect(sent[0]).toEqual({ agents: 1, tasks: 0 });
    expect(sent.filter((background) => background.agents === 1)).toHaveLength(1);
    expect(zeros.length).toBeGreaterThan(2);
    const settled = sent.length;
    await Bun.sleep(30);
    expect(sent).toHaveLength(settled);
  });
});

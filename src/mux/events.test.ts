import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyWorld, EventStream, worldChanges, type World } from "./events.ts";

const dir = mkdtempSync(join(tmpdir(), "komux-events-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const tab = { id: 1, number: 1, name: "ptyparty", dir: "/work/ptyparty" };
const world: World = {
  tabs: [tab],
  focus: { tabId: 1, paneId: 1 },
  agents: [{ paneId: 2, tabId: 1, state: "working" }],
  jobs: [{ id: 3, tabId: 1, name: "test", state: "running", agent: false }],
  toasts: [],
};

describe("worldChanges", () => {
  test("reports everything new as opened or started", () => {
    expect(worldChanges(emptyWorld, world).map((event) => event.type)).toEqual(["tab.opened", "agent.state", "job.started", "focus"]);
  });

  test("reports an agent's turn ending, a job failing, and its toast", () => {
    const after: World = {
      ...world,
      agents: [{ paneId: 2, tabId: 1, state: "done" }],
      jobs: [{ ...world.jobs[0]!, state: "failed", code: 1 }],
      toasts: [{ kind: "job", id: 3, tabId: 1 }],
    };
    expect(worldChanges(world, after)).toEqual([
      { type: "agent.state", agent: { paneId: 2, tabId: 1, state: "done" } },
      { type: "job.finished", job: { id: 3, tabId: 1, name: "test", state: "failed", code: 1, agent: false } },
      { type: "toast.shown", toast: { kind: "job", id: 3, tabId: 1 } },
    ]);
    expect(worldChanges(after, { ...after, toasts: [] })).toEqual([{ type: "toast.dismissed", toast: { kind: "job", id: 3, tabId: 1 } }]);
  });

  test("reports a tab's labels changing and an agent starting to ask", () => {
    const labelled: World = { ...world, tabs: [{ ...tab, labels: { strand: "sc-1" } }], agents: [{ paneId: 2, tabId: 1, state: "working", asking: true }] };
    expect(worldChanges(world, labelled).map((event) => event.type)).toEqual(["tab.changed", "agent.state"]);
    expect(worldChanges(labelled, labelled)).toEqual([]);
  });

  test("reports an agent's background work changing", () => {
    const busy: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "done", background: { agents: 3, tasks: 0 } }] };
    const done: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "done" }] };
    expect(worldChanges(world, busy)).toEqual([{ type: "agent.state", agent: busy.agents[0]! }]);
    expect(worldChanges(busy, busy)).toEqual([]);
    expect(worldChanges(busy, { ...world, agents: [{ paneId: 2, tabId: 1, state: "done", background: { agents: 2, tasks: 0 } }] })).toHaveLength(1);
    expect(worldChanges(busy, done)).toEqual([{ type: "agent.state", agent: done.agents[0]! }]);
  });

  test("reports the layout and args a tab was opened with", () => {
    const review: World = { ...world, tabs: [{ ...tab, layout: "pr-review", args: { pr: "540", strand: "sc-1235" } }] };
    expect(worldChanges(world, review)).toEqual([{ type: "tab.changed", tab: review.tabs[0]! }]);
  });

  test("reports agents, jobs and tabs that went away", () => {
    expect(worldChanges(world, { ...emptyWorld }).map((event) => event.type)).toEqual(["agent.gone", "job.closed", "tab.closed"]);
  });

  test("reports a prompt before the agent starts working, and a turn end after it stops", () => {
    const idle: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "done", sessionId: "s" }] };
    const prompted: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "working", sessionId: "s", prompt: { n: 1, by: "you", at: 5 } }] };
    const ended: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "done", sessionId: "s", prompt: { n: 1, by: "you", at: 5 }, turnEnd: { n: 2, toast: "brief", at: 6 } }] };
    expect(worldChanges(idle, prompted).map((event) => event.type)).toEqual(["agent.prompt", "agent.state"]);
    expect(worldChanges(idle, prompted)[0]).toEqual({ type: "agent.prompt", paneId: 2, tabId: 1, sessionId: "s", by: "you" });
    expect(worldChanges(prompted, ended).map((event) => event.type)).toEqual(["agent.state", "agent.turn"]);
    expect(worldChanges(prompted, ended)[1]).toEqual({ type: "agent.turn", paneId: 2, tabId: 1, sessionId: "s", toast: "brief" });
  });

  test("reports a quiet turn that left the agent's state alone, in the order it happened", () => {
    const before: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "done", prompt: { n: 1, by: "you", at: 1 }, turnEnd: { n: 2, toast: "full", at: 2 } }] };
    const woke: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "done", prompt: { n: 3, by: "task", at: 3 }, turnEnd: { n: 4, toast: "none", at: 4 } }] };
    expect(worldChanges(before, woke)).toEqual([
      { type: "agent.prompt", paneId: 2, tabId: 1, by: "task" },
      { type: "agent.turn", paneId: 2, tabId: 1, toast: "none" },
    ]);
    const next: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "working", prompt: { n: 6, by: "you", at: 6 }, turnEnd: { n: 5, toast: "full", at: 5 } }] };
    expect(worldChanges(woke, next).map((event) => event.type)).toEqual(["agent.turn", "agent.prompt", "agent.state"]);
  });

  test("carries the prompt's text and the reply on the turn's events, but not on the agent's state", () => {
    const idle: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "done" }] };
    const prompted: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "working", prompt: { n: 1, by: "you", at: 5, text: "Which colour?" } }] };
    const ended: World = { ...world, agents: [{ paneId: 2, tabId: 1, state: "done", prompt: { n: 1, by: "you", at: 5, text: "Which colour?" }, turnEnd: { n: 2, toast: "full", at: 6, reply: "Red or blue?", answerNeeded: true } }] };
    expect(worldChanges(idle, prompted)).toEqual([
      { type: "agent.prompt", paneId: 2, tabId: 1, by: "you", text: "Which colour?" },
      { type: "agent.state", agent: { paneId: 2, tabId: 1, state: "working", prompt: { n: 1, by: "you", at: 5 } } },
    ]);
    expect(worldChanges(prompted, ended)).toEqual([
      { type: "agent.state", agent: { paneId: 2, tabId: 1, state: "done", prompt: { n: 1, by: "you", at: 5 }, turnEnd: { n: 2, toast: "full", at: 6 } } },
      { type: "agent.turn", paneId: 2, tabId: 1, toast: "full", reply: "Red or blue?", answerNeeded: true },
    ]);
  });

  test("reports nothing when nothing changed", () => {
    expect(worldChanges(world, structuredClone(world))).toEqual([]);
  });
});

describe("EventStream", () => {
  test("sends a snapshot to a new subscriber, then changes", async () => {
    let current = world;
    const path = join(dir, "events.sock");
    const stream = new EventStream(path, "main", "s1", () => current, () => 42);
    const lines: unknown[] = [];
    let buffer = "";
    const socket = await Bun.connect({
      unix: path,
      socket: {
        data(_socket, data) {
          buffer += data.toString();
          const parts = buffer.split("\n");
          buffer = parts.pop()!;
          for (const part of parts) lines.push(JSON.parse(part));
        },
      },
    });
    await waitFor(() => lines.length === 1);
    current = { ...world, tabs: [{ ...tab, name: "renamed" }] };
    stream.sync();
    await waitFor(() => lines.length === 2);
    expect(lines).toEqual([
      { session: "main", server: "s1", at: 42, type: "snapshot", features: ["turns", "turn-text"], ...world },
      { session: "main", server: "s1", at: 42, type: "tab.changed", tab: { ...tab, name: "renamed" } },
    ]);
    socket.end();
    stream.stop();
  });
});

async function waitFor(ready: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !ready(); tries++) await Bun.sleep(10);
  expect(ready()).toBe(true);
}

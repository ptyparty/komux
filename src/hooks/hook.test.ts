import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { popupHider } from "../ask/ask.ts";
import { AskStore } from "../ask/store.ts";
import { decidePermission } from "../claude/permissions.ts";
import { serveControl, type ControlRequest } from "../mux/control.ts";
import { backgroundAsJob, sessionForEvent, waitForAnswers, permissionDecision, permissionForm, planDecision, planForm, questionAnswers, questionForm, runHook, stateForEvent, unseenNotice, type ClaudeQuestion, type PermissionInput } from "./hook.ts";

const dir = mkdtempSync(join(tmpdir(), "komux-hook-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const bash: PermissionInput = {
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "rm -rf node_modules", description: "Remove node_modules" },
  permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "rm -rf node_modules" }], behavior: "allow", destination: "localSettings" }],
};

function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

describe("komux hook", () => {
  test("events map to agent states", () => {
    expect(stateForEvent({ hook_event_name: "UserPromptSubmit" })).toEqual({ state: "working", turn: "prompt" });
    expect(stateForEvent({ hook_event_name: "UserPromptSubmit", prompt: "<task-notification>done</task-notification>" })).toEqual({
      state: "working",
      wakeup: true,
      turn: "prompt",
      prompt: "<task-notification>done</task-notification>",
    });
    expect(stateForEvent({ hook_event_name: "Stop" })).toEqual({ state: "done", turn: "end" });
    expect(stateForEvent({ hook_event_name: "SessionEnd" })).toEqual({ state: "clear" });
    expect(stateForEvent({ hook_event_name: "Notification", notification_type: "permission_prompt", message: "needs permission" })).toEqual({
      state: "waiting",
      detail: "needs permission",
    });
    expect(stateForEvent({ hook_event_name: "Notification", notification_type: "idle_prompt" })).toMatchObject({ state: "done" });
    expect(stateForEvent({ hook_event_name: "Notification", notification_type: "auth_success" })).toBeUndefined();
    expect(stateForEvent({ hook_event_name: "SessionStart" })).toBeUndefined();
  });

  test("a turn end says how much background work is still running", () => {
    const background_tasks = [
      { id: "a1", type: "subagent", status: "running", description: "review" },
      { id: "b1", type: "shell", status: "running", description: "build" },
    ];
    expect(stateForEvent({ hook_event_name: "Stop", last_assistant_message: "Started two", background_tasks })).toEqual({ state: "done", reply: "Started two", turn: "end", background: { agents: 1, tasks: 1 } });
    expect(stateForEvent({ hook_event_name: "Stop", background_tasks: [] })).toEqual({ state: "done", turn: "end", background: { agents: 0, tasks: 0 } });
    expect(stateForEvent({ hook_event_name: "Stop" })).not.toHaveProperty("background");
  });

  test("a prompt that is a task notification starts a wakeup turn", () => {
    const prompt = (text: string) => stateForEvent({ hook_event_name: "UserPromptSubmit", prompt: text });
    expect(prompt("<task-notification>\n<task-id>b1</task-id>\n</task-notification>")).toMatchObject({ state: "working", wakeup: true, turn: "prompt" });
    expect(prompt("why does <task-notification> show up?")).toEqual({ state: "working", turn: "prompt", prompt: "why does <task-notification> show up?" });
  });

  test("a prompt carries its text, cut to the same length as a reply", () => {
    const prompt = (text: string) => stateForEvent({ hook_event_name: "UserPromptSubmit", prompt: text });
    expect(prompt("Build it")).toEqual({ state: "working", turn: "prompt", prompt: "Build it" });
    expect(prompt("  ")).not.toHaveProperty("prompt");
    expect(prompt("x".repeat(9000))).toMatchObject({ prompt: "x".repeat(8000) });
  });

  test("a reply's last line can ask for a brief toast or none, or say it needs an answer, and is left out of the reply", () => {
    const stop = (message: string) => stateForEvent({ hook_event_name: "Stop", last_assistant_message: message });
    expect(stop("Done.\n\n**KOMUX: NO TOAST**\n")).toEqual({ state: "done", reply: "Done.", turn: "end", toast: "none" });
    expect(stop("Red or blue?\n\n**KOMUX: ANSWER NEEDED**")).toEqual({ state: "done", reply: "Red or blue?", turn: "end", answerNeeded: true });
    expect(stop("**KOMUX: NO TOAST**")).toEqual({ state: "done", reply: undefined, turn: "end", toast: "none" });
    expect(stop("Build passed.\nkomux: brief toast")).toMatchObject({ toast: "brief" });
    expect(stop("Shall I start?")).toEqual({ state: "done", reply: "Shall I start?", turn: "end" });
    expect(stop("KOMUX: NO TOAST\nbut then more")).not.toHaveProperty("toast");
    expect(stop(`${"x".repeat(9000)}\nKOMUX: BRIEF TOAST`)).toMatchObject({ toast: "brief", reply: "x".repeat(8000) });
  });

  test("session starts, prompts and ends report which session the pane holds", () => {
    expect(sessionForEvent({ hook_event_name: "SessionStart", session_id: "s1" })).toBe("s1");
    expect(sessionForEvent({ hook_event_name: "UserPromptSubmit", session_id: "s1" })).toBe("s1");
    expect(sessionForEvent({ hook_event_name: "SessionEnd", session_id: "s1" })).toBe("s1");
    expect(sessionForEvent({ hook_event_name: "Stop", session_id: "s1" })).toBeUndefined();
    expect(sessionForEvent({ hook_event_name: "SessionStart" })).toBeUndefined();
  });

  test("the permission form shows the command and offers the suggested rule", () => {
    const form = permissionForm(bash);
    expect(form.title).toBe("Allow Bash?");
    expect(form.description).toBe("Remove node_modules");
    expect(form.elements[0]).toEqual({ type: "note", text: "rm -rf node_modules" });
    expect(form.elements[1]).toMatchObject({ options: [{ value: "allow" }, { value: "always", description: "Bash(rm -rf node_modules) in local settings" }, { value: "deny" }] });
    expect(permissionForm({ ...bash, permission_suggestions: undefined }).elements[1]).toMatchObject({ options: [{ value: "allow" }, { value: "deny" }] });
  });

  test("answers become hook decisions", () => {
    const wrap = (decision: object) => ({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
    expect(permissionDecision(bash, { decision: "allow" })).toEqual(wrap({ behavior: "allow" }));
    expect(permissionDecision(bash, { decision: "always" })).toEqual(wrap({ behavior: "allow", updatedPermissions: [bash.permission_suggestions![0]] }));
    expect(permissionDecision(bash, { decision: "deny", reason: " too risky " })).toEqual(wrap({ behavior: "deny", message: "too risky" }));
    expect(permissionDecision(bash, { decision: "deny" })).toEqual(wrap({ behavior: "deny", message: "The user denied this in komux" }));
  });

  test("Claude's questions become a form and its answers come back keyed by question", () => {
    const questions: ClaudeQuestion[] = [
      { question: "Which framework?", header: "Framework", options: [{ label: "React", description: "Components" }, { label: "Vue" }], multiSelect: false },
      { question: "Which checks?", options: [{ label: "lint" }, { label: "test" }], multiSelect: true },
    ];
    const form = questionForm(questions);
    expect(form.title).toBe("Claude asks: Framework");
    expect(form.elements).toMatchObject([
      { type: "choice", id: "q0", label: "Which framework?", multi: false, options: [{ value: "React", description: "Components" }, { value: "Vue" }] },
      { type: "choice", id: "q1", multi: true },
    ]);
    expect(questionAnswers(questions, { q0: "Svelte", q1: ["lint", "test"] })).toEqual({ "Which framework?": "Svelte", "Which checks?": "lint, test" });
  });

  test("plan review renders the plan and maps answers to Claude decisions", () => {
    const toolInput = { plan: "# Plan", planFilePath: "/tmp/plan.md" };
    expect(planForm("# Plan").elements[0]).toEqual({ type: "markdown", text: "# Plan" });
    const decision = (answer: Parameters<typeof planDecision>[1]) => (planDecision(toolInput, answer) as { hookSpecificOutput: { decision: unknown } } | undefined)?.hookSpecificOutput.decision;
    const allow = (mode: string) => ({ behavior: "allow", updatedInput: toolInput, updatedPermissions: [{ type: "setMode", mode, destination: "session" }] });
    expect(decision({ decision: "auto" })).toEqual(allow("auto"));
    expect(decision({ decision: "edits" })).toEqual(allow("acceptEdits"));
    expect(decision({ decision: "review" })).toEqual(allow("default"));
    expect(decision({ decision: "keep", feedback: " Split step 2 " })).toEqual({ behavior: "deny", message: "Split step 2" });
    expect(decision({ decision: "keep", feedback: "" })).toEqual({ behavior: "deny", message: "The user wants to keep planning." });
    expect(decision("dismissed")).toEqual({ behavior: "deny", message: "The user dismissed the plan.", interrupt: true });
    expect(decision({})).toBeUndefined();
  });

  test("a background session's hook reports to the pane it is attached in", async () => {
    const socket = join(dir, "attached.sock");
    const proc = join(dir, "proc");
    mkdirSync(join(proc, "42"), { recursive: true });
    writeFileSync(join(proc, "42", "cmdline"), "claude\0attach\0e3002ad1\0");
    writeFileSync(join(proc, "42", "environ"), `KOMUX_SOCKET=${socket}\0KOMUX_PANE_ID=7\0`);
    const requests: ControlRequest[] = [];
    const server = serveControl(socket, (request) => {
      requests.push(request);
      return { ok: true };
    });
    const previousSocket = process.env.KOMUX_SOCKET;
    const previousPane = process.env.KOMUX_PANE_ID;
    try {
      await runHook(JSON.stringify({ hook_event_name: "Stop", session_id: "e3002ad1-66a9-4a1c" }), {}, proc);
    } finally {
      server.stop();
      restore("KOMUX_SOCKET", previousSocket);
      restore("KOMUX_PANE_ID", previousPane);
    }
    expect(requests).toEqual([{ method: "agent.state", params: { paneId: 7, state: "done", turn: "end" } }]);
  });

  test("the wake hook waits for the pane's open form and returns its answer once", async () => {
    const env = { KOMUX_SOCKET: join(dir, "wake.sock"), KOMUX_PANE_ID: "5" };
    const store = new AskStore(join(dir, "wake-asks"));
    expect(await waitForAnswers(env, {}, store, 5)).toBeUndefined();
    const ask = await store.create({ title: "Deploy?", elements: [] }, "komux", { socket: env.KOMUX_SOCKET, paneId: 5 });
    await store.create({ title: "Elsewhere", elements: [] }, "komux", { socket: env.KOMUX_SOCKET, paneId: 6 });
    const woken = waitForAnswers(env, {}, store, 5);
    await Bun.sleep(20);
    await store.complete(ask.id, { status: "submitted", values: { go: true } });
    expect(await woken).toContain(`"Deploy?" (${ask.id}) was answered: {"go":true}`);
    expect(await waitForAnswers(env, {}, store, 5)).toBeUndefined();
    expect(await waitForAnswers({}, {}, store, 5)).toBeUndefined();
  });

  test("a prompt tells the agent about forms closed while it was not waiting", async () => {
    const env = { KOMUX_SOCKET: join(dir, "missing.sock"), KOMUX_PANE_ID: "9", KOMUX_STATE_DIR: join(dir, "notice-state") };
    const previous = process.env.KOMUX_STATE_DIR;
    process.env.KOMUX_STATE_DIR = env.KOMUX_STATE_DIR;
    try {
      const store = new AskStore();
      const owner = { socket: env.KOMUX_SOCKET, paneId: 9 };
      const dismissed = await store.create({ title: "Which branch?", elements: [] }, "komux", owner);
      const answered = await store.create({ title: "Ship it?", elements: [] }, "komux", owner);
      await store.complete(dismissed.id, { status: "cancelled" });
      await store.complete(answered.id, { status: "submitted", values: { ship: true } });
      const prompt = JSON.stringify({ hook_event_name: "UserPromptSubmit" });
      const context = JSON.parse((await runHook(prompt, env))!).hookSpecificOutput.additionalContext;
      expect(context).toContain(`"Which branch?" (${dismissed.id}) was dismissed`);
      expect(context).toContain(`"Ship it?" (${answered.id}) was answered: {"ship":true}`);
      expect(await runHook(prompt, env)).toBeUndefined();
    } finally {
      restore("KOMUX_STATE_DIR", previous);
    }
  });

  test("does nothing outside komux", async () => {
    expect(await runHook(JSON.stringify({ hook_event_name: "Stop" }), {})).toBeUndefined();
  });

  test("reports state changes and answers permission requests through a popup", async () => {
    const socket = join(dir, "control.sock");
    const requests: ControlRequest[] = [];
    const owners: unknown[] = [];
    const server = serveControl(socket, async (request) => {
      requests.push(request);
      if (request.method === "popup.open") {
        const command = request.params.command;
        const askId = command[command.indexOf("--ask") + 1]!;
        const store = new AskStore(command[command.indexOf("--asks-dir") + 1]!);
        owners.push((await store.meta(askId)).owner);
        setTimeout(() => store.complete(askId, { status: "submitted", values: { decision: "deny", reason: "not now" } }), 20);
      }
      return { ok: true };
    });
    const env = { KOMUX_SOCKET: socket, KOMUX_PANE_ID: "7", KOMUX_STATE_DIR: join(dir, "state") };
    const previous = process.env.KOMUX_STATE_DIR;
    const previousSocket = process.env.KOMUX_SOCKET;
    const previousPane = process.env.KOMUX_PANE_ID;
    Object.assign(process.env, env);
    try {
      expect(await runHook(JSON.stringify({ hook_event_name: "UserPromptSubmit" }), env)).toBeUndefined();
      const output = await runHook(JSON.stringify(bash), env);
      expect(JSON.parse(output!)).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "not now" } } });
    } finally {
      server.stop();
      restore("KOMUX_STATE_DIR", previous);
      restore("KOMUX_SOCKET", previousSocket);
      restore("KOMUX_PANE_ID", previousPane);
    }
    expect(requests.map((request) => request.method)).toEqual(["agent.state", "agent.state", "popup.open", "agent.state"]);
    expect(requests[0]).toEqual({ method: "agent.state", params: { paneId: 7, state: "working", turn: "prompt" } });
    expect(requests[2]).toMatchObject({ params: { title: "Allow Bash?", paneId: 7 } });
    expect(owners).toEqual([undefined]);
  });

  test("Esc on a Claude popup hides it, and an answer given after that still reaches Claude", async () => {
    const socket = join(dir, "later.sock");
    const requests: ControlRequest[] = [];
    const server = serveControl(socket, async (request) => {
      requests.push(request);
      if (request.method === "popup.open") {
        const command = request.params.command;
        const askId = command[command.indexOf("--ask") + 1]!;
        const store = new AskStore(command[command.indexOf("--asks-dir") + 1]!);
        const hide = popupHider(await store.spec(askId), { KOMUX_SOCKET: socket, KOMUX_PANE_ID: "40" });
        setTimeout(() => hide!(), 10);
        setTimeout(() => store.complete(askId, { status: "submitted", values: { decision: "allow" } }), 80);
      }
      return { ok: true };
    });
    const previous = { state: process.env.KOMUX_STATE_DIR, socket: process.env.KOMUX_SOCKET, pane: process.env.KOMUX_PANE_ID };
    Object.assign(process.env, { KOMUX_SOCKET: socket, KOMUX_PANE_ID: "7", KOMUX_STATE_DIR: join(dir, "later-state") });
    try {
      const write = { tool_name: "Write", input: { file_path: "/tmp/a.txt" } };
      expect(await decidePermission(write, process.env)).toEqual({ behavior: "allow", updatedInput: write.input });
    } finally {
      server.stop();
      restore("KOMUX_STATE_DIR", previous.state);
      restore("KOMUX_SOCKET", previous.socket);
      restore("KOMUX_PANE_ID", previous.pane);
    }
    expect(requests.map((request) => request.method)).toEqual(["agent.state", "popup.open", "popup.hide", "agent.state"]);
    expect(requests[2]).toEqual({ method: "popup.hide", params: { paneId: 40 } });
    expect(requests[3]).toMatchObject({ params: { state: "working" } });
  });

  test("Claude popups say Esc means later, and other forms keep Esc as cancel outside komux", () => {
    expect(permissionForm(bash).escape).toBe("later");
    expect(planForm("# Plan").escape).toBe("later");
    expect(questionForm([{ question: "Tea?", options: [{ label: "Yes" }] }]).escape).toBe("later");
    expect(popupHider(permissionForm(bash), {})).toBeUndefined();
    expect(popupHider({ title: "Hi", elements: [] }, { KOMUX_SOCKET: "/s", KOMUX_PANE_ID: "1" })).toBeUndefined();
    expect(popupHider(permissionForm(bash), { KOMUX_SOCKET: "/s", KOMUX_PANE_ID: "1" })).toBeFunction();
  });

  test("native komux Claude sessions answer their own permission requests and questions", async () => {
    const env = { KOMUX_SOCKET: "/nowhere", KOMUX_PANE_ID: "7", KOMUX_NATIVE_CLAUDE: "1" };
    const request = { hook_event_name: "PermissionRequest", tool_name: "Write", tool_input: { file_path: "/a" } };
    const question = { hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Tea?", options: [{ label: "Yes" }] }] } };
    expect(await runHook(JSON.stringify(request), env)).toBeUndefined();
    expect(await runHook(JSON.stringify(question), env)).toBeUndefined();
  });

  test("Claude's background commands run as komux jobs from a pane, and nowhere else", async () => {
    const inPane = { KOMUX_SOCKET: "/nowhere", KOMUX_PANE_ID: "7" };
    const tool_input = { command: "cd api && echo 'up'", description: "Start the API", run_in_background: true };
    const background = { hook_event_name: "PreToolUse" as const, tool_name: "Bash" as const, tool_input };
    expect(backgroundAsJob(background, ["komux"])).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { ...tool_input, command: `komux job run --wait --name 'Start the API' -- bash -c 'cd api && echo '\\''up'\\'''` },
      },
    });
    expect(JSON.parse((await runHook(JSON.stringify(background), inPane))!).hookSpecificOutput.updatedInput.command).toContain("job run --wait");
    expect(await runHook(JSON.stringify(background), {})).toBeUndefined();
    expect(await runHook(JSON.stringify({ ...background, tool_input: { command: "ls" } }), inPane)).toBeUndefined();
    expect(backgroundAsJob({ ...background, tool_input: { command: "komux job run -- make", run_in_background: true } }, ["komux"])).toBeUndefined();
    expect(backgroundAsJob(background, ["komux"], true)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { ...tool_input, command: `komux job run --name 'Start the API' -- bash -c 'cd api && echo '\\''up'\\'''`, run_in_background: false },
      },
    });
    const wrapped = { ...bash, tool_input: { command: "komux job run --wait --name x -- bash -c ls" } };
    expect(permissionForm(wrapped, ["komux"]).elements[1]).toMatchObject({ options: [{ value: "allow" }, { value: "deny" }] });
  });

  test("a long-lived command starts as a job that outlives the call, and the call returns at once", async () => {
    const socket = join(dir, "stack.sock");
    const server = serveControl(socket, (request) => ({ ok: true, result: request.method === "agent.command" ? { longLived: request.params.command.includes("scripts/up") } : undefined }));
    const env = { KOMUX_SOCKET: socket, KOMUX_PANE_ID: "7" };
    const run = async (command: string) => JSON.parse((await runHook(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command, description: "stack", run_in_background: true } }), env))!).hookSpecificOutput.updatedInput;
    try {
      const stack = await run("./scripts/up");
      expect(stack.command).toMatch(/job run --name stack -- bash -c/);
      expect(stack.run_in_background).toBe(false);
      const build = await run("./scripts/build");
      expect(build.command).toContain("job run --wait");
      expect(build.run_in_background).toBe(true);
    } finally {
      server.stop();
    }
  });
});

describe("unseenNotice", () => {
  test("tells Claude a put-off form should not be asked again now", () => {
    const meta = { id: "a-00000000", title: "Deploy", createdAt: "", host: "komux" };
    const notice = unseenNotice([{ meta, result: { status: "deferred", reason: "busy" } }, { meta, result: { status: "cancelled" } }]);
    expect(notice).toContain(`"Deploy" (a-00000000) was put off: the user will answer later ("busy"). Don't ask it again now.`);
    expect(notice).toContain("was dismissed without an answer");
  });
});

#!/usr/bin/env bun
import { constants } from "node:os";
import { parseArgs } from "node:util";
import { z } from "zod";
import { AlreadyAnsweredError, answer, ask, askOwner, reopen } from "./ask/ask.ts";
import { HostLaunchError, hostNames, shellQuote, type HostName } from "./ask/hosts.ts";
import { AskStore, UnknownAskError } from "./ask/store.ts";
import { UnsafeDirectoryError } from "./private-dir.ts";
import { formSpec, parseFormSpec, type FormSpec } from "./form/schema.ts";
import { runHook, waitForAnswers } from "./hooks/hook.ts";
import { isUnknownMethod, sendControl } from "./mux/control.ts";
import { formAnswer } from "./mux/inbox.ts";
import { formatDuration, JobLogLines, parseDuration, waitForLine, type JobProgress } from "./mux/job-wait.ts";
import type { ReplyChoice } from "./mux/peek.ts";
import { ScriptLaunchError, UnknownScriptError } from "./script/store.ts";
import { defaultSessionName, listSessions, quitSession, SessionError } from "./mux/session/sessions.ts";

const usage = `komux: a terminal multiplexer agents can drive

Usage:
  komux [attach [NAME]]
      Attach to session NAME (default "main"), starting it if it is not running.
      Detach with Ctrl Space d; the session keeps running.
  komux ls
      List running sessions.
  komux kill NAME
      End a session and every program running in it.
  komux project NAME|PATH|--repo OWNER/REPO [--layout NAME] [--arg KEY=VALUE]... [--no-focus]
      From inside a session, open a project in a new tab, or switch to its tab if it is open.
      --repo finds the repo's clone under the project roots. --layout picks a layout, and
      --arg fills in the args it declares. --no-focus opens it without going there.
  komux pane open [--right|--below|--tab|--popup] [--name NAME] [--no-focus] [--width PCT] [--height PCT] -- COMMAND...
      From inside a session, open a pane running COMMAND beside this one, or over this tab with --popup.
      A popup closes when COMMAND succeeds; --width and --height size it. Prints the new pane's id.
  komux claude new DIR --prompt TEXT [--label KEY=VALUE]... [--name NAME] [--no-focus]
      From inside a session, open a new workspace in DIR with its usual layout and a fresh Claude
      given TEXT as its first message. --label adds workspace labels, such as strand=PATH for
      ponpoko. --no-focus opens it without going there.
  komux claude compose --from-stdin --label LABEL
      From inside a pane, open the message box for this tab's Claude with stdin attached as context.
      The label names the context in the box; on send, the context goes ahead of the message.
  komux claude [--resume ID|--continue] [--mode MODE] [--prompt TEXT] [-- CLAUDE_ARGS...]
      Run a Claude Code session in this pane with komux drawing the conversation (experimental).
      From anywhere else in the tab, Alt+c sends it a message.
      --mode starts it in default, acceptEdits, plan or auto mode; /mode or Shift+Tab changes it later.
  komux job run [--name NAME] [--wait] -- COMMAND...
      From inside a session, run COMMAND out of sight as a job in this tab; a toast says when it is done.
      Prints the job's id. With --wait, print the job's output as it runs and exit with its exit code.
      Without it, the job keeps running after this command returns.
  komux job wait NAME --until PATTERN [--new] [--timeout DURATION]
      Wait until a line of the job's output matches the regular expression PATTERN, and print that line.
      Output from before the wait counts, and says so; with --new, only output printed after the wait
      starts counts, such as after restarting part of a stack. Exits 1 if the job ends first, and 124
      after --timeout (such as 90s, 9m or 1h; none by default). An agent's Bash tool stops waiting
      after its own timeout, at most 600000ms, so agents pass 9m and set that Bash timeout.
  komux job stop NAME
      Stop the job and close it.
  komux job restart NAME
      Stop the job if it is running, and run its command again in the same job.
      NAME is a job's name in this tab, or #ID for any job by its id.
  komux script run FILE.ts|- [--input JSON] [--name NAME] [--show] [--dock] [--wait] [--timeout SECONDS]
      From inside a pane, run a TypeScript program as a job in a sandbox that can only draw komux panels,
      ask questions, toast, and set dock and tray text. It can't run commands, touch files or reach the network.
      Prints {"id", ...}; with --wait, also waits for its first replies or its end.
  komux script send ID JSON
      Deliver JSON to the script's komux.onMessage handler.
  komux script wait ID [--timeout SECONDS]
      Print the script's status and any replies not yet read, waiting for one if there are none.
  komux script stop ID
      End a running script.
  komux script ls
      List scripts and their status.
  komux script types
      Print the TypeScript declarations of what a script can use.
  komux ask [spec.json|-] [--wait] [--timeout SECONDS] [--host auto|komux|zellij|tmux|none]
      Open a form for the user and print {"id", "host", "message", "status", ...}.
      With --wait, block until the user answers (or the timeout passes); killing it withdraws the form.
  komux wait ID [--timeout SECONDS]
      Print the ask's result, waiting for it if necessary. Without --timeout, waits forever.
  komux open ID [--host ...]
      Show a pending ask's form, for example when no host was detected when it was asked.
  komux pending
      List asks that have not been answered.
  komux form spec.json
      Show a form in this terminal and print the result.
  komux form spec.json --item ID
      Show a plugin inbox item's form in this terminal and hand the answer to the plugin.
  komux form --ask ID [--asks-dir DIR]
      Show a stored ask's form in this terminal and record the answer.
      Closing the form records a cancel.
  komux schema
      Print the JSON Schema for form specs.
  komux mcp
      Run the MCP server on stdio.
  komux hook
      Claude Code hook: reads the hook's JSON on stdin and reports the agent's state to komux.
      Permission requests become a popup in the agent's tab. Does nothing outside komux.
  komux peek spec.json --pane ID [--list] [--item ID]
      Show an agent's reply (what Alt and a toast's number opens); a typed reply is sent to pane ID.
      With --list, the file lists the agent's replies to pick one from.
      With --item, a sent reply also answers that item in the plugin's inbox.
  komux setup [--yes|--pick|--remove]
      List komux's Claude Code hooks, skill and rules and whether each is set up in Claude's config.
      --yes sets up what is missing, --pick chooses in a form, --remove takes them out again.
      Skills and rules are links into this checkout, so they follow it as it updates.
  komux hooks [--install]
      List the Claude Code hooks komux needs that are missing from your settings, or add them.
  komux hook --wake
      Claude Code Stop hook to run with asyncRewake: waits until a form this pane opened is answered
      or dismissed, then exits 2 with the answer so Claude wakes up and reads it.

Results are JSON: {"status":"submitted","values":{...}}, {"status":"cancelled"}, {"status":"deferred","reason"?:"..."}, or {"status":"pending"}.`;

class UsageError extends Error {}

class OldServerError extends SessionError {}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  switch (command) {
    case "ask":
      return askCommand(rest);
    case "wait":
      return waitCommand(rest);
    case "open":
      return openCommand(rest);
    case "pending":
      return print(await new AskStore().pending());
    case "form":
      return formCommand(rest);
    case "schema":
      return print(z.toJSONSchema(formSpec));
    case "mcp":
      return (await import("./mcp/server.ts")).serveStdio();
    case "peek":
      return peekCommand(rest);
    case "hooks":
      return hooksCommand(rest);
    case "setup":
      return setupCommand(rest);
    case "hook":
      return rest[0] === "--wake" ? wakeCommand() : hookCommand();
    case undefined:
      return (await import("./mux/session/client.ts")).attachSession(defaultSessionName);
    case "attach":
      return (await import("./mux/session/client.ts")).attachSession(rest[0] ?? defaultSessionName);
    case "ls":
      return listCommand();
    case "kill":
      return quitSession(requireName(rest));
    case "project":
      return projectCommand(rest);
    case "pane":
      return paneCommand(rest);
    case "job":
      return jobCommand(rest);
    case "claude":
      return claudeCommand(rest);
    case "script":
      return scriptCommand(rest);
    case "server":
      return (await import("./mux/session/server.ts")).runServer(requireName(rest));
    case "help":
    case "--help":
    case "-h":
      console.log(usage);
      return;
    default:
      throw new UsageError(`unknown command ${command}`);
  }
}

async function askCommand(args: string[]): Promise<void> {
  const { values, positionals } = parse(args, {
    wait: { type: "boolean", default: false },
    timeout: { type: "string" },
    host: { type: "string", default: "auto" },
  });
  const spec = await readSpec(positionals[0] ?? "-");
  const waitMs = values.wait ? timeoutMs(values.timeout) : 0;
  const withdraw = new AbortController();
  let caught: "SIGTERM" | "SIGINT" | "SIGHUP" | undefined;
  if (values.wait) {
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
      process.on(signal, () => {
        caught = signal;
        withdraw.abort();
      });
    }
  }
  const outcome = await ask(new AskStore(), spec, hostOption(values.host), waitMs, { owner: askOwner(process.env), signal: withdraw.signal });
  print({ id: outcome.id, host: outcome.launch.host, message: outcome.launch.message, ...outcome.status });
  if (caught) process.exit(128 + constants.signals[caught]);
}

async function waitCommand(args: string[]): Promise<void> {
  const { values, positionals } = parse(args, { timeout: { type: "string" } });
  const id = requireId(positionals);
  print({ id, ...(await new AskStore().wait(id, timeoutMs(values.timeout))) });
}

async function openCommand(args: string[]): Promise<void> {
  const { values, positionals } = parse(args, { host: { type: "string", default: "auto" } });
  const id = requireId(positionals);
  const launch = await reopen(new AskStore(), id, hostOption(values.host));
  print({ id, host: launch.host, message: launch.message });
}

async function formCommand(args: string[]): Promise<void> {
  const { values, positionals } = parse(args, { ask: { type: "string" }, "asks-dir": { type: "string" }, item: { type: "string" } });
  if (values.ask !== undefined) {
    await answer(new AskStore(values["asks-dir"]), values.ask);
    return;
  }
  const [source] = positionals;
  if (source === undefined || source === "-") {
    throw new UsageError("komux form needs a spec file; stdin is reserved for the keyboard");
  }
  const result = await (await import("./form/show.ts")).showForm(await readSpec(source), async () => {});
  if (values.item === undefined) return print(result);
  const handled = formAnswer(result);
  const socket = process.env.KOMUX_SOCKET;
  if (handled && socket) await sendControl(socket, { method: "inbox.handle", params: { id: values.item, ...handled } }).catch(() => undefined);
}

function parse<T extends NonNullable<Parameters<typeof parseArgs>[0]>["options"]>(args: string[], options: T) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

async function readSpec(source: string): Promise<FormSpec> {
  const text = source === "-" ? await Bun.stdin.text() : await Bun.file(source).text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`form spec is not valid JSON: ${(error as Error).message}`);
  }
  return parseFormSpec(json);
}

function timeoutMs(seconds: string | undefined): number {
  if (seconds === undefined) return Number.POSITIVE_INFINITY;
  const parsed = Number(seconds);
  if (!Number.isFinite(parsed) || parsed < 0) throw new UsageError(`--timeout must be a number of seconds, got ${seconds}`);
  return parsed * 1000;
}

function hostOption(host: string | boolean | undefined): HostName {
  if (!hostNames.includes(host as HostName)) throw new UsageError(`--host must be one of ${hostNames.join(", ")}`);
  return host as HostName;
}

function requireId(positionals: string[]): string {
  const [id] = positionals;
  if (!id) throw new UsageError("missing id");
  return id;
}

async function hookCommand(): Promise<void> {
  try {
    const output = await runHook(await Bun.stdin.text(), process.env);
    if (output) console.log(output);
  } catch (error) {
    console.error(`komux hook: ${(error as Error).message}`);
  }
  process.exit(0);
}

async function peekCommand(args: string[]): Promise<void> {
  const { values, positionals } = parse(args, { pane: { type: "string" }, list: { type: "boolean" }, item: { type: "string" } });
  const [source] = positionals;
  if (!source) throw new UsageError("komux peek needs a spec file");
  const { showForm } = await import("./form/show.ts");
  const { peekSpec, pickSpec } = await import("./mux/peek.ts");
  const list = values.list || (await holdsReplyList(source)) ? await readReplyList(source) : undefined;
  let text = "";
  if (list) {
    for (;;) {
      const picked = await showForm(pickSpec(list.title, list.replies), async () => {});
      const choice = picked.status === "submitted" ? list.replies[Number(picked.values.pick)] : undefined;
      if (!choice) return;
      const result = await showForm(peekSpec(list.title, choice.text), async () => {});
      if (result.status !== "submitted") continue;
      text = typeof result.values.reply === "string" ? result.values.reply.trim() : "";
      break;
    }
  } else {
    const result = await showForm(await readSpec(source), async () => {});
    text = result.status === "submitted" && typeof result.values.reply === "string" ? result.values.reply.trim() : "";
  }
  const paneId = Number(values.pane);
  const socket = process.env.KOMUX_SOCKET;
  if (!text || !socket || !Number.isInteger(paneId)) return;
  await sendControl(socket, { method: "agent.prompt", params: { paneId, text, ...(values.item ? { inbox: values.item } : {}) } }).catch(() => undefined);
}

async function holdsReplyList(source: string): Promise<boolean> {
  if (source === "-") return false;
  const json: unknown = await Bun.file(source).json().catch(() => undefined);
  return typeof json === "object" && json !== null && "replies" in json && !("elements" in json);
}

async function readReplyList(source: string): Promise<{ title: string; replies: ReplyChoice[] }> {
  const json: unknown = await (source === "-" ? Bun.stdin.json() : Bun.file(source).json()).catch(() => undefined);
  if (typeof json !== "object" || json === null || !("replies" in json) || !Array.isArray(json.replies)) throw new UsageError(`${source} is not a list of replies`);
  const replies: unknown[] = json.replies;
  const valid = (entry: unknown): entry is ReplyChoice =>
    typeof entry === "object" && entry !== null && "label" in entry && typeof entry.label === "string" && "text" in entry && typeof entry.text === "string";
  if (replies.length === 0 || !replies.every(valid)) throw new UsageError(`${source} lists replies that each need a label and text`);
  const title = "title" in json && typeof json.title === "string" ? json.title : "Replies";
  return { title, replies };
}

async function setupCommand(args: string[]): Promise<void> {
  const { values, positionals } = parse(args, { yes: { type: "boolean" }, pick: { type: "boolean" }, remove: { type: "boolean" } });
  if (positionals.length > 0) throw new UsageError(`unexpected ${positionals[0]}`);
  if ([values.yes, values.pick, values.remove].filter(Boolean).length > 1) throw new UsageError("give one of --yes, --pick and --remove");
  const { setupItems, stateMarks } = await import("./claude/setup.ts");
  const { claudeConfigDir } = await import("./claude/sessions.ts");
  const items = await setupItems();
  const width = Math.max(...items.map((item) => item.label.length));
  const line = (item: (typeof items)[number], text: string) => `  ${stateMarks[item.state]} ${item.label.padEnd(width)}  ${text}`;
  if (values.remove) {
    for (const item of items) {
      const outcome = await item.remove();
      if (outcome) console.log(`  ${item.label.padEnd(width)}  ${outcome}`);
    }
    return;
  }
  const needed = items.filter((item) => item.state !== "installed");
  let chosen = values.yes ? needed : [];
  if (values.pick) {
    const result = await (await import("./form/show.ts")).showForm(
      {
        title: "komux setup",
        description: `Claude Code's config in ${claudeConfigDir()}`,
        elements: [
          {
            type: "choice",
            id: "items",
            label: "Set up",
            multi: true,
            other: false,
            options: items.map((item) => ({ value: item.id, label: `${stateMarks[item.state]} ${item.label}`, description: item.detail })),
            default: needed.map((item) => item.id),
          },
        ],
        submitLabel: "Set up",
      },
      async () => {},
    );
    if (result.status !== "submitted") return;
    const picked = new Set(Array.isArray(result.values.items) ? result.values.items : []);
    chosen = items.filter((item) => picked.has(item.id) && item.state !== "installed");
  }
  if (!values.yes && !values.pick) {
    console.log(`Claude Code setup for komux, in ${claudeConfigDir()}:\n`);
    for (const item of items) console.log(line(item, item.detail));
    if (needed.length > 0) console.log(`\nRun \`komux setup --yes\` to set up the ${needed.length} not marked ✓, or \`komux setup --pick\` to choose.`);
    return;
  }
  if (chosen.length === 0) return console.log("Nothing to set up.");
  let failed = false;
  for (const item of chosen) {
    const outcome = await item.apply().then(
      (done) => `${stateMarks.installed} ${item.label.padEnd(width)}  ${done}`,
      (error: Error) => ((failed = true), `${stateMarks.missing} ${item.label.padEnd(width)}  ${error.message}`),
    );
    console.log(`  ${outcome}`);
  }
  if (failed) process.exitCode = 1;
}

async function hooksCommand(args: string[]): Promise<void> {
  const { values } = parse(args, { install: { type: "boolean" } });
  const setup = await import("./claude/hooks-setup.ts");
  const { user: path, local: localPath } = setup.settingsPaths();
  const [settings, local] = await Promise.all([setup.readSettings(path), setup.readSettings(localPath)]);
  const missing = setup.missingHooks([settings, local]);
  if (missing.length === 0) return console.log(`komux hooks are up to date in ${path}`);
  if (!values.install) {
    console.log(`Missing or out of date in ${path}:`);
    for (const hook of missing) console.log(`  ${hook.label}: ${hook.why}`);
    return console.log("Run `komux hooks --install` to add them.");
  }
  const backup = await setup.writeSettings(path, setup.installHooks(settings, [local], setup.defaultHookCommand()));
  console.log(`Installed ${missing.length} komux hooks in ${path}${backup ? `; the old file is at ${backup}` : ""}`);
}

async function wakeCommand(): Promise<void> {
  let input = {};
  try {
    input = JSON.parse(await Bun.stdin.text());
  } catch {}
  const notice = await waitForAnswers(process.env, input).catch(() => undefined);
  if (!notice) process.exit(0);
  console.error(notice);
  process.exit(2);
}

async function newClaudeCommand(args: string[]): Promise<void> {
  const { values, positionals } = parse(args, { prompt: { type: "string" }, label: { type: "string", multiple: true }, name: { type: "string" }, "no-focus": { type: "boolean" } });
  const [target, ...extra] = positionals;
  if (extra.length > 0) throw new UsageError(`unexpected ${extra[0]}`);
  if (!target) throw new UsageError("missing the directory to work in");
  if (!values.prompt) throw new UsageError("missing --prompt");
  const socket = process.env.KOMUX_SOCKET;
  if (!socket) throw new UsageError("komux claude new works from inside a komux session");
  const labels = Object.fromEntries((values.label ?? []).map(layoutArg));
  const params = { target, prompt: values.prompt, ...(Object.keys(labels).length > 0 ? { labels } : {}), ...(values.name ? { name: values.name } : {}), focus: !values["no-focus"] };
  const response = await sendControl(socket, { method: "claude.new", params }).catch((error: Error) => {
    throw new SessionError(error.message);
  });
  if (!response.ok) throw new SessionError(response.error);
}

async function projectCommand(args: string[]): Promise<void> {
  const { values, positionals } = parse(args, { repo: { type: "string" }, layout: { type: "string" }, arg: { type: "string", multiple: true }, "no-focus": { type: "boolean" } });
  const [target, ...extra] = positionals;
  if (extra.length > 0) throw new UsageError(`unexpected ${extra[0]}`);
  if (target && values.repo) throw new UsageError("give a project name or --repo, not both");
  if (!target && !values.repo) throw new UsageError("missing project name or path");
  if (values.repo && !/^[^/\s]+\/[^/\s]+$/.test(values.repo)) throw new UsageError(`--repo must look like OWNER/REPO, got ${values.repo}`);
  const layoutArgs = Object.fromEntries((values.arg ?? []).map(layoutArg));
  const socket = process.env.KOMUX_SOCKET;
  if (!socket) throw new UsageError("komux project works from inside a komux session");
  const choice = { ...(values.layout ? { layout: values.layout } : {}), args: layoutArgs, focus: !values["no-focus"] };
  const params = target ? { target, ...choice } : { repo: values.repo!, ...choice };
  const response = await sendControl(socket, { method: "project.open", params }).catch((error: Error) => {
    throw new SessionError(error.message);
  });
  if (!response.ok) throw new SessionError(response.error);
}

async function composeFromStdin(label: string | undefined): Promise<void> {
  if (!label) throw new UsageError("--from-stdin needs --label");
  const socket = process.env.KOMUX_SOCKET;
  const paneId = Number(process.env.KOMUX_PANE_ID);
  if (!socket || !Number.isInteger(paneId)) throw new UsageError("komux claude compose --from-stdin works from inside a komux pane");
  const text = (await Bun.stdin.text()).trim();
  if (!text) throw new UsageError("nothing on stdin to attach");
  const response = await sendControl(socket, { method: "claude.compose", params: { paneId, context: { text, label } } }).catch((error: Error) => {
    throw new SessionError(error.message);
  });
  if (!response.ok) throw new SessionError(response.error);
}

function layoutArg(arg: string): [string, string] {
  const split = arg.indexOf("=");
  if (split <= 0) throw new UsageError(`--arg must look like KEY=VALUE, got ${arg}`);
  return [arg.slice(0, split), arg.slice(split + 1)];
}

async function paneCommand(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand !== "open") throw new UsageError(`unknown pane command ${subcommand ?? ""}`.trim());
  const { values, positionals } = parse(rest, {
    right: { type: "boolean" },
    below: { type: "boolean" },
    tab: { type: "boolean" },
    popup: { type: "boolean" },
    width: { type: "string" },
    height: { type: "string" },
    name: { type: "string" },
    "no-focus": { type: "boolean" },
  });
  const placements = (["right", "below", "tab", "popup"] as const).filter((placement) => values[placement]);
  if (placements.length > 1) throw new UsageError("pick one of --right, --below, --tab, and --popup");
  const width = percent(values.width, "--width");
  const height = percent(values.height, "--height");
  if (positionals.length === 0) throw new UsageError("missing the command to run in the pane");
  const socket = process.env.KOMUX_SOCKET;
  const near = Number(process.env.KOMUX_PANE_ID);
  if (!socket || !Number.isInteger(near)) throw new UsageError("komux pane open works from inside a komux pane");
  const response = await sendControl(socket, {
    method: "pane.open",
    params: { command: positionals, near, placement: placements[0] ?? "right", name: values.name, focus: !values["no-focus"], width, height },
  }).catch((error: Error) => {
    throw new SessionError(error.message);
  });
  if (!response.ok) throw new SessionError(response.error);
  console.log((response.result as { paneId: number }).paneId);
}

async function claudeCommand(args: string[]): Promise<void> {
  const { runClaude, runCompose } = await import("./claude/run.ts");
  if (args[0] === "new") return newClaudeCommand(args.slice(1));
  if (args[0] === "compose") {
    const { values } = parse(args.slice(1), {
      socket: { type: "string" },
      name: { type: "string" },
      "from-stdin": { type: "boolean" },
      "context-file": { type: "string" },
      attachments: { type: "string" },
      label: { type: "string" },
    });
    if (values["from-stdin"]) return composeFromStdin(values.label);
    if (!values.socket) throw new UsageError("missing --socket");
    const attachments = values.attachments ? { file: values.attachments } : values["context-file"] ? { file: values["context-file"], label: values.label ?? "context" } : undefined;
    return runCompose(values.socket, values.name ?? "Claude", attachments);
  }
  const { values, positionals } = parse(args, { resume: { type: "string" }, continue: { type: "boolean" }, mode: { type: "string" }, prompt: { type: "string" } });
  if (values.resume && values.continue) throw new UsageError("pick one of --resume and --continue");
  const { parseMode, permissionModes } = await import("./claude/commands.ts");
  const mode = values.mode === undefined ? undefined : parseMode(values.mode);
  if (values.mode !== undefined && !mode) throw new UsageError(`--mode must be one of ${permissionModes.join(", ")}`);
  const picksItself = ["--resume", "-r", "--continue", "-c", "--session-id", "--fork-session", "--from-pr"];
  const pick = !values.resume && !values.continue && values.prompt === undefined && !positionals.some((arg) => picksItself.includes(arg.split("=")[0]!));
  const claudeArgs = [...(values.resume ? ["--resume", values.resume] : []), ...(values.continue ? ["--continue"] : []), ...(mode ? ["--permission-mode", mode] : []), ...positionals];
  const { claudeOptions } = await import("./claude/options.ts");
  try {
    claudeOptions(claudeArgs);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  return runClaude(claudeArgs, { pick, ...(values.prompt !== undefined ? { prompt: values.prompt } : {}) });
}

async function scriptCommand(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const { ScriptStore } = await import("./script/store.ts");
  switch (subcommand) {
    case "run": {
      const { values, positionals } = parse(rest, {
        input: { type: "string" },
        name: { type: "string" },
        show: { type: "boolean", default: false },
        dock: { type: "boolean", default: false },
        wait: { type: "boolean", default: false },
        timeout: { type: "string" },
      });
      const source = positionals[0] === undefined || positionals[0] === "-" ? await Bun.stdin.text() : await Bun.file(positionals[0]).text();
      const input = values.input === undefined ? null : jsonArg(values.input, "--input");
      const store = new ScriptStore();
      const { startScript } = await import("./script/run.ts");
      const meta = await startScript(store, source, input, { name: values.name, show: values.show, dock: values.dock });
      return print(values.wait ? await store.wait(meta.id, timeoutMs(values.timeout ?? "50")) : { id: meta.id, name: meta.name, status: "starting" });
    }
    case "send": {
      const [id, message] = rest;
      if (!id || message === undefined) throw new UsageError("komux script send takes an id and a JSON message");
      new ScriptStore().send(id, jsonArg(message, "the message"));
      return;
    }
    case "wait": {
      const { values, positionals } = parse(rest, { timeout: { type: "string" } });
      return print(await new ScriptStore().wait(requireId(positionals), timeoutMs(values.timeout)));
    }
    case "stop": {
      const store = new ScriptStore();
      const [id] = rest;
      if (!id) throw new UsageError("missing script id");
      const { stopScript } = await import("./script/run.ts");
      await stopScript(store, id);
      return print(store.take(id));
    }
    case "ls":
      return print(new ScriptStore().list().map(({ meta, status }) => ({ id: meta.id, name: meta.name, createdAt: meta.createdAt, status })));
    case "types":
      process.stdout.write(await Bun.file(new URL("./script/komux-script.d.ts", import.meta.url)).text());
      return;
    case "host":
      if (!rest[0]) throw new UsageError("missing script id");
      return (await import("./script/host.ts")).runScriptHost(rest[0]);
    default:
      throw new UsageError(`unknown script command ${subcommand ?? ""}`.trim());
  }
}

function jsonArg(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${what} is not valid JSON: ${(error as Error).message}`);
  }
}

type Control = (request: Parameters<typeof sendControl>[1], timeoutMs?: number) => Promise<unknown>;

function paneControl(command: string): { control: Control; near: number; socket: string } {
  const socket = process.env.KOMUX_SOCKET;
  const near = Number(process.env.KOMUX_PANE_ID);
  if (!socket || !process.env.KOMUX_PANE_ID || !Number.isInteger(near)) throw new UsageError(`komux job ${command} works from inside a komux pane`);
  const control: Control = async (request, timeoutMs) => {
    const response = await sendControl(socket, request, timeoutMs).catch((error: Error) => {
      throw new SessionError(error.message);
    });
    if (isUnknownMethod(response)) throw new OldServerError(`This komux server is older than \`komux job ${command}\`; restart komux to use it.`);
    if (!response.ok) throw new SessionError(response.error);
    return response.result;
  };
  return { control, near, socket };
}

async function jobCommand(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand === "wait") return jobWaitCommand(rest);
  if (subcommand === "stop" || subcommand === "restart") return jobControlCommand(subcommand, rest);
  if (subcommand !== "run") throw new UsageError(`unknown job command ${subcommand ?? ""}`.trim());
  const { values, positionals } = parse(rest, { name: { type: "string" }, wait: { type: "boolean" } });
  if (positionals.length === 0) throw new UsageError("missing the command to run as a job");
  const { control, near, socket } = paneControl("run");
  const { jobId, log } = (await control({ method: "job.run", params: { command: positionals, near, name: values.name, cwd: process.cwd(), env: definedEnv(), awaited: values.wait === true } })) as { jobId: number; log: string };
  if (!values.wait) {
    console.log(jobId);
    const name = shellQuote([values.name ?? `#${jobId}`]);
    console.error(`Started the job ${name} in komux; it keeps running after this command returns.\nTo wait until it is ready: komux job wait ${name} --until 'PATTERN' --timeout 9m, with the Bash tool's timeout set to 600000.`);
    return;
  }
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => {
      void sendControl(socket, { method: "job.stop", params: { jobId } }).finally(() => process.exit(128 + constants.signals[signal]));
    });
  }
  const output = new JobLogLines(log);
  for (;;) {
    const status = (await control({ method: "job.status", params: { jobId } })) as { state: string; code: number | null };
    const finished = status.state !== "running";
    if (finished) await Bun.sleep(300);
    const lines = await output.read(finished);
    if (lines.length > 0) process.stdout.write(lines.map((line) => `${line}\n`).join(""));
    if (finished) process.exit(status.code ?? 1);
    await Bun.sleep(300);
  }
}

async function jobControlCommand(subcommand: "stop" | "restart", args: string[]): Promise<void> {
  const { positionals } = parse(args, {});
  const [name] = positionals;
  if (!name || positionals.length > 1) throw new UsageError(`komux job ${subcommand} takes one job name`);
  const { control, near } = paneControl(subcommand);
  const found = (await control({ method: "job.find", params: { near, name } })) as { jobId: number; name: string };
  if (subcommand === "stop") {
    await control({ method: "job.stop", params: { jobId: found.jobId } });
    console.error(`Stopped the job "${found.name}".`);
    return;
  }
  await control({ method: "job.restart", params: { jobId: found.jobId } }, 15_000);
  console.error(`Restarted the job "${found.name}"; its output starts afresh. To wait until it is ready: komux job wait ${shellQuote([found.name])} --until 'PATTERN' --timeout 9m`);
}

async function jobWaitCommand(args: string[]): Promise<void> {
  const { values, positionals } = parse(args, { until: { type: "string" }, timeout: { type: "string" }, new: { type: "boolean" } });
  const [name] = positionals;
  if (!name || positionals.length > 1) throw new UsageError("komux job wait takes one job name");
  if (!values.until) throw new UsageError("missing --until PATTERN");
  let pattern: RegExp;
  try {
    pattern = new RegExp(values.until);
  } catch (error) {
    throw new UsageError(`--until is not a valid regular expression: ${(error as Error).message}`);
  }
  const timeoutMs = values.timeout === undefined ? undefined : parseDuration(values.timeout);
  if (timeoutMs === undefined && values.timeout !== undefined) throw new UsageError("--timeout takes a duration such as 90s, 9m or 1h");
  const { control, near } = paneControl("wait");
  const found = (await control({ method: "job.find", params: { near, name } })) as { jobId: number; name: string; log?: string; size?: number };
  if (!found.log) throw new SessionError(`"${found.name}" has no output to read`);
  const log = found.log;
  const progress = async (): Promise<JobProgress> => {
    for (let failures = 0; ; failures++) {
      try {
        const status = (await control({ method: "job.status", params: { jobId: found.jobId } })) as { state: string; code: number | null; started?: number };
        return { running: status.state === "running", code: status.code, ...(typeof status.started === "number" && { run: status.started }) };
      } catch (error) {
        if (!(error instanceof SessionError) || error instanceof OldServerError) throw error;
        if (error.message.endsWith("was closed")) return { running: false, code: null, closed: true };
        if (failures >= 20) throw new SessionError(`lost touch with komux while waiting for "${found.name}": ${error.message}`);
        await Bun.sleep(500);
      }
    }
  };
  const outcome = await waitForLine(pattern, new JobLogLines(log, values.new ? (found.size ?? "end") : "start"), progress, { timeoutMs, ...(!values.new && found.size !== undefined && { before: found.size }) });
  const job = `"${found.name}"`;
  const lastLines = (tail: string[]) => (tail.length > 0 ? `\nIts last lines:\n${tail.join("\n")}` : "");
  switch (outcome.kind) {
    case "ready":
      console.log(outcome.line);
      console.error(outcome.already ? `${job} was already ready: this line appeared before the wait started; use --new to wait for a fresh one` : `${job} is ready (matched after ${formatDuration(outcome.afterMs)})`);
      return;
    case "exited":
      console.error(`${job} ${outcome.closed ? "was closed" : `exited with code ${outcome.code ?? "unknown"}`} before a line matched /${pattern.source}/${lastLines(outcome.tail)}`);
      process.exit(1);
    case "timeout":
      console.error(`Timed out after ${formatDuration(timeoutMs!)}: ${job} is still running, and no line matched /${pattern.source}/${lastLines(outcome.tail)}`);
      process.exit(124);
  }
}

function definedEnv(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function percent(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value.replace(/%$/, ""));
  if (!Number.isFinite(number) || number < 10 || number > 100) throw new UsageError(`${flag} takes a percentage from 10 to 100`);
  return number;
}

async function listCommand(): Promise<void> {
  const sessions = await listSessions();
  if (sessions.length === 0) {
    console.log("No running sessions. Start one with: komux attach NAME");
    return;
  }
  for (const session of sessions) {
    console.log(`${session.session}  ${session.tabs} tab(s), ${session.panes} pane(s)${session.attached > 0 ? `  (${session.attached} attached)` : ""}`);
  }
}

function requireName(args: string[]): string {
  const [name] = args;
  if (!name) throw new UsageError("missing session name");
  return name;
}

function isReportable(error: unknown): error is Error {
  return [UnknownAskError, HostLaunchError, AlreadyAnsweredError, UnsafeDirectoryError, SessionError, UnknownScriptError, ScriptLaunchError].some((type) => error instanceof type);
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof z.ZodError) console.error(`invalid form spec:\n${z.prettifyError(error)}`);
  else if (error instanceof UsageError) console.error(`${error.message}\n\n${usage}`);
  else if (isReportable(error)) console.error(error.message);
  else throw error;
  process.exit(1);
}

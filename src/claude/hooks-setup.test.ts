import { describe, expect, test } from "bun:test";
import { selfCommand, shellWords } from "../ask/hosts.ts";
import { defaultHookCommand, hasKomuxHooks, installHooks, missingHooks, removeHooks, type Settings } from "./hooks-setup.ts";

const ours = "/home/me/.bun/bin/bun /home/me/.bun/bin/komux hook";
const hook = (timeout: number) => [{ type: "command", command: ours, timeout }];

const current: Settings = {
  model: "opus",
  hooks: {
    UserPromptSubmit: [{ hooks: hook(10) }],
    Stop: [{ hooks: hook(10) }],
    Notification: [{ matcher: "*", hooks: hook(10) }],
    PermissionRequest: [{ matcher: "*", hooks: hook(3600) }],
    PreToolUse: [
      { matcher: "Write", hooks: [{ type: "command", command: "prettier --write" }] },
      { matcher: "AskUserQuestion", hooks: hook(3600) },
    ],
    SessionEnd: [{ hooks: hook(5) }],
  },
};

describe("komux hooks in Claude settings", () => {
  test("every hook is missing from empty settings", () => {
    expect(missingHooks([{}])).toHaveLength(7);
  });

  test("hooks that are missing or too narrow are reported", () => {
    expect(missingHooks([current]).map((hook) => hook.label)).toEqual(["PreToolUse [AskUserQuestion|Bash]: widen matcher", "SessionStart"]);
  });

  test("installing adds what is missing with the command already in use, and keeps everything else", () => {
    const installed = installHooks(current, [], "/elsewhere/komux hook");
    expect(missingHooks([installed])).toEqual([]);
    expect(installed.model).toBe("opus");
    expect(installed.hooks!.PreToolUse).toEqual([
      { matcher: "Write", hooks: [{ type: "command", command: "prettier --write" }] },
      { matcher: "AskUserQuestion|Bash", hooks: hook(3600) },
    ]);
    expect(installed.hooks!.SessionStart).toEqual([{ hooks: hook(5) }]);
    expect(current.hooks!.PreToolUse![1]!.matcher).toBe("AskUserQuestion");
  });

  test("the wake hook komux no longer uses is reported and taken out, leaving the Stop hook", () => {
    const settings: Settings = { hooks: { ...current.hooks, Stop: [{ hooks: hook(10) }, { hooks: [{ type: "command", command: `${ours} --wake`, timeout: 86400, async: true, asyncRewake: true }] }] } };
    expect(missingHooks([settings]).map((hook) => hook.label)).toContain("Stop (wake): remove");
    const installed = installHooks(settings, [], ours);
    expect(installed.hooks!.Stop).toEqual([{ hooks: hook(10) }]);
    expect(missingHooks([installed])).toEqual([]);
  });

  test("komux's hook leaves a shared group instead of widening it for the other hooks there", () => {
    const shared: Settings = { hooks: { PreToolUse: [{ matcher: "AskUserQuestion", hooks: [...hook(3600), { type: "command", command: "./audit.sh" }] }] } };
    expect(installHooks(shared, [], ours).hooks!.PreToolUse).toEqual([
      { matcher: "AskUserQuestion", hooks: [{ type: "command", command: "./audit.sh" }] },
      { matcher: "AskUserQuestion|Bash", hooks: hook(3600) },
    ]);
  });

  test("hooks in settings.local.json count, regex matchers are read as regexes, and short timeouts are raised", () => {
    const local: Settings = { hooks: { SessionStart: [{ hooks: hook(5) }], PreToolUse: [{ matcher: "Ask.*|Bash", hooks: hook(3600) }] } };
    const labels = missingHooks([current, local]).map((problem) => problem.label);
    expect(labels).toEqual([]);
    expect(installHooks(current, [local], ours).hooks!.SessionStart).toBeUndefined();
    const short: Settings = { hooks: { PermissionRequest: [{ matcher: "*", hooks: hook(60) }] } };
    expect(missingHooks([short]).map((problem) => problem.label)).toContain("PermissionRequest: raise timeout to 3600s");
    const startupOnly: Settings = { hooks: { SessionStart: [{ matcher: "startup", hooks: hook(5) }] } };
    expect(missingHooks([startupOnly]).map((problem) => problem.label)).toContain("SessionStart: widen matcher");
  });

  test("a quoted hook command with spaces in its path is still recognised", () => {
    expect(shellWords(`'/my tools/bun' "/my dir/cli.ts" hook --wake`)).toEqual(["/my tools/bun", "/my dir/cli.ts", "hook", "--wake"]);
    const quoted: Settings = installHooks({}, [], `'/my tools/bun' '/my dir/cli.ts' hook`);
    expect(missingHooks([quoted])).toEqual([]);
  });

  test("the hook runs plain komux when that is the komux on PATH", () => {
    const self = selfCommand().at(-1)!;
    expect(defaultHookCommand((name) => (name === "komux" ? self : "/usr/bin/bun"))).toBe("komux hook");
    expect(defaultHookCommand((name) => (name === "komux" ? "/elsewhere/komux" : "/usr/bin/bun"))).toEndWith(" hook");
    expect(defaultHookCommand((name) => (name === "komux" ? "/elsewhere/komux" : "/usr/bin/bun"))).not.toBe("komux hook");
    expect(defaultHookCommand(() => null)).not.toBe("komux hook");
  });
  test("removing takes out only komux's hooks", () => {
    const installed = installHooks(current, [], ours);
    expect(hasKomuxHooks(installed)).toBe(true);
    const removed = removeHooks(installed);
    expect(hasKomuxHooks(removed)).toBe(false);
    expect(removed).toEqual({ model: "opus", hooks: { PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "prettier --write" }] }] } });
    expect(removeHooks({ hooks: { Stop: [{ hooks: hook(10) }] } })).toEqual({});
  });
});

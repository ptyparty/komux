import type { CliRenderer, KeyEvent } from "@opentui/core";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, ftruncateSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDir, runtimeDir } from "../private-dir.ts";
import { writeLog } from "../log.ts";
import type { Config } from "./config.ts";
import type { ControlRequest, ControlResponse } from "./control.ts";
import type { GraphicsRelay } from "./graphics.ts";
import { findProjects } from "./projects.ts";
import { askContext, askKeys, contextSocketPath, noContext, type ContextRequest } from "./context.ts";
import { ConversationTitles } from "./recent.ts";
import { WorkspaceStore } from "./workspace-store.ts";
import { ReplyStore } from "./reply-store.ts";
import { paneIds, type PaneId } from "./layout.ts";
import { selfCommand } from "../ask/hosts.ts";
import { formSpec } from "../form/schema.ts";
import { Pane, type CommandEvent } from "./pane.ts";
import { ReadScheduler } from "./pty.ts";
import { TabDirs } from "./tab-dirs.ts";
import { LineTail } from "./tail.ts";
import { refuseAgentCommand, runsAny } from "./agent-jobs.ts";
import { EventStream, type ToastFacts, type World } from "./events.ts";
import { deliver, draftSocketPath, sendLine } from "../claude/inbox.ts";
import { bracketedPaste, peekSpec, promptRoute } from "./peek.ts";
import { theme } from "./theme.ts";
import { Helpers } from "./helpers.ts";
import { InboxFeed, type InboxItem } from "./inbox.ts";
import { Tray, trayWidgets } from "./tray.ts";
import { MuxView } from "./view.ts";
import { commandPopupKey, draftKey, Workspace, type PaneHost, type PopupSize } from "./workspace.ts";

const readBudgetMs = 6;
const readWindowMs = 16;
const titleRefreshMs = 1000;
const longCommandMs = 1_000;

export type MuxOptions = {
  session: string;
  controlSocket: string;
  eventSocket?: string;
  config: Config;
  configError?: string;
  graphics: GraphicsRelay;
  onDetach: () => void;
  onQuit: () => void;
};

export type Mux = {
  handleControl: (request: ControlRequest) => ControlResponse | Promise<ControlResponse>;
  counts: () => { tabs: number; panes: number };
  setClients: (count: number) => void;
  shutdown: () => void;
};

const restartWaitMs = 10_000;

export function createMux(renderer: CliRenderer, options: MuxOptions): Mux {
  renderer.setBackgroundColor(theme.background);
  const scheduler = new ReadScheduler(readBudgetMs, readWindowMs);
  const panes = new Map<PaneId, Pane>();
  const graphics = options.graphics;
  const paneEnv = { ...options.config.env, KOMUX_SOCKET: options.controlSocket, KOMUX_SESSION: options.session, KOMUX_SERVER_ID: randomBytes(8).toString("hex") };
  const tabDirs = new TabDirs(join(runtimeDir(), "sessions", options.session, "tabs"));
  let view: MuxView | undefined;
  let events: EventStream | undefined;
  let stopped = false;
  let pixelSize = "";

  let popupTimer: Timer | undefined;
  let leaderTimer: Timer | undefined;
  let toastTimer: Timer | undefined;
  let wakeupTimer: Timer | undefined;
  const runningCommands = new Map<PaneId, { started: number; timer: Timer; commandLine: string }>();
  const jobLogs = new Map<PaneId, { fd: number; path: string }>();
  const nativeClaudes = new Map<PaneId, string>();
  const paneSessions = new Map<PaneId, string>();

  const copyToClipboard = (text: string) => {
    workspace.message = renderer.copyToClipboardOSC52(text) ? `Copied ${text.length} characters` : "This terminal does not support copying (OSC 52)";
    refresh();
  };

  const commandEvent = (id: PaneId, event: CommandEvent) => {
    const running = runningCommands.get(id);
    if (running) clearTimeout(running.timer);
    runningCommands.delete(id);
    const job = workspace.jobStatus(id);
    if (job) {
      if (!job.command && event.kind === "finished") {
        workspace.jobFinished(id, event.code);
        refresh();
      }
      return;
    }
    if (event.kind === "started") {
      if (event.program && options.config.untrackedCommands.includes(event.program)) return;
      const timer = setTimeout(() => {
        workspace.setCommandState(id, "running");
        refresh();
      }, longCommandMs);
      runningCommands.set(id, { started: Date.now(), timer, commandLine: event.commandLine || event.program || "command" });
      return;
    }
    if (!running || Date.now() - running.started < longCommandMs) return;
    const succeeded = event.code === 0;
    if (workspace.setCommandState(id, succeeded ? "succeeded" : "failed")) {
      const where = workspace.tabOf(id)?.name ?? "komux";
      renderer.triggerNotification(succeeded ? "A command finished" : `A command failed (exit ${event.code})`, where);
    }
    refresh();
  };
  const refresh = () => {
    if (stopped) return;
    if (workspace.quit) {
      shutdown();
      return options.onQuit();
    }
    if (workspace.detachRequested) {
      workspace.detachRequested = false;
      options.onDetach();
    }
    workspace.showLongWakeups();
    view?.render();
    events?.sync();
    syncPixelSize();
    const wait = workspace.popupWaitMs();
    clearTimeout(popupTimer);
    if (wait !== undefined) popupTimer = setTimeout(refresh, wait + 20);
    const expiry = workspace.nextToastExpiry();
    clearTimeout(toastTimer);
    if (expiry !== undefined) toastTimer = setTimeout(refresh, expiry + 20);
    const leaderWait = workspace.leaderWaitMs();
    clearTimeout(leaderTimer);
    if (leaderWait !== undefined) leaderTimer = setTimeout(refresh, leaderWait + 10);
    const wakeup = workspace.nextWakeupShown();
    clearTimeout(wakeupTimer);
    if (wakeup !== undefined) wakeupTimer = setTimeout(refresh, wakeup + 20);
  };

  const jobTails = new Map<PaneId, LineTail>();
  let dockTimer: Timer | undefined;

  const openJobLog = (id: PaneId, tabId: number) => {
    const path = join(ensurePrivateDir(join(tabDirs.tabDir(tabId), "jobs")), `${id}.log`);
    jobLogs.set(id, { fd: openSync(path, "a", 0o600), path });
    jobTails.set(id, new LineTail());
  };

  const closeJobLog = (id: PaneId) => {
    const log = jobLogs.get(id);
    if (log) closeSync(log.fd);
    jobLogs.delete(id);
    jobTails.delete(id);
  };

  const refreshDock = () => {
    dockTimer ??= setTimeout(() => {
      dockTimer = undefined;
      refresh();
    }, 200);
  };

  const syncPixelSize = () => {
    const size = JSON.stringify([renderer.resolution, renderer.width, renderer.height]);
    if (size === pixelSize) return;
    pixelSize = size;
    for (const pane of panes.values()) pane.syncSize();
  };

  const trackSession = (id: PaneId, sessionId: string, ended: boolean) => {
    if (ended) {
      if (paneSessions.get(id) === sessionId) paneSessions.delete(id);
    } else if (panes.has(id)) {
      paneSessions.set(id, sessionId);
      workspace.sessionStarted(id, sessionId);
    }
  };

  const wakeClaude = (socket: string) => {
    void Bun.connect({
      unix: socket,
      socket: {
        open: (connection) => void connection.end(`${JSON.stringify({ wake: true })}\n`),
        data: () => {},
      },
    }).catch(() => undefined);
  };

  const destroyPane = (id: PaneId) => {
    panes.get(id)?.destroy();
    panes.delete(id);
    closeJobLog(id);
    nativeClaudes.delete(id);
    workspace.dormant.delete(id);
    paneSessions.delete(id);
    workspace.activities.delete(id);
    workspace.modes.delete(id);
    graphics.forgetPane(id);
  };

  const scrollbackBytes = options.config.scrollback * 1_000_000;
  type SpawnOptions = { holdOnExit?: boolean; holdOnFailure?: boolean; frameless?: boolean; job?: boolean; tabId?: number; callerEnv?: Record<string, string> };
  const spawnPane = (id: PaneId, cwd: string | undefined, command: string[] | undefined, onExit: (id: PaneId) => void, options: SpawnOptions = {}) => {
    const { holdOnExit, holdOnFailure, frameless, job, tabId, callerEnv } = options;
    const { KOMUX_PANE_ID: _pane, TERM: _term, COLORTERM: _colors, ...inherited } = callerEnv ?? {};
    const env: Record<string, string> = { ...inherited, ...paneEnv };
    if (renderer.capabilities?.kitty_graphics) env.KOMUX_KITTY_GRAPHICS = "1";
    if (tabId !== undefined) {
      env.KOMUX_TAB_DIR = tabDirs.tabDir(tabId);
      env.KOMUX_TAB_ID = String(tabId);
    }
    if (job) env.KOMUX_JOB = String(id);
    panes.set(id, new Pane(renderer, id, { cwd, command, env, holdOnExit, holdOnFailure, frameless, job, scrollbackBytes }, scheduler, {
      onHeld: () => refresh(),
      onTitle: () => refreshDock(),
      onCommand: frameless || holdOnFailure ? undefined : commandEvent,
      onClipboard: (_, text) => copyToClipboard(text),
      onGraphics: (paneId, command) => graphics.forward(paneId, command),
      onOutput: (paneId, data) => {
        const log = jobLogs.get(paneId);
        if (log) writeSync(log.fd, data);
        const job = jobTails.get(paneId)?.push(data) ? workspace.jobStatus(paneId) : undefined;
        if (job?.dock && job.tabId === workspace.tab.id) refreshDock();
      },
      onFinished: (paneId, code) => workspace.jobFinished(paneId, code),
      onExit: (exited) => {
        destroyPane(exited);
        onExit(exited);
        refresh();
      },
      onClick: (clicked) => {
        workspace.focusPane(clicked);
        refresh();
      },
    }));
  };

  const openPeek = (near: PaneId, over: PaneId, title: string, spec: unknown, key: string, list = false, item?: InboxItem) => {
    const tabId = workspace.tabOf(over)?.id;
    if (tabId === undefined) return;
    const file = join(tabDirs.tabDir(tabId), `peek-${near}.json`);
    void Bun.write(file, JSON.stringify(spec)).then(() => {
      openViewPopup(over, [...selfCommand(), "peek", file, "--pane", String(near), ...(list ? ["--list"] : []), ...(item ? ["--item", item.id] : [])], title, { width: 80, height: 80 }, true, key);
      refresh();
    });
  };

  const composeTarget = (near: PaneId, candidates: PaneId[]): PaneId | undefined => {
    const awake = (id: PaneId) => nativeClaudes.has(id) && !workspace.dormant.has(id);
    return awake(near) ? near : (candidates.find(awake) ?? (nativeClaudes.has(near) ? near : candidates.find((id) => nativeClaudes.has(id))));
  };

  let pendingContext: ContextRequest | undefined;
  const workspaceStore = new WorkspaceStore();
  const replyStore = new ReplyStore();
  let inbox: InboxFeed | undefined;
  const keyless = new Set<string>();

  const host: PaneHost = {
    create: (id, cwd, command, tabId) => spawnPane(id, cwd, command, (exited) => workspace.paneExited(exited), { holdOnExit: true, tabId }),
    createJob: (id, cwd, command, tabId, env) => {
      spawnPane(id, cwd, command, (exited) => workspace.paneExited(exited), { holdOnExit: true, job: true, tabId, callerEnv: env });
      openJobLog(id, tabId);
    },
    trackJob: (id, tabId) => openJobLog(id, tabId),
    untrackJob: (id) => {
      closeJobLog(id);
      panes.get(id)?.settle();
    },
    runningCommand: (id) => runningCommands.get(id)?.commandLine,
    shellCommand: (text) => [process.env.SHELL ?? "/bin/sh", "-c", text],
    peekReply: (near, title, text, key, over, item) => openPeek(near, over, title, peekSpec(title, text, item), key, false, item),
    pickReply: (near, title, choices, key, over) => openPeek(near, over, title, { title, replies: choices }, key, true),
    composeClaude: (near, candidates, context) => {
      const target = composeTarget(near, candidates);
      if (target === undefined) return "No native Claude in this tab";
      if (workspace.dormant.has(target)) {
        if (context) return "Claude hasn't started in this tab; start it with Alt c first";
        wakeClaude(nativeClaudes.get(target)!);
        return undefined;
      }
      const key = draftKey(target);
      const draft = workspace.popups.find((popup) => popup.key === key);
      if (draft && context) {
        workspace.raiseViewPopup(key);
        void sendLine(draftSocketPath(tabDirs.tabDir(draft.tabId), draft.id), { attach: context }).catch(() => {
          workspace.message = "A message box is already open; send or close it, then comment again";
          refresh();
        });
        refresh();
        return undefined;
      }
      if (workspace.raiseViewPopup(key)) {
        refresh();
        return undefined;
      }
      const name = workspace.paneNames.get(target) ?? workspace.jobStatus(target)?.name ?? "Claude";
      const command = [...selfCommand(), "claude", "compose", "--socket", nativeClaudes.get(target)!, "--name", name];
      if (!context) {
        openViewPopup(near, command, `Message ${name}`, { width: 70, height: 30 }, false, key);
        return undefined;
      }
      const tabId = workspace.tabOf(near)?.id;
      if (tabId === undefined) return `pane ${near} is not in a tab`;
      const file = join(tabDirs.tabDir(tabId), `context-${near}-${Date.now()}.json`);
      command.push(`--attachments=${file}`);
      void Bun.write(file, JSON.stringify(context)).then(
        () => {
          openViewPopup(near, command, `Message ${name}`, { width: 70, height: 30 }, false, key);
          refresh();
        },
        (error: Error) => {
          workspace.message = `Couldn't attach the comment: ${error.message}`;
          refresh();
        },
      );
      return undefined;
    },
    contextClaude: (near, candidates) => {
      if (pendingContext) {
        pendingContext.cancel();
        return undefined;
      }
      const target = composeTarget(near, candidates);
      if (target === undefined) return "No native Claude in this tab";
      if (workspace.dormant.has(target)) return "Claude hasn't started in this tab; start it with Alt c first";
      const tabId = workspace.tabOf(near)?.id;
      const path = tabId === undefined ? undefined : contextSocketPath(tabDirs.tabDir(tabId), near);
      if (path === undefined || !existsSync(path)) return host.composeClaude(near, candidates) ?? noContext;
      pendingContext = askContext(path, {
        picking: (hint) => {
          workspace.picking = hint;
          refresh();
        },
        done: (outcome) => {
          pendingContext = undefined;
          workspace.picking = undefined;
          if ("attach" in outcome) workspace.message = host.composeClaude(near, candidates, outcome.attach);
          else if ("none" in outcome) workspace.message = host.composeClaude(near, candidates) ?? outcome.none;
          refresh();
        },
      });
      return undefined;
    },
    tabClosed: (tabId) => tabDirs.remove(tabId),
    isHeld: (id) => panes.get(id)?.exited ?? false,
    rerun: (id) => {
      const log = jobLogs.get(id);
      if (log) ftruncateSync(log.fd, 0);
      if (jobTails.has(id)) jobTails.set(id, new LineTail());
      panes.get(id)?.rerun();
    },
    stop: (id) => panes.get(id)?.stop(),
    replaceWithShell: (id) => panes.get(id)?.replaceWithShell(),
    projects: () => findProjects(options.config.projects.roots),
    destroy: destroyPane,
    closePopup: (id) => panes.get(id)?.kill(),
    cwd: (id) => panes.get(id)?.cwd(),
    screen: () => ({ cols: renderer.width, rows: renderer.height }),
    widgetCount: () => tray.widgets.length,
    openWidget: (index) => openWidget(index),
    askKeys: (id) => {
      const tabId = workspace.tabOf(id)?.id;
      const path = tabId === undefined ? undefined : contextSocketPath(tabDirs.tabDir(tabId), id);
      if (path === undefined || !existsSync(path) || keyless.has(path)) return workspace.setAppKeys(id, undefined);
      void askKeys(path).then((reply) => {
        if (reply && "unsupported" in reply) keyless.add(path);
        workspace.setAppKeys(id, reply && "keys" in reply ? reply.keys : undefined);
        refresh();
      });
    },
    sendKeys: (id, data) => panes.get(id)?.type(data),
    workspaces: () => workspaceStore.list(),
    saveWorkspace: (record) => workspaceStore.save(record),
    deleteWorkspace: (id) => workspaceStore.delete(id),
    savedReplies: (session) => replyStore.replies(session),
    keepReplies: (session, replies) => replyStore.keep(session, replies),
    paneSession: (id) => paneSessions.get(id),
    openBinding: (near, binding, key) => {
      const size = binding.width === undefined && binding.height === undefined ? undefined : { width: binding.width ?? 80, height: binding.height ?? 80 };
      openViewPopup(near, binding.popup!, binding.name ?? binding.popup![0]!, size, false, key);
    },
    redraw: (id) => panes.get(id)?.redraw(),
    inboxVerb: (id, verb, text) => inbox?.handle(id, verb, text),
    openInboxItem: (id) => inbox?.open(id) ?? false,
    answerInboxForm: (near, item) => {
      const parsed = formSpec.safeParse(item.form);
      if (!parsed.success) return "komux can't draw this form";
      const key = `form:${item.id}`;
      if (workspace.raiseViewPopup(key)) return undefined;
      const tabId = workspace.tabOf(near)?.id;
      if (tabId === undefined) return "There's no tab to show the form in";
      const file = join(tabDirs.tabDir(tabId), `form-${item.id.replace(/[^\w-]/g, "_")}.json`);
      void Bun.write(file, JSON.stringify(parsed.data)).then(() => openViewPopup(near, [...selfCommand(), "form", file, "--item", item.id], parsed.data.title, { width: 80, height: 80 }, true, key));
      return undefined;
    },
  };

  const conversations = new ConversationTitles(() => refresh());

  const tray = new Tray(trayWidgets(options.config.tray), () => refresh());

  const workspace = new Workspace(host, process.cwd(), options.config);
  workspace.message = options.configError;
  view = new MuxView(renderer, workspace, panes, tray, {
    onFocusPane: (id) => {
      workspace.focusPane(id);
      refresh();
    },
    onOpenWidget: (index) => {
      openWidget(index);
      refresh();
    },
    onOpenJob: (id) => {
      workspace.openJob(id);
      refresh();
    },
    onOpenQuestions: () => {
      workspace.openQuestions();
      refresh();
    },
    jobLine: (id) => jobTails.get(id)?.line,
    conversationTitle: (dir) => conversations.title(dir),
    onOpenKeys: () => {
      workspace.openLeader();
      refresh();
    },
  });
  view.render();

  const world = (): World => {
    const tabIds = new Map(workspace.tabs.map((tab) => [tab.id, tab]));
    const agentJobs = new Set(workspace.jobs.filter((job) => job.agent).map((job) => job.id));
    const asking = workspace.askingPanes();
    return {
      tabs: workspace.tabs.map((tab, index) => ({
        id: tab.id,
        number: index + 1,
        name: tab.name,
        dir: tab.cwd ?? tab.opened?.project.dir ?? host.cwd(tab.layoutFocus) ?? "",
        ...(tab.labels ? { labels: tab.labels } : {}),
        ...(tab.opened?.project.layout ? { layout: tab.opened.project.layout } : {}),
        ...(tab.opened?.args ? { args: tab.opened.args } : {}),
        workspace: tab.workspaceId,
        ...(tab.described?.title ? { title: tab.described.title } : {}),
      })),
      focus: workspace.tabs.length > 0 ? { tabId: workspace.tab.id, paneId: workspace.focused } : undefined,
      agents: [...new Set([...workspace.agents.keys(), ...paneSessions.keys(), ...nativeClaudes.keys(), ...workspace.background.keys(), ...workspace.turns.keys()])].flatMap((paneId) => {
        const tab = workspace.tabOf(paneId);
        if (!tab) return [];
        const state = workspace.agents.get(paneId) ?? "idle";
        const name = workspace.paneNames.get(paneId) ?? workspace.jobStatus(paneId)?.name;
        const background = workspace.background.get(paneId);
        const turn = workspace.turns.get(paneId);
        return [{ paneId, tabId: tab.id, state, ...(asking.has(paneId) ? { asking: true } : {}), ...(name ? { name } : {}), ...(paneSessions.has(paneId) ? { sessionId: paneSessions.get(paneId) } : {}), ...(background ? { background } : {}), ...(turn?.prompt ? { prompt: turn.prompt } : {}), ...(turn?.end ? { turnEnd: turn.end } : {}) }];
      }),
      jobs: workspace.jobs.filter((job) => tabIds.has(job.tabId)).map((job) => ({ id: job.id, tabId: job.tabId, name: job.name, state: job.state, code: job.code, agent: agentJobs.has(job.id), ...(job.startedBy === undefined ? {} : { startedBy: job.startedBy }) })),
      toasts: workspace.toasts().flatMap((toast): ToastFacts[] => {
        if (toast.kind === "reply" && !toast.brief) return [{ kind: "reply", id: toast.id, tabId: toast.tab.id }];
        if (toast.kind === "job" && toast.job.state === "failed") return [{ kind: "job", id: toast.job.id, tabId: toast.tab.id }];
        return [];
      }),
    };
  };
  events = startEvents(options, paneEnv.KOMUX_SERVER_ID, world);

  const openPopup = (title: string, command: string[], askingPane: PaneId | undefined) => {
    const id = workspace.reservePaneId();
    spawnPane(id, host.cwd(askingPane ?? workspace.focused), command, (exited) => workspace.popupExited(exited), { frameless: true });
    if (workspace.openPopup(id, title, askingPane)) {
      const where = workspace.tabOf(askingPane)?.name ?? "komux";
      renderer.triggerNotification(title, where);
    }
    refresh();
  };

  const openViewPopup = (near: PaneId, command: string[], title: string, size: PopupSize | undefined, frameless = false, key?: string): PaneId | undefined => {
    const tabId = workspace.tabOf(near)?.id;
    if (tabId === undefined) return undefined;
    const id = workspace.reservePaneId();
    spawnPane(id, host.cwd(near), command, (exited) => workspace.popupExited(exited), { holdOnFailure: true, tabId, frameless });
    workspace.openViewPopup(id, title, near, size, key);
    refresh();
    return id;
  };

  function openWidget(index: number): void {
    const widget = tray.widgets[index];
    if (!widget) return;
    if (!widget.open) {
      workspace.message = `The ${widget.name} widget has nothing to open`;
      return;
    }
    const key = commandPopupKey(workspace.tab.id, widget.open);
    if (workspace.raiseViewPopup(key)) refresh();
    else openViewPopup(workspace.focused, widget.open, widget.name, undefined, false, key);
  }

  tray.start();
  const helpers = new Helpers(options.config.run, { ...paneEnv, ...(options.eventSocket ? { KOMUX_EVENTS_SOCKET: options.eventSocket } : {}) });
  helpers.start();
  inbox = options.config.inbox
    ? new InboxFeed(options.config.inbox, paneEnv, () => {
        workspace.setInbox(inbox?.items);
        refresh();
      })
    : undefined;
  inbox?.start();

  renderer.on("focused_renderable", (renderable: unknown) => {
    const pane = [...panes.values()].find((candidate) => candidate.owns(renderable));
    if (!pane || pane.id === workspace.focused || workspace.popup) return;
    if (!paneIds(workspace.tab.root).includes(pane.id) && workspace.tab.drawer?.id !== pane.id) return;
    workspace.focusPane(pane.id);
    refresh();
  });

  renderer.on("selection", (selection: { getSelectedText(): string }) => {
    const text = selection.getSelectedText();
    if (text.trim() === "") return;
    copyToClipboard(text);
  });

  const onKey = (key: KeyEvent) => {
    if (!workspace.handleKey(key)) return;
    key.preventDefault();
    refresh();
  };
  renderer.keyInput.on("keypress", onKey);
  const titles = setInterval(() => {
    workspace.snapshot();
    refresh();
  }, titleRefreshMs);

  function shutdown(): void {
    if (stopped) return;
    stopped = true;
    clearInterval(titles);
    tray.stop();
    helpers.stop();
    inbox?.stop();
    events?.stop();
    workspace.snapshot();
    workspaceStore.flush();
    replyStore.close();
    clearTimeout(popupTimer);
    clearTimeout(leaderTimer);
    clearTimeout(toastTimer);
    clearTimeout(wakeupTimer);
    clearTimeout(dockTimer);
    for (const running of runningCommands.values()) clearTimeout(running.timer);
    renderer.keyInput.off("keypress", onKey);
    for (const id of [...panes.keys()]) destroyPane(id);
  }

  return {
    handleControl: (request) => {
      switch (request.method) {
        case "popup.open":
          openPopup(request.params.title, request.params.command, request.params.paneId);
          return { ok: true };
        case "session.info":
          return { ok: true, result: { session: options.session, tabs: workspace.tabs.length, panes: panes.size } };
        case "agent.session":
          trackSession(request.params.paneId, request.params.sessionId, false);
          return { ok: true };
        case "agent.command": {
          const { paneId, command, background } = request.params;
          const tab = workspace.tabOf(paneId);
          const running = tab ? workspace.tabJobs(tab).filter((job) => job.state === "running") : [];
          const jobs = options.config.agentJobs;
          const refusal = refuseAgentCommand(jobs.map((job) => job.command), command, background, running);
          const longLived = runsAny(jobs.filter((job) => job.longLived).map((job) => job.command), command);
          return { ok: true, result: { refusal, longLived } };
        }
        case "agent.mode": {
          const { paneId, mode } = request.params;
          if (!panes.has(paneId)) return { ok: false, error: `no pane ${paneId}` };
          workspace.modes.set(paneId, mode);
          const job = workspace.jobStatus(paneId);
          if (job?.dock && job.tabId === workspace.tab.id) refreshDock();
          return { ok: true };
        }
        case "agent.background": {
          const { paneId, agents, tasks } = request.params;
          if (workspace.setBackground(paneId, { agents, tasks })) refresh();
          return { ok: true };
        }
        case "agent.activity": {
          const { paneId, text } = request.params;
          if (text) workspace.activities.set(paneId, text);
          else workspace.activities.delete(paneId);
          const job = workspace.jobStatus(paneId);
          if (job?.dock && job.tabId === workspace.tab.id) refreshDock();
          return { ok: true };
        }
        case "claude.sessions":
          return {
            ok: true,
            result: [...paneSessions].flatMap(([paneId, sessionId]) => {
              const tab = workspace.tabOf(paneId);
              return tab ? [{ paneId, sessionId, tab: tab.name }] : [];
            }),
          };
        case "pane.focus": {
          const { paneId, closing, onlyJob } = request.params;
          if (!workspace.tabOf(paneId)) return { ok: false, error: `no pane ${paneId}` };
          if (workspace.jobStatus(paneId)) workspace.openJob(paneId);
          else if (!onlyJob) workspace.focusPane(paneId);
          if (closing !== undefined && closing !== paneId)
            setTimeout(() => {
              destroyPane(closing);
              workspace.paneExited(closing);
              refresh();
            }, 0);
          const tabId = workspace.tabOf(paneId)!.id;
          refresh();
          return { ok: true, result: { tabId, tabDir: tabDirs.tabDir(tabId) } };
        }
        case "claude.new": {
          const { target, prompt, labels, name, focus } = request.params;
          const before = workspace.tab.id;
          const error = workspace.newClaudeWorkspace(target, prompt, { ...(labels ? { labels } : {}), ...(name ? { name } : {}) });
          const opened = workspace.tab;
          if (!error && !focus) workspace.focusTab(before);
          refresh();
          return error ? { ok: false, error } : { ok: true, result: { tabId: opened.id, tabDir: tabDirs.tabDir(opened.id), workspace: opened.workspaceId } };
        }
        case "workspace.list":
          return {
            ok: true,
            result: host.workspaces().map((record) => {
              const tab = workspace.tabs.find((candidate) => candidate.workspaceId === record.id);
              return {
                id: record.id,
                title: record.title,
                dir: record.project.dir,
                usedAt: record.usedAt,
                ...(record.saved?.labels ? { labels: record.saved.labels } : {}),
                ...(record.described ? { described: record.described } : {}),
                ...(tab ? { tabId: tab.id } : {}),
              };
            }),
          };
        case "workspace.open": {
          const record = host.workspaces().find((candidate) => candidate.id === request.params.id);
          if (!record) return { ok: false, error: `no workspace ${request.params.id}` };
          const error = workspace.reopen(record);
          refresh();
          return error ? { ok: false, error } : { ok: true, result: { tabId: workspace.tab.id, tabDir: tabDirs.tabDir(workspace.tab.id), workspace: record.id } };
        }
        case "workspace.describe": {
          const { id, title, detail } = request.params;
          if (!workspace.describeWorkspace(id, { title, detail })) return { ok: false, error: `no workspace ${id}` };
          refresh();
          return { ok: true };
        }
        case "tab.focus": {
          if (!workspace.focusTab(request.params.tabId)) return { ok: false, error: `no tab ${request.params.tabId}` };
          refresh();
          return { ok: true, result: { tabId: request.params.tabId, tabDir: tabDirs.tabDir(request.params.tabId) } };
        }
        case "pane.zoom": {
          const { paneId, zoomed } = request.params;
          const was = workspace.zoomPane(paneId, zoomed);
          if (was === undefined) return { ok: false, error: `pane ${paneId} isn't the focused pane` };
          refresh();
          return { ok: true, result: { wasZoomed: was } };
        }
        case "agent.state": {
          const { paneId, state, detail, sessionId, reply, toast, answerNeeded, prompt, wakeup, turn, background } = request.params;
          if (sessionId) trackSession(paneId, sessionId, state === "clear");
          if (turn) workspace.markTurn(paneId, turn, wakeup ?? false, { reply, toast, prompt, answerNeeded });
          if (background && state !== "clear") workspace.setBackground(paneId, background);
          const notify = workspace.setAgentState(paneId, state === "clear" ? undefined : state, reply, toast, wakeup);
          if (notify) {
            const where = workspace.tabOf(paneId)?.name ?? "komux";
            renderer.triggerNotification(detail ?? (state === "waiting" ? "An agent needs you" : "An agent finished"), where);
          }
          refresh();
          return { ok: true };
        }
        case "project.open": {
          const { layout, args, focus } = request.params;
          const target = "target" in request.params ? request.params.target : { repo: request.params.repo };
          const before = workspace.tab.id;
          const error = workspace.openProject(target, true, { layout, args });
          const opened = workspace.tab;
          if (!error && !focus) workspace.focusTab(before);
          refresh();
          return error ? { ok: false, error } : { ok: true, result: { tabId: opened.id, tabDir: tabDirs.tabDir(opened.id), workspace: opened.workspaceId } };
        }
        case "claude.start": {
          const { target, resume, prompt, layout, args } = request.params;
          const error = workspace.openProject(target, true, { ...(layout ? { layout } : {}), ...(args ? { args } : {}) });
          refresh();
          if (error) return { ok: false, error };
          const tab = workspace.tab;
          return (async (): Promise<ControlResponse> => {
            for (let tries = 0; tries < 50; tries++) {
              const claudes = workspace.tabPanes(tab).filter((id) => nativeClaudes.has(id));
              const already = resume ? claudes.find((id) => paneSessions.get(id) === resume) : undefined;
              if (already !== undefined) {
                if (workspace.jobStatus(already)) workspace.openJob(already);
                else workspace.focusPane(already);
                refresh();
                return { ok: true, result: { paneId: already } };
              }
              const waiting = claudes.find((id) => workspace.dormant.has(id));
              if (waiting !== undefined) {
                if (prompt) workspace.expectSentPrompt(waiting);
                await sendLine(nativeClaudes.get(waiting)!, { start: { ...(resume ? { resume } : {}), ...(prompt ? { prompt } : {}) } });
                return { ok: true, result: { paneId: waiting } };
              }
              if (claudes.length > 0) return { ok: false, error: "busy: Claude is already running in that tab" };
              await Bun.sleep(100);
            }
            return { ok: false, error: "none: no Claude waiting in that tab" };
          })();
        }
        case "pane.open": {
          const { placement, command, name, focus, width, height, cwd } = request.params;
          const near = request.params.near ?? workspace.focused;
          const paneId =
            placement === "popup"
              ? openViewPopup(near, command, name ?? command.join(" "), width === undefined && height === undefined ? undefined : { width: width ?? 80, height: height ?? 80 })
              : workspace.openPaneNear(near, placement, command, { name, focus, cwd });
          refresh();
          return paneId === undefined ? { ok: false, error: `no pane ${near}` } : { ok: true, result: { paneId } };
        }
        case "job.run": {
          const { near, command, name, cwd, env, awaited } = request.params;
          const jobId = workspace.runJob(near, command, name, { cwd, env, startedBy: awaited ? near : undefined });
          refresh();
          if (jobId === undefined) return { ok: false, error: `no pane ${near}` };
          return { ok: true, result: { jobId, log: jobLogs.get(jobId)?.path } };
        }
        case "job.find": {
          const { near, name } = request.params;
          const job = workspace.findJob(near, name);
          const log = job && jobLogs.get(job.id)?.path;
          if (!job) {
            if (/^#\d+$/.test(name)) return { ok: false, error: `no job ${name}` };
            const names = [...new Set(workspace.tabJobs(workspace.tabOf(near) ?? workspace.tab).map((candidate) => candidate.name))];
            const known = names.length > 0 ? `; this tab's jobs are ${names.map((known) => `"${known}"`).join(", ")}` : "";
            return { ok: false, error: `no job named "${name}" in this tab${known}. Other tabs' jobs are only found by id, as #ID` };
          }
          const size = log ? fstatSync(jobLogs.get(job.id)!.fd).size : undefined;
          return { ok: true, result: { jobId: job.id, name: job.name, state: job.state, code: job.code ?? null, ...(log ? { log, size } : {}) } };
        }
        case "job.status": {
          const job = workspace.jobStatus(request.params.jobId);
          const promoted = job ? undefined : panes.get(request.params.jobId);
          if (promoted) {
            const code = promoted.code;
            const state = code === undefined || code === null ? "running" : code === 0 ? "succeeded" : "failed";
            return { ok: true, result: { state, code: code ?? null } };
          }
          if (!job) return { ok: false, error: `job ${request.params.jobId} was closed` };
          return { ok: true, result: { state: job.state, code: job.code ?? null, started: job.started } };
        }
        case "job.restart": {
          const { jobId } = request.params;
          const before = workspace.jobStatus(jobId)?.started;
          const error = workspace.restartJob(jobId);
          refresh();
          if (error) return { ok: false, error };
          if (workspace.jobStatus(jobId)?.started !== before) return { ok: true };
          return (async (): Promise<ControlResponse> => {
            let timer: Timer | undefined;
            const timedOut = new Promise<undefined>((resolve) => (timer = setTimeout(resolve, restartWaitMs)));
            const ran = await Promise.race([workspace.whenRerun(jobId), timedOut]);
            clearTimeout(timer);
            const job = workspace.jobStatus(jobId);
            if (!job) return { ok: false, error: `job ${jobId} was closed while restarting` };
            return ran ? { ok: true } : { ok: false, error: `"${job.name}" hasn't stopped yet; it runs again once it does` };
          })();
        }
        case "job.stop":
          if (!workspace.jobStatus(request.params.jobId)) return { ok: false, error: `job ${request.params.jobId} was closed` };
          workspace.closeJob(request.params.jobId);
          refresh();
          return { ok: true };
        case "claude.register": {
          const { paneId, socket, dormant } = request.params;
          if (!panes.has(paneId)) return { ok: false, error: `no pane ${paneId}` };
          if (socket === null) {
            nativeClaudes.delete(paneId);
            workspace.markAgent(paneId, false);
            workspace.modes.delete(paneId);
            workspace.background.delete(paneId);
          } else {
            nativeClaudes.set(paneId, socket);
            workspace.markAgent(paneId);
          }
          if (socket !== null && dormant) workspace.dormant.add(paneId);
          else workspace.dormant.delete(paneId);
          refresh();
          return { ok: true };
        }
        case "claude.compose": {
          const { paneId, context } = request.params;
          const tab = context ? workspace.ownerTab(paneId) : undefined;
          if (context && !tab) return { ok: false, error: `pane ${paneId} is not in a tab` };
          const candidates = tab ? workspace.tabPanes(tab) : [paneId];
          const near = tab && !candidates.includes(paneId) ? tab.layoutFocus : paneId;
          const message = host.composeClaude(near, candidates, context && [context]);
          return message ? { ok: false, error: message } : { ok: true };
        }
        case "agent.prompt": {
          const { paneId, text, inbox: answering } = request.params;
          const pane = panes.get(paneId);
          if (!pane) return { ok: false, error: `no pane ${paneId}` };
          const socket = nativeClaudes.get(paneId);
          const route = promptRoute(socket !== undefined, workspace.wakeups.has(paneId) ? "working" : workspace.agents.get(paneId));
          if (route === "busy") {
            workspace.message = `${workspace.paneNames.get(paneId) ?? workspace.jobStatus(paneId)?.name ?? "Claude"} is busy · open it to answer`;
            refresh();
            return { ok: false, error: "busy" };
          }
          const answered = () => {
            if (!answering) return;
            workspace.answeredInbox(answering, text);
            refresh();
          };
          if (route === "socket") void deliver(socket!, text).then(answered, () => undefined);
          else {
            pane.type(bracketedPaste(text));
            setTimeout(() => pane.type("\r"), 100);
            answered();
          }
          return { ok: true };
        }
        case "inbox.open": {
          if (!inbox) return { ok: false, error: "komux has no inbox from a plugin" };
          const problem = workspace.openInboxById(request.params.id);
          refresh();
          return problem ? { ok: false, error: problem } : { ok: true };
        }
        case "inbox.handle":
          if (!inbox) return { ok: false, error: "komux has no inbox from a plugin" };
          workspace.inboxVerbById(request.params.id, request.params.verb, request.params.text);
          refresh();
          return { ok: true };
        case "popup.hide":
          if (!workspace.hidePopup(request.params.paneId)) return { ok: false, error: `no popup ${request.params.paneId}` };
          refresh();
          return { ok: true };
        case "job.hide":
          workspace.popupExited(request.params.jobId);
          refresh();
          return { ok: true };
        case "job.dock":
          if (!workspace.setJobDock(request.params.jobId, request.params.text)) return { ok: false, error: `job ${request.params.jobId} was closed` };
          refresh();
          return { ok: true };
        case "script.tray":
          if (!panes.has(request.params.paneId)) return { ok: false, error: `no pane ${request.params.paneId}` };
          workspace.setTrayText(request.params.paneId, request.params.text);
          refresh();
          return { ok: true };
        case "script.toast":
          if (!panes.has(request.params.paneId)) return { ok: false, error: `no pane ${request.params.paneId}` };
          workspace.addNote(request.params.paneId, request.params.text);
          refresh();
          return { ok: true };
        case "tab.badge": {
          const { tabId, owner, text, color } = request.params;
          if (!workspace.setBadge(tabId, owner, text === null ? null : { text, color })) return { ok: false, error: `no tab ${tabId}` };
          refresh();
          return { ok: true };
        }
        case "script.state": {
          const state = workspace.scriptState(request.params.paneId);
          return state ? { ok: true, result: state } : { ok: false, error: `no pane ${request.params.paneId}` };
        }
        case "session.quit":
          workspace.quit = true;
          refresh();
          return { ok: true };
      }
    },
    counts: () => ({ tabs: workspace.tabs.length, panes: panes.size }),
    setClients: (count) => {
      workspace.clients = count;
      refresh();
    },
    shutdown,
  };
}

function startEvents(options: MuxOptions, server: string, world: () => World): EventStream | undefined {
  if (!options.eventSocket) return undefined;
  try {
    return new EventStream(options.eventSocket, options.session, server, world);
  } catch (error) {
    writeLog(error);
    return undefined;
  }
}

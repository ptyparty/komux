import { basename } from "node:path";
import { addToFirstTabs, inPaneTabs, selectPaneTab, leaf, neighbor, paneIds, paneRects, paneTabSibling, removePane, splitPane, swapPanes, addPaneTab, type Axis, type Direction, type LayoutNode, type PaneId } from "./layout.ts";
import { hasBackground, sameBackground, type Background } from "./background.ts";
import { defaultConfig, namedTabs, planLayout, projectTab, type Config, type DrawerSpec, type JobSpec, type KeyBinding, type KeyMode, type LayoutEntry, type LayoutSpec, type PaneSpec } from "./config.ts";
import { newWorkspaceId, type Description, type SavedTab, type WorkspaceRecord } from "./workspace-store.ts";
import { keyName, leaderKey, lookup, showKey, toastNumbers, type Binding, type Command, type Key, type Mode } from "./keymap.ts";
import type { AppKeys } from "./context.ts";
import { fuzzyScore, paletteEntries, rankEntries, type Palette, type PaletteEntry } from "./palette.ts";
import type { QuietToast, TurnMark } from "./control.ts";
import { agentBadges, agentColors, badgeColor, commandBadges, commandColors, type Badge } from "./badges.ts";
import { replyChoices, type ReplyChoice } from "./peek.ts";
import { expandHome, findRepo, looksLikePath, resolveTarget, type Project } from "./projects.ts";
import type { SavedReply } from "./reply-store.ts";
import { afterVerb, type InboxItem, type InboxVerb } from "./inbox.ts";

export type Drawer = { id: PaneId; height: number; open: boolean; zoomed: boolean };
export type Opened = { project: Project; args?: Record<string, string> };
export type Tab = {
  id: number;
  name: string;
  root: LayoutNode;
  layoutFocus: PaneId;
  zoomed: boolean;
  layout: LayoutSpec;
  layoutJobs: JobSpec[];
  layoutRuns: Map<number, PaneId>;
  cwd?: string;
  drawerSpec?: DrawerSpec;
  drawer?: Drawer;
  opened?: Opened;
  labels?: Record<string, string>;
  focusedAt: number;
  workspaceId: string;
  createdAt: number;
  described?: Description;
  initialJobs?: number[];
};
export type SwitchEntry = { kind: "tab" | "closed" | "project"; name: string; dir: string; tabId?: number; at?: number; opened?: Opened; workspaceId?: string; described?: Description; question?: Question; job?: number; jobs?: "initial" | "all"; current?: boolean };

export type PopupSize = { width: number; height: number };
export type Popup = { id: PaneId; title: string; tabId: number; kind: "ask" | "view" | "job"; askingPane?: PaneId; size?: PopupSize; hidden?: boolean; key?: string; openedAt?: number };
export type Question = { title: string; tabId?: number; at: number; popup?: PaneId; pane?: PaneId; reply?: PaneId; inbox?: InboxItem };

export type JobState = "running" | "succeeded" | "failed";
export type Job = { id: PaneId; tabId: number; name: string; command?: string[]; state: JobState; code?: number | null; started: number; finished?: number; seen: boolean; agent?: boolean; dock: boolean; layout?: boolean; startedBy?: PaneId };
export type Reply = { text: string; at: number; unread: boolean; dismissed?: boolean; toastUntil?: number; session?: string };
export type Note = { id: PaneId; text: string; until: number };
export type Toast = { kind: "job"; job: Job; tab: Tab } | { kind: "reply"; id: PaneId; reply: Reply; tab: Tab; brief: boolean } | { kind: "note"; id: PaneId; note: Note; tab: Tab };
export type ScriptState = {
  shown: boolean;
  tabs: { name: string; current: boolean; attention?: AgentState }[];
  panes: { name?: string; agent?: AgentState }[];
  jobs: { name: string; state: JobState; agent?: AgentState }[];
};

export const agentStates = ["working", "waiting", "done", "failed"] as const;
export type AgentState = (typeof agentStates)[number];
export type PromptSource = "you" | "task" | "sent";
export type TurnToast = "full" | "brief" | "none";
export type AgentTurn = { prompt?: { n: number; by: PromptSource; at: number; text?: string }; end?: { n: number; toast: TurnToast; at: number; reply?: string; answerNeeded?: boolean } };
export type TurnText = { reply?: string; toast?: QuietToast; prompt?: string; answerNeeded?: boolean };

export type CommandState = "running" | "succeeded" | "failed";

const urgency: Record<AgentState, number> = { waiting: 4, failed: 3, done: 2, working: 1 };
const commandUrgency: Record<CommandState, number> = { failed: 3, succeeded: 2, running: 1 };
const popupDelayMs = 1500;
const toastMs = 5000;
const wakeupGraceMs = 1000;
const keptFinishedJobs = 5;
const keptReplies = 10;
const drawerHeights = { initial: 40, step: 10, min: 20, max: 80 };
const leaderDelayMs = 300;

export type Prompt = {
  kind: "rename-tab" | "rename-pane" | "close-tab" | "restart-tab" | "switch" | "run-job" | "rename-workspace" | "delete-workspace" | "questions" | "start-jobs";
  title: string;
  detail?: string;
  text: string;
  candidates?: SwitchEntry[];
  matches?: SwitchEntry[];
  marked?: SwitchEntry[];
  selected: number;
  target?: string;
  fromPicker?: boolean;
  inbox?: boolean;
};

export type PanePlacement = "right" | "below" | "tab";
export type ComposeContext = { text: string; label: string };

export interface PaneHost {
  create(id: PaneId, cwd: string | undefined, command: string[] | undefined, tabId: number): void;
  createJob(id: PaneId, cwd: string | undefined, command: string[], tabId: number, env?: Record<string, string>): void;
  trackJob(id: PaneId, tabId: number): void;
  untrackJob(id: PaneId): void;
  runningCommand(id: PaneId): string | undefined;
  shellCommand(text: string): string[];
  composeClaude(near: PaneId, candidates: PaneId[], context?: ComposeContext[]): string | undefined;
  contextClaude(near: PaneId, candidates: PaneId[]): string | undefined;
  peekReply(near: PaneId, title: string, text: string, key: string, over: PaneId, item?: InboxItem): void;
  pickReply(near: PaneId, title: string, choices: ReplyChoice[], key: string, over: PaneId): void;
  tabClosed(tabId: number): void;
  projects(): Project[];
  destroy(id: PaneId): void;
  closePopup(id: PaneId): void;
  isHeld(id: PaneId): boolean;
  rerun(id: PaneId): void;
  stop(id: PaneId): void;
  replaceWithShell(id: PaneId): void;
  cwd(id: PaneId): string | undefined;
  screen(): { cols: number; rows: number };
  widgetCount(): number;
  openWidget(index: number): void;
  askKeys(id: PaneId): void;
  sendKeys(id: PaneId, data: string): void;
  workspaces(): WorkspaceRecord[];
  saveWorkspace(record: WorkspaceRecord): void;
  deleteWorkspace(id: string): void;
  paneSession(id: PaneId): string | undefined;
  savedReplies(session: string): SavedReply[];
  keepReplies(session: string, replies: SavedReply[]): void;
  openBinding(near: PaneId, binding: KeyBinding, key: string): void;
  redraw(id: PaneId): void;
  inboxVerb(id: string, verb: InboxVerb, text?: string): void;
  openInboxItem(id: string): boolean;
  answerInboxForm(near: PaneId, item: InboxItem): string | undefined;
}

export type InputKey = Key & { sequence: string };

function lasts(toast: Toast): boolean {
  return toast.kind === "job" ? toast.job.state === "failed" : toast.kind === "reply" && !toast.brief;
}

function toastAt(toast: Toast): number {
  return toast.kind === "job" ? (toast.job.finished ?? toast.job.started) : toast.kind === "reply" ? toast.reply.at : toast.note.until;
}

const inboxDone: Record<InboxVerb, string> = {
  read: "Marked it read",
  unread: "Marked it unread",
  done: "Marked it read and handled",
  declined: "Left it unanswered",
  progress: "Marked it in progress",
  archive: "Archived it",
  unarchive: "Put it back in the inbox",
};

const popupPassthrough = new Set([leaderKey, "alt+x", "alt+a", "alt+g", "alt+r", "alt+l", "alt+shift+u", "alt+shift+U", "alt+shift+a", "alt+shift+A", "alt+c", "alt+j", "alt+u", "alt+q", ...toastNumbers.map((number) => `alt+${number}`)]);

export class Workspace {
  tabs: Tab[] = [];
  active = 0;
  mode: Mode = "normal";
  prompt: Prompt | undefined;
  palette: Palette | undefined;
  appKeys: { pane: PaneId; keys: AppKeys } | undefined;
  message: string | undefined;
  picking: string | undefined;
  quit = false;
  detachRequested = false;
  clients = 1;
  selectedWidget = 0;
  readonly paneNames = new Map<PaneId, string>();
  private readonly paneCommands = new Map<PaneId, string[] | undefined>();
  private readonly lastSaved = new Map<string, string>();
  private fresh: string | undefined;
  readonly popups: Popup[] = [];
  readonly agents = new Map<PaneId, AgentState>();
  private readonly waitingSince = new Map<PaneId, number>();
  readonly replies = new Map<PaneId, Reply[]>();
  inbox: InboxItem[] | undefined;
  private readonly replySessions = new Map<PaneId, string>();
  private readonly beforeTurn = new Map<PaneId, AgentState | undefined>();
  private readonly quieted = new Set<PaneId>();
  readonly wakeups = new Map<PaneId, number>();
  readonly turns = new Map<PaneId, AgentTurn>();
  private readonly sentPrompts = new Set<PaneId>();
  private turnCount = 0;
  readonly activities = new Map<PaneId, string>();
  readonly background = new Map<PaneId, Background>();
  private readonly restarting = new Set<PaneId>();
  private readonly rerunWaiters = new Map<PaneId, ((ran: boolean) => void)[]>();
  readonly modes = new Map<PaneId, string>();
  readonly dormant = new Set<PaneId>();
  readonly jobTexts = new Map<PaneId, string>();
  readonly trayTexts = new Map<PaneId, string>();
  private readonly badges = new Map<number, Map<string, Badge>>();
  private notes: Note[] = [];
  private readonly hideOnReply = new Set<PaneId>();
  private readonly lastJobs = new Map<number, PaneId>();
  private peeking = false;
  readonly commands = new Map<PaneId, CommandState>();
  readonly jobs: Job[] = [];
  selectedJob = 0;
  private nextPaneId = 1;
  private nextTabNumber = 1;
  private lastKeyAt = Number.NEGATIVE_INFINITY;
  private readonly shownPopups = new Set<PaneId>();
  private currentTabId: number | undefined;
  private previousTabId: number | undefined;
  private leaderAt = Number.NEGATIVE_INFINITY;
  private leaderForced = false;
  lockLeader = false;
  keyMode: KeyMode | undefined;

  constructor(
    private readonly host: PaneHost,
    initialCwd?: string,
    private readonly config: Config = defaultConfig,
    private readonly now: () => number = Date.now,
  ) {
    const startup = namedTabs(config).filter((tab) => config.startup.includes(tab.name));
    startup.sort((a, b) => config.startup.indexOf(a.name) - config.startup.indexOf(b.name));
    if (startup.length === 0) this.openTab(initialCwd);
    for (const tab of startup) this.showProject(tab, true, {}, true);
    this.active = 0;
    this.selectFocusedTabs();
    if (startup.length === 0 && this.host.workspaces().some((record) => !this.isOpen(record.id))) {
      this.fresh = this.tab.workspaceId;
      this.openSwitcher();
      this.prompt!.title = "Pick up a workspace";
      this.prompt!.detail = "Esc starts a fresh one";
    }
  }

  get tab(): Tab {
    return this.tabs[this.active]!;
  }

  get focused(): PaneId {
    return focusedPane(this.tab);
  }

  drawerOf(tab: Tab = this.tab): Drawer | undefined {
    return tab.drawer?.open ? tab.drawer : undefined;
  }

  get popup(): Popup | undefined {
    const view = this.popups.find((candidate) => candidate.tabId === this.tab.id && candidate.kind !== "ask" && !candidate.hidden);
    if (view) return view;
    const popup = this.popups.find((candidate) => candidate.tabId === this.tab.id && !candidate.hidden);
    if (!popup) return undefined;
    if (!this.shownPopups.has(popup.id) && this.popupDelayLeft(popup) > 0) return undefined;
    this.shownPopups.add(popup.id);
    return popup;
  }

  hiddenAsks(tab: Tab = this.tab): Popup[] {
    return this.popups.filter((popup) => popup.tabId === tab.id && popup.kind === "ask" && popup.hidden);
  }

  popupWaitMs(): number | undefined {
    const popup = this.popups.find((candidate) => candidate.tabId === this.tab.id && !candidate.hidden);
    if (!popup || popup.kind !== "ask" || this.shownPopups.has(popup.id)) return undefined;
    return Math.max(this.popupDelayLeft(popup), 0);
  }

  private popupDelayLeft(_popup: Popup): number {
    return this.lastKeyAt + popupDelayMs - this.now();
  }

  popupsWaiting(tab: Tab): number {
    return this.popups.filter((popup) => popup.tabId === tab.id && popup.kind === "ask").length;
  }

  reservePaneId(): PaneId {
    return this.nextPaneId++;
  }

  tabPanes(tab: Tab): PaneId[] {
    return [...paneIds(tab.root), ...(tab.drawer ? [tab.drawer.id] : []), ...this.tabJobs(tab).map((job) => job.id)];
  }

  tabOf(id: PaneId | undefined): Tab | undefined {
    if (id === undefined) return undefined;
    return this.tabs.find((tab) => this.tabPanes(tab).includes(id));
  }

  ownerTab(id: PaneId): Tab | undefined {
    const popupTab = this.popups.find((popup) => popup.id === id)?.tabId;
    return this.tabOf(id) ?? this.tabs.find((tab) => tab.id === popupTab);
  }

  openPopup(id: PaneId, title: string, askingPane?: PaneId): boolean {
    const owner = this.tabOf(askingPane) ?? this.tab;
    this.popups.push({ id, title, tabId: owner.id, kind: "ask", askingPane, openedAt: this.now() });
    return owner !== this.tab || (askingPane !== undefined && askingPane !== this.focused);
  }

  openViewPopup(id: PaneId, title: string, near: PaneId, size?: PopupSize, key?: string): number | undefined {
    const owner = this.tabOf(near);
    if (!owner) return undefined;
    this.popups.push({ id, title, tabId: owner.id, kind: "view", size, key });
    return owner.id;
  }

  raiseViewPopup(key: string): boolean {
    const index = this.popups.findIndex((popup) => popup.kind === "view" && popup.key === key);
    if (index < 0) return false;
    const [popup] = this.popups.splice(index, 1);
    popup!.hidden = false;
    this.popups.unshift(popup!);
    const tab = this.tabs.findIndex((candidate) => candidate.id === popup!.tabId);
    if (tab >= 0) this.active = tab;
    this.host.redraw(popup!.id);
    return true;
  }

  hidePopup(id: PaneId): boolean {
    const popup = this.popups.find((candidate) => candidate.id === id && candidate.kind !== "job");
    if (!popup) return false;
    popup.hidden = true;
    return true;
  }

  hasDraft(target: PaneId): boolean {
    return this.popups.some((popup) => popup.key === draftKey(target) && popup.hidden);
  }

  popupExited(id: PaneId): void {
    const index = this.popups.findIndex((popup) => popup.id === id);
    if (index >= 0) this.popups.splice(index, 1);
    this.shownPopups.delete(id);
    this.hideOnReply.delete(id);
  }

  handleKey(key: InputKey): boolean {
    if (!this.popup) this.lastKeyAt = this.now();
    try {
      return this.dispatchKey(key);
    } finally {
      this.selectFocusedTabs();
      this.settleFresh();
    }
  }

  private settleFresh(): void {
    if (this.fresh === undefined || this.prompt !== undefined) return;
    const fresh = this.fresh;
    this.fresh = undefined;
    if (this.tab.workspaceId !== fresh && this.isOpen(fresh)) this.deleteWorkspace(fresh);
  }

  private selectFocusedTabs(): void {
    for (const tab of this.tabs) tab.root = selectPaneTab(tab.root, tab.layoutFocus);
    const tab = this.tabs[this.active];
    if (tab && tab.id !== this.currentTabId) {
      this.previousTabId = this.currentTabId;
      this.currentTabId = tab.id;
      tab.focusedAt = this.now();
      this.remember(tab);
    }
  }

  private remember(tab: Tab): void {
    const project = tab.opened?.project ?? { name: tab.name, dir: tab.cwd ?? this.host.cwd(tab.layoutFocus) ?? "" };
    const record: WorkspaceRecord = {
      id: tab.workspaceId,
      title: tab.name,
      project,
      ...(tab.opened?.args ? { args: tab.opened.args } : {}),
      saved: this.saveTab(tab),
      ...(tab.described ? { described: tab.described } : {}),
      createdAt: tab.createdAt,
      usedAt: tab.focusedAt,
    };
    const text = JSON.stringify(record);
    if (this.lastSaved.get(record.id) === text) return;
    this.lastSaved.set(record.id, text);
    this.host.saveWorkspace(record);
  }

  snapshot(): void {
    for (const tab of this.tabs) this.remember(tab);
  }

  private saveTab(tab: Tab): SavedTab {
    const pane = (id: PaneId): PaneSpec => {
      const session = this.host.paneSession(id);
      const command = this.paneCommands.get(id);
      const saved = command && session && runsClaude(command) ? resumeClaude(command, session) : command;
      const name = this.paneNames.get(id);
      const cwd = this.host.cwd(id) ?? tab.cwd;
      return { ...(saved ? { command: saved } : {}), ...(name ? { name } : {}), ...(id === tab.layoutFocus ? { focus: true } : {}), ...(cwd ? { cwd } : {}) };
    };
    const spec = (node: LayoutNode): LayoutSpec => {
      if (node.kind === "pane") return pane(node.id);
      if (node.kind === "tabs") return { tabs: node.panes.map(pane) };
      const children = node.children.map(spec);
      return node.axis === "row" ? { row: children } : { column: children };
    };
    const jobs: JobSpec[] = [];
    const start: number[] = [];
    const initial: number[] = [];
    const layoutIds = new Set<PaneId>();
    tab.layoutJobs.forEach((job, index) => {
      const id = tab.layoutRuns.get(index);
      if (id !== undefined) layoutIds.add(id);
      const session = id === undefined ? undefined : this.host.paneSession(id);
      const claude = session !== undefined && runsClaude(job.command);
      const isInitial = tab.initialJobs === undefined || tab.initialJobs.includes(index);
      if (!isInitial && !claude && (id === undefined || this.jobStatus(id)?.state !== "running")) return;
      if (isInitial) initial.push(jobs.length);
      if (claude) start.push(jobs.length);
      jobs.push(claude ? { ...job, command: resumeClaude(job.command, session) } : job);
    });
    for (const job of this.tabJobs(tab)) {
      if (layoutIds.has(job.id) || !job.command) continue;
      const session = this.host.paneSession(job.id);
      const cwd = this.host.cwd(job.id);
      const where = cwd && cwd !== tab.cwd ? { cwd } : {};
      if (session && runsClaude(job.command)) {
        start.push(jobs.length);
        jobs.push({ name: job.name, command: resumeClaude(job.command, session), dock: job.dock, ...where });
      } else if (job.state === "running") jobs.push({ name: job.name, command: job.command, dock: job.dock, ...where });
    }
    return { layout: spec(tab.root), jobs, start, initial, ...(tab.drawerSpec ? { drawer: tab.drawerSpec } : {}), ...(tab.labels ? { labels: tab.labels } : {}) };
  }

  leaderCardShown(): boolean {
    return this.mode === "leader" && (this.leaderForced || this.now() - this.leaderAt >= leaderDelayMs);
  }

  leaderWaitMs(): number | undefined {
    if (this.mode !== "leader" || this.leaderCardShown()) return undefined;
    return Math.max(this.leaderAt + leaderDelayMs - this.now(), 0);
  }

  openLeader(): void {
    this.prompt = undefined;
    this.palette = undefined;
    this.enterLeader();
    this.leaderForced = true;
  }

  private enterLeader(): void {
    this.mode = "leader";
    this.lockLeader = false;
    this.leaderAt = this.now();
    this.leaderForced = false;
    this.askKeys();
  }

  private askKeys(): void {
    if (this.appKeys?.pane !== this.focused) this.appKeys = undefined;
    this.host.askKeys(this.focused);
  }

  setAppKeys(pane: PaneId, keys: AppKeys | undefined): void {
    if (pane !== this.focused) return;
    this.appKeys = keys && keys.groups.length > 0 ? { pane, keys } : undefined;
    const palette = this.palette;
    if (!palette || palette.scope) return;
    const selected = palette.matches[palette.selected];
    palette.entries = paletteEntries(undefined, this.appKeys);
    palette.matches = rankEntries(palette.text, palette.entries);
    const kept = selected ? palette.matches.findIndex((entry) => sameEntry(entry, selected)) : -1;
    palette.selected = kept >= 0 ? kept : 0;
  }

  focusedApp(): AppKeys | undefined {
    return this.appKeys?.pane === this.focused ? this.appKeys.keys : undefined;
  }

  private openPalette(scope: Mode | undefined): void {
    const back = scope ?? "normal";
    if (!scope) this.askKeys();
    const entries = paletteEntries(scope, scope ? undefined : this.appKeys);
    this.palette = { scope, back, text: "", entries, matches: entries, selected: 0 };
    this.mode = back;
  }

  private editPalette(key: InputKey): void {
    const palette = this.palette!;
    const name = keyName(key);
    if (name === "escape") {
      this.palette = undefined;
      return;
    }
    if (name === "return") {
      this.palette = undefined;
      const entry = palette.matches[palette.selected];
      if (entry) this.runPaletteEntry(entry, palette.back);
      return;
    }
    const step = name === "up" || name === "ctrl+p" ? -1 : name === "down" || name === "ctrl+n" ? 1 : 0;
    if (step !== 0) {
      if (palette.matches.length > 0) palette.selected = wrap(palette.selected + step, palette.matches.length);
      return;
    }
    if (key.name === "backspace") palette.text = palette.text.slice(0, -1);
    else if (!key.ctrl && !key.meta && isPrintable(key.sequence)) palette.text += key.sequence;
    else return;
    palette.matches = rankEntries(palette.text, palette.entries);
    palette.selected = 0;
  }

  private runPaletteEntry(entry: PaletteEntry, back: Mode): void {
    if (entry.binding) return this.runBinding(entry.binding, back);
    this.mode = "normal";
    if (entry.send !== undefined && entry.pane !== undefined) return this.host.sendKeys(entry.pane, entry.send);
    this.message = `${entry.app} lists "${entry.name}" but can't run it from here`;
  }

  private runBinding(binding: Binding, back: Mode): void {
    if (binding.command.type === "mode") return this.run(binding.command);
    this.mode = back;
    this.run(binding.command);
    if (binding.then && !this.palette) this.mode = binding.then;
  }

  expectSentPrompt(id: PaneId): void {
    this.sentPrompts.add(id);
  }

  markTurn(id: PaneId, mark: TurnMark, wakeup: boolean, { reply, toast, prompt, answerNeeded }: TurnText = {}): void {
    if (!this.tabOf(id)) return;
    const turn = { ...this.turns.get(id) };
    const n = ++this.turnCount;
    const sent = this.sentPrompts.delete(id);
    if (mark === "prompt") turn.prompt = { n, by: wakeup ? "task" : sent ? "sent" : "you", at: this.now(), ...(prompt !== undefined ? { text: prompt } : {}) };
    else turn.end = { n, toast: reply === undefined ? "none" : (toast ?? "full"), at: this.now(), ...(reply !== undefined ? { reply } : {}), ...(answerNeeded ? { answerNeeded } : {}) };
    this.turns.set(id, turn);
  }

  setAgentState(id: PaneId, state: AgentState | undefined, reply?: string, toast?: QuietToast, wakeup = false): boolean {
    if (!this.tabOf(id)) return false;
    if (state === undefined) {
      this.waitingSince.delete(id);
      this.agents.delete(id);
      this.beforeTurn.delete(id);
      this.quieted.delete(id);
      this.wakeups.delete(id);
      this.background.delete(id);
      this.turns.delete(id);
      this.sentPrompts.delete(id);
      return false;
    }
    this.markAgent(id);
    const previous = this.agents.get(id);
    if (state !== "waiting") this.waitingSince.delete(id);
    else if (previous !== "waiting") this.waitingSince.set(id, this.now());
    const busy = previous === "working" || previous === "waiting";
    if (state === "working" && wakeup && this.wakeups.has(id)) return false;
    if (state === "working" && !busy) this.activities.delete(id);
    if (state === "working" && wakeup && !busy) {
      this.beforeTurn.set(id, previous);
      this.quieted.delete(id);
      this.wakeups.set(id, this.now());
      return false;
    }
    const wokeUp = this.wakeups.delete(id);
    if (state === "working" && this.hideOnReply.has(id)) this.popupExited(id);
    const watching = id === this.focused || this.popup?.id === id;
    if (state === "working") this.quieted.delete(id);
    if (state === "working" && !busy) this.beforeTurn.set(id, previous);
    if (state === "done" && reply === undefined && !toast && this.quieted.has(id)) return false;
    const quiet = toast ?? (wokeUp && reply === undefined ? "none" : undefined);
    if (quiet && state === "done") {
      if (toast === "brief" && reply !== undefined) this.keepReply(id, { text: reply, at: this.now(), unread: false, toastUntil: watching ? undefined : this.now() + toastMs });
      const before = this.beforeTurn.has(id) ? this.beforeTurn.get(id) : busy ? undefined : previous;
      this.beforeTurn.delete(id);
      this.quieted.add(id);
      if (before) this.agents.set(id, before);
      else this.agents.delete(id);
      return false;
    }
    this.quieted.delete(id);
    if (state !== "working" && state !== "waiting") this.beforeTurn.delete(id);
    if (reply !== undefined) this.keepReply(id, { text: reply, at: this.now(), unread: !watching });
    const changed = previous !== state || wokeUp;
    this.agents.set(id, state);
    return changed && !watching && state !== "working";
  }

  setBackground(id: PaneId, background: Background): boolean {
    if (!this.tabOf(id) || sameBackground(this.background.get(id), background)) return false;
    if (hasBackground(background)) this.background.set(id, background);
    else this.background.delete(id);
    return true;
  }

  showLongWakeups(): void {
    for (const [id, started] of this.wakeups) {
      if (this.now() - started >= wakeupGraceMs) this.agents.set(id, "working");
    }
  }

  nextWakeupShown(): number | undefined {
    const left = [...this.wakeups].filter(([id]) => this.agents.get(id) !== "working").map(([, started]) => started + wakeupGraceMs - this.now());
    return left.length > 0 ? Math.max(Math.min(...left), 0) : undefined;
  }

  private keepReply(id: PaneId, reply: Reply): void {
    const session = this.replySessions.get(id);
    this.setReplies(id, [...(this.replies.get(id) ?? []), { ...reply, ...(session ? { session } : {}) }]);
    if (session) this.saveReplies(id, session);
  }

  private setReplies(id: PaneId, replies: Reply[]): void {
    const kept = [...replies];
    while (kept.length > keptReplies) {
      const read = kept.findIndex((candidate) => !candidate.unread);
      kept.splice(read >= 0 ? read : 0, 1);
    }
    this.replies.delete(id);
    this.replies.set(id, kept);
  }

  private saveReplies(id: PaneId, session: string): void {
    const kept = (this.replies.get(id) ?? []).filter((reply) => reply.session === session);
    this.host.keepReplies(session, kept.map(({ text, at, unread, dismissed }) => ({ text, at, ...(unread ? { unread } : {}), ...(unread && dismissed ? { dismissed } : {}) })));
  }

  private saveAllReplies(id: PaneId): void {
    for (const session of new Set((this.replies.get(id) ?? []).flatMap((reply) => (reply.session ? [reply.session] : [])))) this.saveReplies(id, session);
  }

  sessionStarted(id: PaneId, session: string): void {
    if (this.replySessions.get(id) === session) return;
    this.replySessions.set(id, session);
    const kept = this.replies.get(id) ?? [];
    const saved = this.host.savedReplies(session).filter((reply) => !kept.some((candidate) => candidate.session === session && candidate.at === reply.at && candidate.text === reply.text));
    if (saved.length === 0) return;
    const restored = saved.map(({ text, at, unread, dismissed }): Reply => ({ text, at, unread: unread ?? false, ...(dismissed ? { dismissed } : {}), session }));
    this.setReplies(id, [...kept, ...restored].sort((a, b) => a.at - b.at));
  }

  latestReply(id: PaneId): Reply | undefined {
    const kept = this.replies.get(id) ?? [];
    return kept.findLast((reply) => reply.unread) ?? kept.at(-1);
  }

  private hasUnread(id: PaneId): boolean {
    return this.replies.get(id)?.some((reply) => reply.unread) ?? false;
  }

  setCommandState(id: PaneId, state: CommandState): boolean {
    if (!this.tabs.some((tab) => ownPanes(tab).includes(id))) return false;
    const changed = this.commands.get(id) !== state;
    this.commands.set(id, state);
    return changed && id !== this.focused && state !== "running";
  }

  tabCommandState(tab: Tab): CommandState | undefined {
    const states = [...ownPanes(tab).map((id) => this.commands.get(id)), ...this.tabJobs(tab).map(jobBadge)];
    let most: CommandState | undefined;
    for (const state of states) if (state && (!most || commandUrgency[state] > commandUrgency[most])) most = state;
    return most;
  }

  tabJobs(tab: Tab = this.tab): Job[] {
    return this.jobs.filter((job) => job.tabId === tab.id);
  }

  toasts(): Toast[] {
    const now = this.now();
    const jobs = this.jobs.flatMap((job): Toast[] => {
      const tab = this.tabs.find((candidate) => candidate.id === job.tabId);
      if (!tab || job.seen || job.state === "running") return [];
      if (job.state === "succeeded" && now - job.finished! >= toastMs) return [];
      return [{ kind: "job", job, tab }];
    });
    const agents = [...this.replies].flatMap(([id, kept]) => {
      const tab = this.tabOf(id);
      return tab ? [{ id, kept, tab }] : [];
    });
    const brief = agents.flatMap(({ id, kept, tab }) =>
      kept.filter((reply) => reply.toastUntil !== undefined && reply.toastUntil > now).map((reply): Toast => ({ kind: "reply", id, reply, tab, brief: true })),
    );
    const unread = agents.flatMap(({ id, kept, tab }): Toast[] => {
      const reply = kept.findLast((candidate) => candidate.unread);
      return reply && !reply.dismissed ? [{ kind: "reply", id, reply, tab, brief: false }] : [];
    });
    const notes = this.notes.flatMap((note): Toast[] => {
      const tab = this.ownerTab(note.id);
      return tab && note.until > now ? [{ kind: "note", id: note.id, note, tab }] : [];
    });
    const lasting = [...jobs.filter(lasts), ...unread].sort((a, b) => toastAt(a) - toastAt(b));
    return [...lasting, ...jobs.filter((toast) => !lasts(toast)), ...brief, ...notes];
  }

  numberedToasts(): Toast[] {
    return this.toasts().filter(lasts);
  }

  addNote(id: PaneId, text: string): void {
    const now = this.now();
    this.notes = [...this.notes.filter((note) => note.until > now && note.id !== id), { id, text, until: now + toastMs }];
  }

  setJobDock(id: PaneId, text: string | null): boolean {
    const job = this.jobStatus(id);
    if (!job) return false;
    job.dock = text !== null;
    if (text === null) this.jobTexts.delete(id);
    else this.jobTexts.set(id, text);
    return true;
  }

  setTrayText(id: PaneId, text: string | null): void {
    if (text === null) this.trayTexts.delete(id);
    else this.trayTexts.set(id, text);
  }

  scriptState(id: PaneId): ScriptState | undefined {
    const own = this.ownerTab(id);
    if (!own) return undefined;
    const jobs = new Set(this.jobs.map((job) => job.id));
    return {
      shown: this.popups.some((popup) => popup.id === id),
      tabs: this.tabs.map((tab) => ({ name: tab.name, current: tab.id === own.id, attention: this.tabAttention(tab) })),
      panes: this.tabPanes(own).filter((pane) => !jobs.has(pane)).map((pane) => ({ name: this.paneNames.get(pane), agent: this.agents.get(pane) })),
      jobs: this.tabJobs(own).map((job) => ({ name: job.name, state: job.state, agent: job.agent ? this.agents.get(job.id) : undefined })),
    };
  }

  tabUnread(tab: Tab): boolean {
    return this.tabPanes(tab).some((id) => this.hasUnread(id));
  }

  seeReply(id: PaneId): void {
    const kept = this.replies.get(id) ?? [];
    const wasUnread = kept.some((reply) => reply.unread);
    for (const reply of kept) {
      reply.unread = false;
      reply.toastUntil = undefined;
    }
    if (wasUnread) this.saveAllReplies(id);
  }

  nextToastExpiry(): number | undefined {
    const left = this.toasts().flatMap((toast) =>
      toast.kind === "job" && toast.job.state === "succeeded"
        ? [toast.job.finished! + toastMs - this.now()]
        : toast.kind === "reply" && toast.brief
          ? [toast.reply.toastUntil! - this.now()]
          : toast.kind === "note"
            ? [toast.note.until - this.now()]
            : [],
    );
    return left.length > 0 ? Math.max(Math.min(...left), 0) : undefined;
  }

  runJob(near: PaneId, command: string[], name?: string, from: { cwd?: string; env?: Record<string, string>; dock?: boolean; startedBy?: PaneId } = {}): PaneId | undefined {
    const tab = this.tabOf(near);
    if (!tab) return undefined;
    const id = this.nextPaneId++;
    this.host.createJob(id, from.cwd ?? this.host.cwd(near), command, tab.id, from.env);
    this.jobs.push({ id, tabId: tab.id, name: name ?? command.join(" "), command, state: "running", started: this.now(), seen: false, dock: from.dock ?? false, startedBy: from.startedBy });
    return id;
  }

  findJob(near: PaneId, name: string): Job | undefined {
    const id = /^#(\d+)$/.exec(name)?.[1];
    if (id !== undefined) return this.jobStatus(Number(id));
    const here = this.tabOf(near);
    if (!here) return undefined;
    return this.tabJobs(here)
      .filter((job) => job.name === name)
      .sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || b.started - a.started)[0];
  }

  restartJob(id: PaneId): string | undefined {
    const job = this.jobStatus(id);
    if (!job) return `job ${id} was closed`;
    if (!job.command) return `"${job.name}" wasn't started from a command, so it can't restart`;
    if (job.state !== "running") {
      this.rerunJob(job);
      return undefined;
    }
    this.restarting.add(id);
    this.host.stop(id);
    return undefined;
  }

  whenRerun(id: PaneId): Promise<boolean> {
    if (!this.jobStatus(id)) return Promise.resolve(false);
    return new Promise((resolve) => this.rerunWaiters.set(id, [...(this.rerunWaiters.get(id) ?? []), resolve]));
  }

  private settleRerun(id: PaneId, ran: boolean): void {
    for (const resolve of this.rerunWaiters.get(id) ?? []) resolve(ran);
    this.rerunWaiters.delete(id);
  }

  awaitedJobs(id: PaneId): number {
    return this.jobs.filter((job) => job.startedBy === id && job.state === "running").length;
  }

  jobFinished(id: PaneId, code: number | null): void {
    const job = this.jobs.find((candidate) => candidate.id === id);
    if (!job || job.state !== "running") return;
    Object.assign(job, { state: code === 0 ? "succeeded" : "failed", code, finished: this.now(), seen: this.popup?.id === id });
    if (this.restarting.delete(id)) return this.rerunJob(job);
    this.pruneFinishedJobs(job.tabId);
  }

  private pruneFinishedJobs(tabId: number): void {
    const open = new Set(this.popups.map((popup) => popup.id));
    const finished = this.jobs
      .filter((job) => job.tabId === tabId && job.state !== "running" && !job.dock && !job.layout && !job.agent)
      .sort((a, b) => b.finished! - a.finished!);
    for (const job of finished.slice(keptFinishedJobs)) {
      if (!open.has(job.id) && (job.state === "succeeded" || job.seen)) this.closeJob(job.id);
    }
  }

  markAgent(id: PaneId, agent = true): void {
    const job = this.jobStatus(id);
    if (job) job.agent = agent;
  }

  jobStatus(id: PaneId): Job | undefined {
    return this.jobs.find((job) => job.id === id);
  }

  openJob(id: PaneId): void {
    const job = this.jobStatus(id);
    const index = this.tabs.findIndex((tab) => tab.id === job?.tabId);
    if (!job || index < 0) return;
    this.active = index;
    if (!this.popups.some((popup) => popup.id === id)) this.popups.push({ id, title: job.name, tabId: job.tabId, kind: "job" });
    this.lastJobs.set(job.tabId, id);
    if (job.state !== "running") job.seen = true;
    this.acknowledge(id);
  }

  closeJob(id: PaneId): void {
    this.host.destroy(id);
    this.forgetJob(id);
  }

  private forgetJob(id: PaneId): void {
    const index = this.jobs.findIndex((job) => job.id === id);
    if (index >= 0) this.jobs.splice(index, 1);
    this.settleRerun(id, false);
    this.popupExited(id);
    this.forgetPane(id);
    this.selectedJob = Math.max(Math.min(this.selectedJob, this.tabJobs().length - 1), 0);
  }

  private rerunJob(job: Job): void {
    if (!job.command) {
      this.message = "Only jobs started from a command can re-run";
      return;
    }
    if (job.state === "running") {
      this.message = `${job.name} is still running`;
      return;
    }
    this.host.rerun(job.id);
    this.modes.delete(job.id);
    this.background.delete(job.id);
    for (const started of this.jobs) if (started.startedBy === job.id) started.startedBy = undefined;
    Object.assign(job, { state: "running", code: undefined, started: this.now(), finished: undefined, seen: false, agent: false });
    this.settleRerun(job.id, true);
  }

  private promoteJob(job: Job): void {
    const index = this.tabs.findIndex((tab) => tab.id === job.tabId);
    if (index < 0) return;
    const tab = this.tabs[index]!;
    const name = job.name;
    const [agent, reply, quiet, woken, background] = [this.agents.get(job.id), this.replies.get(job.id), this.quieted.has(job.id), this.wakeups.get(job.id), this.background.get(job.id)];
    const before = this.beforeTurn.has(job.id) ? { state: this.beforeTurn.get(job.id) } : undefined;
    this.forgetJob(job.id);
    if (agent) this.agents.set(job.id, agent);
    if (reply) this.replies.set(job.id, reply);
    if (quiet) this.quieted.add(job.id);
    if (woken !== undefined) this.wakeups.set(job.id, woken);
    if (background) this.background.set(job.id, background);
    if (before) this.beforeTurn.set(job.id, before.state);
    this.host.untrackJob(job.id);
    this.paneNames.set(job.id, name);
    tab.root = this.placeNew(tab, job.id, undefined);
    Object.assign(tab, { layoutFocus: job.id, zoomed: false });
    this.leaveDrawer(tab);
    this.active = index;
  }

  private backgroundPane(): void {
    const tab = this.tab;
    if (this.drawerOf(tab)) {
      this.message = "The drawer can't go to the background";
      return;
    }
    const id = tab.layoutFocus;
    const running = this.host.runningCommand(id);
    if (running === undefined) {
      this.message = "Nothing is running in this pane";
      return;
    }
    const root = removePane(tab.root, id);
    if (root === null) {
      this.message = "The tab's last pane can't go to the background";
      return;
    }
    const sibling = paneTabSibling(tab.root, id);
    tab.root = root;
    tab.layoutFocus = sibling ?? paneIds(root)[0]!;
    tab.zoomed = false;
    this.commands.delete(id);
    this.jobs.push({ id, tabId: tab.id, name: this.paneNames.get(id) ?? running, state: "running", started: this.now(), seen: false, dock: false });
    this.host.trackJob(id, tab.id);
  }

  private currentJob(): Job | undefined {
    const popup = this.popup;
    if (popup?.kind === "job") return this.jobStatus(popup.id);
    const jobs = this.tabJobs();
    return jobs[Math.min(this.selectedJob, jobs.length - 1)];
  }

  private withJob(act: (job: Job) => void): void {
    const job = this.currentJob();
    if (job) act(job);
    else this.message = "This tab has no jobs";
  }

  private finishedJobKey(id: PaneId, key: InputKey): boolean {
    const job = this.jobStatus(id);
    if (!job) return true;
    switch (keyName(key)) {
      case "return":
        this.rerunJob(job);
        break;
      case "p":
        this.promoteJob(job);
        break;
      case "x":
        this.closeJob(id);
        break;
      case "escape":
        this.popupExited(id);
        break;
    }
    return true;
  }

  tabBadges(tab: Tab): Badge[] {
    const own: Badge[] = [];
    const attention = this.tabAttention(tab);
    const command = this.tabCommandState(tab);
    if (attention) own.push({ owner: "komux", text: agentBadges[attention], color: agentColors[attention] });
    if (this.tabUnread(tab)) own.push({ owner: "komux", text: "💬", color: badgeColor("accent") });
    if (command) own.push({ owner: "komux", text: commandBadges[command], color: commandColors[command] });
    const others = [...(this.badges.get(tab.id)?.values() ?? [])].sort((a, b) => a.owner.localeCompare(b.owner));
    return [...own, ...others];
  }

  setBadge(tabId: number, owner: string, badge: { text: string; color?: string } | null): boolean {
    if (!this.tabs.some((tab) => tab.id === tabId)) return false;
    const badges = this.badges.get(tabId) ?? new Map<string, Badge>();
    if (badge === null) badges.delete(owner);
    else badges.set(owner, { owner, text: badge.text, color: badgeColor(badge.color) });
    if (badges.size === 0) this.badges.delete(tabId);
    else this.badges.set(tabId, badges);
    return true;
  }

  questions(): Question[] {
    const asks = this.popups.filter((popup) => popup.kind === "ask" && this.tabs.some((tab) => tab.id === popup.tabId));
    const asking = new Set(asks.flatMap((popup) => (popup.askingPane === undefined ? [] : [popup.askingPane])));
    const fromPopups = asks.map((popup): Question => ({ title: popup.title, tabId: popup.tabId, at: popup.openedAt ?? 0, popup: popup.id, ...(popup.askingPane !== undefined ? { pane: popup.askingPane } : {}) }));
    const waiting = [...this.agents].flatMap(([id, state]): Question[] => {
      const tab = this.tabOf(id);
      if (state !== "waiting" || asking.has(id) || !tab) return [];
      return [{ title: `${this.paneNames.get(id) ?? "Claude"} is waiting for you`, tabId: tab.id, at: this.waitingSince.get(id) ?? 0, pane: id }];
    });
    const replied = this.inbox ? this.inboxQuestions(this.inbox) : [...this.replies].flatMap(([id, kept]): Question[] => {
      const tab = this.tabOf(id);
      const unread = kept.filter((reply) => reply.unread);
      if (!tab || unread.length === 0 || asking.has(id)) return [];
      const line = unread.at(-1)!.text.split("\n").map((text) => text.trim()).find((text) => text !== "") ?? "";
      return [{ title: `${this.paneNames.get(id) ?? "Claude"} replied: ${line.replace(/[*`#>]/g, "").trim()}`, tabId: tab.id, at: unread.at(-1)!.at, reply: id }];
    });
    return [...fromPopups, ...waiting, ...replied].sort((a, b) => a.at - b.at);
  }

  private inboxQuestions(items: InboxItem[]): Question[] {
    return items.map((item): Question => {
      const pane = this.inboxPane(item);
      const tab = this.tabOf(pane);
      return { title: item.title, at: item.at, inbox: item, ...(tab ? { tabId: tab.id } : {}), ...(pane !== undefined ? { reply: pane } : {}) };
    });
  }

  setInbox(items: InboxItem[] | undefined): void {
    this.inbox = items;
    if (this.prompt?.kind === "questions") this.reopenQuestions(this.prompt.selected);
  }

  private inboxPane(item: InboxItem): PaneId | undefined {
    if (item.session === undefined) return undefined;
    return this.tabs.flatMap((tab) => this.tabPanes(tab)).find((id) => this.host.paneSession(id) === item.session);
  }

  private inboxItemOf(id: PaneId): InboxItem | undefined {
    const session = this.host.paneSession(id);
    return session === undefined ? undefined : this.inbox?.findLast((item) => item.session === session && item.form === undefined);
  }

  openQuestions(): void {
    const candidates = this.questions().flatMap((question): SwitchEntry[] => {
      const tab = this.tabs.find((candidate) => candidate.id === question.tabId);
      if (question.inbox && !tab) return [{ kind: "tab", name: question.title, dir: "", at: question.at, question, described: { title: question.title, detail: question.inbox.detail ?? "" } }];
      if (!tab) return [];
      const detail = question.inbox?.detail ?? tab.described?.title ?? tab.name;
      return [{ kind: "tab", name: question.title, dir: tab.cwd ?? this.host.cwd(tab.layoutFocus) ?? "", tabId: tab.id, at: question.at, workspaceId: tab.workspaceId, question, described: { title: question.title, detail } }];
    });
    if (candidates.length === 0) {
      this.message = "Nothing is waiting for you";
      return;
    }
    const unread = this.inbox?.filter((item) => !item.read).length ?? 0;
    const detail = this.inbox ? `${unread} unread · oldest first` : "oldest first";
    this.prompt = { kind: "questions", title: "Waiting for you", detail, text: "", candidates, matches: candidates, selected: 0, ...(this.inbox ? { inbox: true } : {}) };
  }

  private reopenQuestions(selected: number): void {
    this.prompt = undefined;
    this.openQuestions();
    if (this.prompt) {
      const prompt: Prompt = this.prompt;
      prompt.selected = Math.min(selected, (prompt.matches?.length ?? 1) - 1);
    }
  }

  private questionKey(key: InputKey, prompt: Prompt): void {
    const verbs: Record<string, InboxVerb | "answer"> = { a: "answer", m: "done", l: "declined", u: "unread", e: "archive" };
    const verb = verbs[key.sequence];
    if (!verb) return;
    const item = prompt.matches?.[prompt.selected]?.question?.inbox;
    if (!item) {
      this.message = "Only the inbox's rows take a, m, l, u and e";
      return;
    }
    if (verb === "answer") {
      this.prompt = undefined;
      return this.openInboxItem(item);
    }
    this.handleInbox(item, verb);
    this.reopenQuestions(prompt.selected);
  }

  private handleInbox(item: InboxItem, verb: InboxVerb, text?: string): void {
    if (this.inbox) this.inbox = afterVerb(this.inbox, item.id, verb);
    this.host.inboxVerb(item.id, verb, text);
  }

  private openInboxItem(item: InboxItem): void {
    if (item.form !== undefined) {
      const problem = this.host.answerInboxForm(this.focused, item);
      if (problem) this.message = problem;
      else if (!item.read) this.handleInbox(item, "read");
      return;
    }
    const pane = this.inboxPane(item);
    if (pane !== undefined && (item.text !== undefined || (this.replies.get(pane)?.length ?? 0) > 0)) return this.peekAt(pane, this.tab, item);
    if (item.text !== undefined) {
      const key = `peek:inbox:${item.id}`;
      if (!this.raiseViewPopup(key)) this.host.peekReply(this.focused, item.title, item.text, key, this.focused, item);
      if (!item.read) this.handleInbox(item, "read");
      return;
    }
    if (!this.host.openInboxItem(item.id)) this.message = "komux can't open this one";
  }

  openInboxById(id: string): string | undefined {
    const item = this.inbox?.find((candidate) => candidate.id === id);
    if (!item) return `no item ${id} in the inbox`;
    this.prompt = undefined;
    this.openInboxItem(item);
    return undefined;
  }

  inboxVerbById(id: string, verb: InboxVerb, text?: string): void {
    const item = this.inbox?.find((candidate) => candidate.id === id);
    if (item) this.handleInbox(item, verb, text);
    else this.host.inboxVerb(id, verb, text);
  }

  answeredInbox(id: string, text: string): void {
    const item = this.inbox?.find((candidate) => candidate.id === id);
    if (item) this.handleInbox(item, "done", text);
  }

  private inboxViewKey(verb: InboxVerb): void {
    const popup = this.popup;
    const pane = this.peekPane();
    const shown = popup?.key?.split(":").slice(2).join(":");
    const item = pane === undefined ? undefined : (this.inbox?.find((candidate) => candidate.id === shown) ?? this.inboxItemOf(pane));
    if (!popup || !item) {
      this.message = "This reply isn't in the inbox";
      return;
    }
    this.handleInbox(item, verb);
    this.host.destroy(popup.id);
    this.popupExited(popup.id);
    this.message = inboxDone[verb];
  }

  private peekPane(): PaneId | undefined {
    const popup = this.popup;
    return popup?.kind === "view" && popup.key?.startsWith("peek:") ? Number(popup.key.split(":")[1]) : undefined;
  }

  goToQuestion(question: Question): void {
    if (question.inbox) return this.openInboxItem(question.inbox);
    const index = this.tabs.findIndex((tab) => tab.id === question.tabId);
    if (index < 0) return;
    this.active = index;
    const popup = question.popup === undefined ? -1 : this.popups.findIndex((candidate) => candidate.id === question.popup);
    if (popup >= 0) {
      const [shown] = this.popups.splice(popup, 1);
      shown!.hidden = false;
      this.popups.unshift(shown!);
      this.shownPopups.add(shown!.id);
      this.host.redraw(shown!.id);
      return;
    }
    if (question.reply !== undefined) return this.peekAt(question.reply);
    if (question.pane !== undefined) this.goToAgent({ index, id: question.pane });
  }

  askingPanes(): Set<PaneId> {
    return new Set(this.popups.flatMap((popup) => (popup.kind === "ask" && popup.askingPane !== undefined ? [popup.askingPane] : [])));
  }

  tabAttention(tab: Tab): AgentState | undefined {
    if (this.popupsWaiting(tab) > 0) return "waiting";
    let most: AgentState | undefined;
    for (const id of this.tabPanes(tab)) {
      const state = this.agents.get(id);
      if (state && (!most || urgency[state] > urgency[most])) most = state;
    }
    return most;
  }

  private jumpToAttention(): void {
    const order = this.tabs.flatMap((tab, index) => this.tabPanes(tab).map((id) => ({ index, id })));
    const start = order.findIndex((entry) => entry.index === this.active && entry.id === this.focused);
    const rotated = [...order.slice(start + 1), ...order.slice(0, start + 1)];
    const asks = this.popups.filter((popup) => popup.kind === "ask");
    const asking = new Set(asks.map((popup) => popup.askingPane ?? focusedPaneOf(this.tabs.find((tab) => tab.id === popup.tabId))));
    const needs = (id: PaneId) => asking.has(id) || this.agents.get(id) === "waiting";
    const finished = (id: PaneId) => this.agents.get(id) === "done" || this.agents.get(id) === "failed" || this.commandFinished(id);
    const ask = rotated.find((entry) => asking.has(entry.id));
    if (ask) {
      this.active = ask.index;
      for (const hidden of this.hiddenAsks()) hidden.hidden = false;
      this.lastKeyAt = Number.NEGATIVE_INFINITY;
      return;
    }
    const waiting = rotated.find((entry) => needs(entry.id));
    if (waiting) return this.goToAgent(waiting);
    const failedJob = this.jobs.find((job) => job.state === "failed" && !job.seen);
    if (failedJob) return this.openJob(failedJob.id);
    const done = rotated.find((entry) => finished(entry.id));
    if (!done) {
      this.message = "No agent needs you";
      return;
    }
    this.goToAgent(done);
  }

  private goToAgent(entry: { index: number; id: PaneId }): void {
    this.active = entry.index;
    if (entry.id === this.tab.drawer?.id) this.showDrawer(this.tab);
    else if (!this.jobStatus(entry.id)) {
      this.tab.layoutFocus = entry.id;
      this.leaveDrawer(this.tab);
    } else {
      this.openJob(entry.id);
      if (this.jobStatus(entry.id)?.agent) this.hideOnReply.add(entry.id);
    }
    this.lastKeyAt = Number.NEGATIVE_INFINITY;
  }

  private dispatchKey(key: InputKey): boolean {
    this.message = undefined;
    const consumed = this.routeKey(key);
    const shown = this.peeking ? undefined : this.popup?.kind === "job" ? this.popup.id : this.popup ? undefined : this.tabs.length > 0 ? this.focused : undefined;
    this.peeking = false;
    if (shown !== undefined) this.seeReply(shown);
    if (!consumed && !this.popup) this.acknowledge(this.focused);
    else if (!consumed && this.popup?.kind === "job") this.acknowledge(this.popup.id);
    return consumed;
  }

  private openToast(number: number): void {
    const toast = this.numberedToasts()[number - 1];
    if (!toast) {
      this.message = `No toast ${number}`;
      return;
    }
    if (toast.kind === "job") return this.openJob(toast.job.id);
    if (toast.kind === "note") return this.jobStatus(toast.id) ? this.openJob(toast.id) : this.focusPane(toast.id);
    this.peekAt(toast.id, this.tab);
  }

  private peekAt(id: PaneId, over = this.tabOf(id), item = this.inboxItemOf(id)): void {
    const kept = this.replies.get(id) ?? [];
    const tab = this.tabOf(id);
    const text = item?.text ?? kept.at(-1)?.text;
    if (text === undefined || !tab || !over) return;
    this.active = this.tabs.indexOf(over);
    for (const popup of this.popups.filter((candidate) => candidate.tabId === over.id && candidate.kind === "job")) this.popupExited(popup.id);
    this.peeking = true;
    const key = item ? `peek:${id}:${item.id}` : `peek:${id}:${kept.at(-1)!.at}`;
    if (!this.raisePeek(over, id, key)) {
      const title = `${this.paneNames.get(id) ?? "Claude"} · ${tab.name}`;
      const unread = kept.filter((reply) => reply.unread);
      const only = unread.length === 1 ? unread[0] : unread.length === 0 && kept.length === 1 ? kept[0] : undefined;
      const near = over === tab ? id : this.focused;
      if (item) this.host.peekReply(id, title, text, key, near, item);
      else if (only) this.host.peekReply(id, title, only.text, key, near);
      else this.host.pickReply(id, title, replyChoices(kept, this.now()), key, near);
    }
    if (item && !item.read) this.handleInbox(item, "read");
    this.seeReply(id);
    this.acknowledge(id);
  }

  private goToReplySource(): void {
    const popup = this.popup;
    const id = this.peekPane();
    const tab = id === undefined ? undefined : this.tabOf(id);
    if (!popup || id === undefined || !tab) return;
    this.host.destroy(popup.id);
    this.popupExited(popup.id);
    this.goToAgent({ index: this.tabs.indexOf(tab), id });
  }

  private raisePeek(tab: Tab, id: PaneId, key: string): boolean {
    const peeks = this.popups.filter((popup) => popup.kind === "view" && popup.key?.startsWith("peek:"));
    const here = (popup: Popup) => popup.tabId === tab.id;
    const elsewhere = (popup: Popup) => !here(popup) && popup.key!.startsWith(`peek:${id}:`);
    const stale = peeks.filter((popup) => (here(popup) && (popup.key !== key || this.host.isHeld(popup.id))) || elsewhere(popup));
    for (const popup of stale) {
      this.host.destroy(popup.id);
      this.popupExited(popup.id);
    }
    return this.raiseViewPopup(key);
  }

  private dismissToast(): void {
    const toast = this.toasts()[0];
    if (toast?.kind === "job") toast.job.seen = true;
    if (toast?.kind === "note") this.notes = this.notes.filter((note) => note !== toast.note);
    if (toast?.kind === "reply" && toast.brief) toast.reply.toastUntil = undefined;
    else if (toast?.kind === "reply") {
      for (const reply of this.replies.get(toast.id) ?? []) if (reply.unread) reply.dismissed = true;
      this.saveAllReplies(toast.id);
    }
  }

  private acknowledge(id: PaneId): void {
    const state = this.agents.get(id);
    if (state === "waiting") this.agents.set(id, "working");
    if (state === "done" || state === "failed") this.agents.delete(id);
    const before = this.beforeTurn.get(id);
    if (before === "done" || before === "failed") this.beforeTurn.set(id, undefined);
    if (this.commandFinished(id)) this.commands.delete(id);
  }

  private commandFinished(id: PaneId): boolean {
    const state = this.commands.get(id);
    return state === "succeeded" || state === "failed";
  }

  private routeKey(key: InputKey): boolean {
    if (this.palette) {
      this.editPalette(key);
      return true;
    }
    if (this.prompt) {
      this.editPrompt(key);
      return true;
    }
    const popup = this.popup;
    if (popup?.kind === "view" && this.host.isHeld(popup.id)) {
      this.host.destroy(popup.id);
      this.popupExited(popup.id);
      return true;
    }
    if (this.mode === "locked") return this.lockedKey(key);
    const finishedJob = popup?.kind === "job" && this.jobStatus(popup.id)?.state !== "running";
    if (finishedJob && this.mode === "normal" && !popupPassthrough.has(keyName(key))) {
      return this.finishedJobKey(popup!.id, key);
    }
    const configured = this.mode === "normal" ? this.config.keys.find((candidate) => candidate.key === keyName(key)) : undefined;
    if (configured) {
      this.runConfiguredKey(configured);
      return true;
    }
    if (popup && this.mode === "normal" && !popupPassthrough.has(keyName(key))) return false;
    if (this.mode === "custom") return this.customModeKey(key);
    const enters = this.mode === "leader" ? this.config.modes.find((mode) => mode.key === keyName(key)) : undefined;
    if (enters) {
      this.keyMode = enters;
      this.mode = "custom";
      return true;
    }
    const binding = lookup(this.mode, key);
    if (binding?.command.type === "dismiss-toast" && this.toasts().length === 0) return false;
    if (binding?.command.type === "open-toast" && this.numberedToasts().length === 0) return false;
    if (binding?.command.type === "reply-source" && this.peekPane() === undefined) return false;
    if (binding?.command.type === "inbox" && (!this.inbox || this.peekPane() === undefined)) return false;
    if (binding?.command.type === "pass") {
      this.mode = "normal";
      return false;
    }
    if (binding) {
      this.run(binding.command);
      if (binding.then) this.mode = binding.then;
      return true;
    }
    if (this.mode === "leader") {
      this.mode = "normal";
      this.message = `Nothing is on Ctrl Space ${showKeyName(key)} · Ctrl Space ? lists every command`;
      return true;
    }
    if (this.mode === "normal" && this.host.isHeld(this.focused)) return this.heldKey(key);
    return this.mode !== "normal";
  }

  keyModes(): KeyMode[] {
    return this.config.modes;
  }

  private customModeKey(key: InputKey): boolean {
    const mode = this.keyMode;
    this.mode = "normal";
    this.keyMode = undefined;
    const binding = mode?.keys.find((candidate) => candidate.key === keyName(key));
    if (binding) this.runConfiguredKey(binding);
    else if (mode && keyName(key) !== "escape") this.message = `Nothing is on Ctrl Space ${showKey(mode.key)} ${showKeyName(key)}`;
    return true;
  }

  private runConfiguredKey(binding: KeyBinding): void {
    if (binding.tab) {
      const name = binding.name ?? binding.tab[0]!;
      this.openTab(this.host.cwd(this.focused), { name, layout: { jobs: [], layout: { command: binding.tab, name } } });
      return;
    }
    const key = commandPopupKey(this.tab.id, binding.popup!);
    const shown = this.popup;
    if (shown?.kind === "view" && shown.key === key) {
      this.host.destroy(shown.id);
      this.popupExited(shown.id);
      return;
    }
    if (!this.raiseViewPopup(key)) this.host.openBinding(this.focused, binding, key);
  }

  private lockedKey(key: InputKey): boolean {
    const name = keyName(key);
    if (this.lockLeader) {
      this.lockLeader = false;
      if (name === "l") {
        this.mode = "normal";
        return true;
      }
      return false;
    }
    if (name === leaderKey) {
      this.lockLeader = true;
      return true;
    }
    return this.host.isHeld(this.focused) && !this.popup ? this.heldKey(key) : false;
  }

  focusedPaneHeld(): boolean {
    return !this.popup && !this.prompt && this.host.isHeld(this.focused);
  }

  private heldKey(key: InputKey): boolean {
    const id = this.focused;
    switch (keyName(key)) {
      case "return":
        this.host.rerun(id);
        break;
      case "escape":
        this.host.replaceWithShell(id);
        break;
      case "ctrl+c":
        this.host.destroy(id);
        this.paneExited(id);
        break;
    }
    return true;
  }

  focusPane(id: PaneId): void {
    const drawer = this.tabs.findIndex((tab) => tab.drawer?.id === id);
    if (drawer >= 0) {
      this.active = drawer;
      this.showDrawer(this.tab);
      this.seeReply(id);
      return this.selectFocusedTabs();
    }
    const index = this.tabs.findIndex((tab) => paneIds(tab.root).includes(id));
    if (index < 0) return;
    this.active = index;
    this.tab.layoutFocus = id;
    this.leaveDrawer(this.tab);
    this.seeReply(id);
    this.selectFocusedTabs();
  }

  focusTab(id: number): boolean {
    const index = this.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return false;
    this.active = index;
    return true;
  }

  zoomPane(id: PaneId, zoomed: boolean): boolean | undefined {
    if (this.focused !== id) return undefined;
    const target = this.drawerOf() ?? this.tab;
    const was = target.zoomed;
    target.zoomed = zoomed;
    return was;
  }

  openProject(target: string | { repo: string }, withJobs = true, choice: { layout?: string; args?: Record<string, string> } = {}): string | undefined {
    const project =
      typeof target === "string" ? resolveTarget(target.trim(), this.host.cwd(this.focused) ?? process.cwd(), this.projects()) : findRepo(target.repo, this.host.projects());
    if (!project) return typeof target === "string" ? `No project matches ${JSON.stringify(target.trim())}` : `No clone of ${target.repo} under the project roots`;
    const error = this.showProject(choice.layout ? { ...project, layout: choice.layout } : project, withJobs, choice.args);
    this.selectFocusedTabs();
    return error;
  }

  private openMarked(entries: SwitchEntry[], withJobs: boolean): void {
    const records = this.host.workspaces();
    let first: number | undefined;
    for (const entry of entries) {
      const record = entry.workspaceId === undefined ? undefined : records.find((candidate) => candidate.id === entry.workspaceId);
      if (record) this.reopen(record, withJobs);
      else if (entry.opened) this.showProject(entry.opened.project, withJobs, entry.opened.args);
      else continue;
      first ??= this.active;
    }
    if (first !== undefined) this.active = first;
    this.selectFocusedTabs();
  }

  private showProject(project: Project, withJobs = true, args: Record<string, string> = {}, allJobs = false): string | undefined {
    const opened = projectTab(this.config, project, args);
    if ("error" in opened) return opened.error;
    const wanted: Opened = { project, ...(Object.keys(args).length > 0 ? { args } : {}) };
    const existing = this.tabs.findIndex((tab) => tab.name === opened.name || (tab.opened !== undefined && openedKey(tab.opened) === openedKey(wanted)));
    if (existing >= 0) {
      this.active = existing;
      return undefined;
    }
    const kept = this.host.workspaces().find((record) => !this.isOpen(record.id) && openedKey(record) === openedKey(wanted));
    if (kept) return this.reopen(kept, withJobs, allJobs);
    this.openTab(project.dir, { ...opened, withJobs, opened: wanted });
    return undefined;
  }

  newClaudeWorkspace(target: string, prompt: string, options: { labels?: Record<string, string>; name?: string } = {}): string | undefined {
    const project = resolveTarget(target.trim(), this.host.cwd(this.focused) ?? process.cwd(), this.projects());
    if (!project) return `No project matches ${JSON.stringify(target.trim())}`;
    const fresh = projectTab(this.config, project);
    if ("error" in fresh) return fresh.error;
    const layout: LayoutEntry = fresh.layout ?? { jobs: [], layout: {} };
    const prompted = (command: string[]) => [...withoutConversation(command), "--prompt", prompt];
    const mapPanes = (spec: LayoutSpec): LayoutSpec => {
      if ("tabs" in spec) return { tabs: spec.tabs.map((pane) => (pane.command && runsClaude(pane.command) ? { ...pane, command: prompted(pane.command) } : pane)) };
      if ("row" in spec) return { row: spec.row.map(mapPanes) };
      if ("column" in spec) return { column: spec.column.map(mapPanes) };
      return spec.command && runsClaude(spec.command) ? { ...spec, command: prompted(spec.command) } : spec;
    };
    const hasClaude = (spec: LayoutSpec): boolean =>
      "tabs" in spec ? spec.tabs.some((pane) => pane.command !== undefined && runsClaude(pane.command)) : "row" in spec ? spec.row.some(hasClaude) : "column" in spec ? spec.column.some(hasClaude) : spec.command !== undefined && runsClaude(spec.command);
    const jobs = layout.jobs.map((job) => (runsClaude(job.command) ? { ...job, command: prompted(job.command) } : job));
    const claudeJob = jobs.some((job) => runsClaude(job.command)) || hasClaude(layout.layout) ? [] : [{ name: "claude", command: ["komux", "claude", "--prompt", prompt], dock: true }];
    const labels = { ...layout.labels, ...options.labels };
    const entry: LayoutEntry = { ...layout, jobs: [...jobs, ...claudeJob], layout: mapPanes(layout.layout), ...(Object.keys(labels).length > 0 ? { labels } : {}) };
    this.openTab(project.dir, { name: options.name ?? fresh.name, layout: entry, opened: { project } });
    return undefined;
  }

  isOpen(workspaceId: string): boolean {
    return this.tabs.some((tab) => tab.workspaceId === workspaceId);
  }

  reopen(record: WorkspaceRecord, withJobs = true, allJobs = false): string | undefined {
    const open = this.tabs.findIndex((tab) => tab.workspaceId === record.id);
    if (open >= 0) {
      this.active = open;
      return undefined;
    }
    const opened: Opened = { project: record.project, ...(record.args ? { args: record.args } : {}) };
    const kept = { name: record.title, opened, workspaceId: record.id, createdAt: record.createdAt, ...(record.described ? { described: record.described } : {}) };
    if (record.saved) {
      this.openTab(record.project.dir, { ...kept, saved: record.saved, withJobs, allJobs });
      return undefined;
    }
    const fresh = projectTab(this.config, record.project, record.args ?? {});
    if ("error" in fresh) return fresh.error;
    this.openTab(record.project.dir, { ...fresh, ...kept, withJobs });
    return undefined;
  }

  openPaneNear(near: PaneId, placement: PanePlacement, command: string[], options: { name?: string; focus?: boolean; cwd?: string } = {}): PaneId | undefined {
    const index = this.tabs.findIndex((tab) => ownPanes(tab).includes(near));
    if (index < 0) return undefined;
    const tab = this.tabs[index]!;
    const id = this.nextPaneId++;
    const anchor = near === tab.drawer?.id ? tab.layoutFocus : near;
    tab.root = placement === "tab" ? addPaneTab(tab.root, anchor, id) : splitPane(tab.root, anchor, placement === "right" ? "row" : "column", id);
    tab.zoomed = false;
    if (options.name) this.paneNames.set(id, options.name);
    this.paneCommands.set(id, command);
    this.host.create(id, options.cwd ?? this.host.cwd(near), command, tab.id);
    if (options.focus ?? true) {
      this.active = index;
      tab.layoutFocus = id;
      this.leaveDrawer(tab);
    }
    this.selectFocusedTabs();
    return id;
  }

  private projects(): Project[] {
    const named = namedTabs(this.config);
    const names = new Set(named.map((tab) => tab.name));
    return [...named, ...this.host.projects().filter((project) => !names.has(project.name))];
  }

  paneExited(id: PaneId): void {
    const job = this.jobStatus(id);
    if (job) {
      this.forgetJob(id);
      if (job.state === "running") this.message = `${job.name} ended`;
      return;
    }
    const owner = this.tabs.find((tab) => tab.drawer?.id === id);
    if (owner) {
      this.forgetDrawer(owner);
      return;
    }
    const index = this.tabs.findIndex((tab) => paneIds(tab.root).includes(id));
    if (index < 0) return;
    this.forgetPane(id);
    const tab = this.tabs[index]!;
    const sibling = paneTabSibling(tab.root, id);
    const root = removePane(tab.root, id);
    if (root === null) return this.removeTab(index);
    tab.root = root;
    if (tab.layoutFocus === id) tab.layoutFocus = sibling ?? paneIds(root)[0]!;
    tab.zoomed = false;
    this.selectFocusedTabs();
  }

  private run(command: Command): void {
    switch (command.type) {
      case "mode":
        if (command.mode === "leader") return this.enterLeader();
        if (command.mode === "tray" && this.host.widgetCount() === 0) {
          this.message = "The tray has no widgets";
          this.mode = "normal";
          return;
        }
        if (command.mode === "resize" && !this.drawerOf()) {
          this.message = "The drawer isn't open";
          this.mode = "normal";
          return;
        }
        this.mode = command.mode;
        return;
      case "pass":
        return;
      case "palette":
        return this.openPalette(this.mode === "leader" || this.mode === "normal" ? undefined : this.mode);
      case "switcher":
        return this.openSwitcher();
      case "questions":
        return this.openQuestions();
      case "inbox":
        return this.inboxViewKey(command.verb);
      case "focus":
        return this.moveFocus(command.direction);
      case "swap-pane": {
        if (this.drawerOf()) return;
        const target = neighbor(this.tab.root, this.tab.layoutFocus, command.direction);
        if (target !== undefined) Object.assign(this.tab, { root: swapPanes(this.tab.root, this.tab.layoutFocus, target), zoomed: false });
        return;
      }
      case "cycle-pane": {
        if (this.drawerOf()) return this.leaveDrawer(this.tab);
        const ids = paneIds(this.tab.root);
        this.tab.layoutFocus = ids[wrap(ids.indexOf(this.tab.layoutFocus) + command.delta, ids.length)]!;
        return;
      }
      case "new-pane":
        return this.newPane(command.axis);
      case "tab-pane":
        return this.addPane((root, focused, id) => addPaneTab(root, focused, id));
      case "close-pane": {
        const id = this.focused;
        this.host.destroy(id);
        return this.paneExited(id);
      }
      case "zoom": {
        const drawer = this.drawerOf();
        if (drawer) drawer.zoomed = !drawer.zoomed;
        else this.tab.zoomed = !this.tab.zoomed;
        return;
      }
      case "rename-pane":
        this.prompt = { kind: "rename-pane", title: "Rename pane", text: this.paneNames.get(this.focused) ?? "", selected: 0 };
        return;
      case "new-tab":
        return this.openTab(this.config.defaultCwd ? expandHome(this.config.defaultCwd) : this.host.cwd(this.focused));
      case "restart-tab":
        this.prompt = { kind: "restart-tab", title: "Restart workspace", detail: `Type "yes" to rebuild ${this.tab.described?.title ?? this.tab.name} from its layout, with a new Claude`, text: "", selected: 0 };
        return;
      case "close-tab": {
        if (this.tabs.length === 1) {
          this.message = "The only open workspace can't be closed; Ctrl Space s Q quits komux";
          return;
        }
        const name = this.tab.described?.title ?? this.tab.name;
        this.closeTab();
        this.message = `Closed ${name}; Alt u reopens it`;
        return;
      }
      case "rename-tab":
        this.prompt = { kind: "rename-tab", title: "Rename workspace", text: this.tab.name, selected: 0 };
        return;
      case "delete-workspace": {
        const title = this.tab.described?.title ?? this.tab.name;
        this.prompt = { kind: "delete-workspace", title: "Delete workspace", detail: `Type "yes" to delete ${title}, closing it`, text: "", selected: 0, target: this.tab.workspaceId };
        return;
      }
      case "detach":
        this.detachRequested = true;
        return;
      case "next-attention":
        return this.jumpToAttention();
      case "open-toast":
        return this.openToast(command.number);
      case "reply-source":
        return this.goToReplySource();
      case "dismiss-toast":
        return this.dismissToast();
      case "toggle-job": {
        const popup = this.popup;
        if (popup?.kind === "job") return this.popupExited(popup.id);
        if (popup?.kind === "view" && popup.key?.startsWith("compose:")) {
          popup.hidden = true;
          return;
        }
        if (popup?.kind === "view") {
          this.host.destroy(popup.id);
          return this.popupExited(popup.id);
        }
        if (popup?.kind === "ask") {
          popup.hidden = true;
          return;
        }
        const hidden = this.hiddenAsks().at(-1);
        if (hidden) {
          hidden.hidden = false;
          this.shownPopups.add(hidden.id);
          return;
        }
        const last = this.lastJobs.get(this.tab.id);
        if (last !== undefined && this.jobStatus(last)?.tabId === this.tab.id) return this.openJob(last);
        const newest = this.jobs.filter((job) => job.tabId === this.tab.id).reduce<Job | undefined>((found, job) => (found && found.started > job.started ? found : job), undefined);
        if (newest) return this.openJob(newest.id);
        this.message = "No job or question to reopen";
        return;
      }
      case "toggle-drawer":
        return this.toggleDrawer();
      case "resize-drawer": {
        const drawer = this.drawerOf();
        if (!drawer) return;
        drawer.zoomed = false;
        drawer.height = Math.min(Math.max(drawer.height + command.delta * drawerHeights.step, drawerHeights.min), drawerHeights.max);
        return;
      }
      case "compose-claude":
        this.message = this.host.composeClaude(this.focused, this.tabPanes(this.tab));
        return;
      case "context-claude":
        this.message = this.host.contextClaude(this.focused, this.tabPanes(this.tab));
        return;
      case "last-tab": {
        const index = this.tabs.findIndex((tab) => tab.id === this.previousTabId);
        if (index >= 0) this.active = index;
        else this.message = "No previous workspace";
        return;
      }
      case "select-widget":
        this.selectedWidget = wrap(this.selectedWidget + command.delta, this.host.widgetCount());
        return;
      case "open-widget":
        if (this.selectedWidget < this.host.widgetCount()) this.host.openWidget(this.selectedWidget);
        return;
      case "close-popup":
        if (this.popup) this.host.closePopup(this.popup.id);
        else this.message = "No popup is open";
        return;
      case "run-job":
        this.prompt = { kind: "run-job", title: "Run job", detail: "Runs out of sight; a toast says when it's done", text: "", selected: 0 };
        return;
      case "background-pane":
        return this.backgroundPane();
      case "select-job": {
        const count = this.tabJobs().length;
        if (count > 0) this.selectedJob = wrap(this.selectedJob + command.delta, count);
        return;
      }
      case "open-job":
        return this.withJob((job) => this.openJob(job.id));
      case "hide-job":
        return this.withJob((job) => this.popupExited(job.id));
      case "rerun-job":
        return this.withJob((job) => this.rerunJob(job));
      case "start-layout-jobs":
        return this.startLayoutJobs();
      case "dock-job":
        return this.withJob((job) => {
          job.dock = !job.dock;
        });
      case "promote-job":
        return this.withJob((job) => this.promoteJob(job));
      case "close-job":
        return this.withJob((job) => this.closeJob(job.id));
      case "quit":
        this.quit = true;
        return;
    }
  }

  private moveFocus(direction: Direction): void {
    const tab = this.tab;
    if (this.drawerOf(tab)) {
      if (direction === "up") this.leaveDrawer(tab);
      return;
    }
    const target = neighbor(tab.root, tab.layoutFocus, direction);
    if (target !== undefined) Object.assign(tab, { layoutFocus: target, zoomed: false });
  }

  private openSwitcher(text = "", keep?: string): void {
    const candidates = this.switchEntries();
    const matches = rankSwitch(text, candidates);
    const kept = keep === undefined ? -1 : matches.findIndex((entry) => entry.workspaceId === keep);
    this.prompt = { kind: "switch", title: "Workspaces", detail: "most recent first", text, candidates, matches, marked: [], selected: kept >= 0 ? kept : firstPickable(matches) };
  }

  switchEntries(): SwitchEntry[] {
    const current = this.tab;
    const here: SwitchEntry = { kind: "tab", name: current.name, dir: current.cwd ?? this.host.cwd(current.layoutFocus) ?? "", tabId: current.id, at: current.focusedAt, opened: current.opened, workspaceId: current.workspaceId, current: true, ...(current.described ? { described: current.described } : {}) };
    const open = this.tabs
      .filter((tab) => tab !== current)
      .sort((a, b) => b.focusedAt - a.focusedAt)
      .map((tab): SwitchEntry => ({ kind: "tab", name: tab.name, dir: tab.cwd ?? this.host.cwd(tab.layoutFocus) ?? "", tabId: tab.id, at: tab.focusedAt, opened: tab.opened, workspaceId: tab.workspaceId, ...(tab.described ? { described: tab.described } : {}) }));
    const records = this.host.workspaces();
    const closed = records
      .filter((record) => !this.isOpen(record.id))
      .sort((a, b) => b.usedAt - a.usedAt)
      .map((record): SwitchEntry => ({ kind: "closed", name: record.title, dir: record.project.dir, at: record.usedAt, opened: { project: record.project, args: record.args }, workspaceId: record.id, ...(record.described ? { described: record.described } : {}) }));
    const kept = new Set([...records.map((record) => openedKey(record)), ...this.tabs.flatMap((tab) => (tab.opened ? [openedKey(tab.opened)] : []))]);
    const names = new Set([...this.tabs.map((tab) => tab.name), ...records.map((record) => record.title)]);
    const projects = this.projects()
      .filter((project) => !names.has(project.name) && !kept.has(openedKey({ project })))
      .map((project): SwitchEntry => ({ kind: "project", name: project.name, dir: project.dir, opened: { project } }));
    return [here, ...open, ...closed, ...projects];
  }

  private switchRecord(entry: SwitchEntry | undefined): WorkspaceRecord | undefined {
    if (entry?.workspaceId === undefined) return undefined;
    const tab = this.tabs.find((candidate) => candidate.workspaceId === entry.workspaceId);
    if (tab) this.remember(tab);
    return this.host.workspaces().find((record) => record.id === entry.workspaceId);
  }

  private switchAction(key: InputKey, prompt: Prompt): boolean {
    if (!key.ctrl || !["a", "d", "r", "x"].includes(key.name)) return false;
    const entry = prompt.matches?.[prompt.selected];
    const record = this.switchRecord(entry);
    if (!record) {
      this.message = "Pick a workspace first";
      return true;
    }
    const title = record.described?.title ?? record.title;
    if (key.name === "x") {
      this.message = this.closeWorkspace(record.id, title);
      this.openSwitcher(prompt.text, record.id);
      return true;
    }
    if (key.name === "a") {
      this.prompt = undefined;
      this.message = this.newWorkspaceLike(record, !key.meta);
    } else if (key.name === "d") {
      this.prompt = { kind: "delete-workspace", title: "Delete workspace", detail: `Type "yes" to delete ${title}${this.isOpen(record.id) ? ", closing it" : ""}`, text: "", selected: 0, target: record.id, fromPicker: true };
    } else {
      this.prompt = { kind: "rename-workspace", title: "Rename workspace", text: record.title, selected: 0, target: record.id, fromPicker: true };
    }
    return true;
  }

  private newWorkspaceLike(record: WorkspaceRecord, withJobs: boolean): string | undefined {
    const fresh = projectTab(this.config, record.project, record.args ?? {});
    if ("error" in fresh) return fresh.error;
    this.openTab(record.project.dir, { ...fresh, name: record.title, withJobs, opened: { project: record.project, ...(record.args ? { args: record.args } : {}) } });
    return undefined;
  }

  closeWorkspace(id: string, title: string): string {
    const index = this.tabs.findIndex((tab) => tab.workspaceId === id);
    if (index < 0) return `${title} isn't running`;
    if (this.tabs.length === 1) return "The only open workspace can't be closed";
    const current = this.tab;
    this.closeTab(index);
    const back = this.tabs.indexOf(current);
    if (back >= 0) this.active = back;
    return `Closed ${title}`;
  }

  deleteWorkspace(id: string): string | undefined {
    const index = this.tabs.findIndex((tab) => tab.workspaceId === id);
    if (index >= 0) {
      if (this.tabs.length === 1) return "The only open workspace can't be deleted";
      this.destroyTabPanes(this.tabs[index]!);
      this.removeTab(index);
    }
    this.lastSaved.delete(id);
    this.host.deleteWorkspace(id);
    return undefined;
  }

  describeWorkspace(id: string, change: { title?: string | null; detail?: string | null }): boolean {
    const merge = (described: Description | undefined): Description | undefined => {
      const next: Description = { ...described };
      if (change.title === null) delete next.title;
      else if (change.title !== undefined) next.title = change.title;
      if (change.detail === null) delete next.detail;
      else if (change.detail !== undefined) next.detail = change.detail;
      return Object.keys(next).length > 0 ? next : undefined;
    };
    const tab = this.tabs.find((candidate) => candidate.workspaceId === id);
    if (tab) {
      const described = merge(tab.described);
      if (described) tab.described = described;
      else delete tab.described;
      this.remember(tab);
      return true;
    }
    const record = this.host.workspaces().find((candidate) => candidate.id === id);
    if (!record) return false;
    const { described: _old, ...rest } = record;
    const described = merge(record.described);
    this.host.saveWorkspace({ ...rest, ...(described ? { described } : {}) });
    return true;
  }

  renameWorkspace(id: string, title: string): void {
    const tab = this.tabs.find((candidate) => candidate.workspaceId === id);
    if (tab) {
      tab.name = title;
      return this.remember(tab);
    }
    const record = this.host.workspaces().find((candidate) => candidate.id === id);
    if (record) this.host.saveWorkspace({ ...record, title });
  }

  private toggleDrawer(): void {
    const tab = this.tab;
    if (this.drawerOf(tab)) return this.leaveDrawer(tab);
    if (!tab.drawer) {
      const id = this.nextPaneId++;
      const spec = tab.drawerSpec ?? {};
      tab.drawer = { id, height: spec.height ?? drawerHeights.initial, open: false, zoomed: false };
      if (spec.name) this.paneNames.set(id, spec.name);
      this.paneCommands.set(id, spec.command);
      this.host.create(id, this.host.cwd(tab.layoutFocus) ?? tab.cwd, spec.command, tab.id);
    }
    this.showDrawer(tab);
  }

  private showDrawer(tab: Tab): void {
    if (tab.drawer) tab.drawer.open = true;
  }

  private leaveDrawer(tab: Tab): void {
    if (!tab.drawer?.open) return;
    tab.drawer.open = false;
    if (this.mode === "resize" && tab === this.tab) this.mode = "normal";
  }

  private forgetDrawer(tab: Tab): void {
    this.forgetPane(tab.drawer!.id);
    tab.drawer = undefined;
    if (this.mode === "resize" && tab === this.tab) this.mode = "normal";
  }

  private forgetPane(id: PaneId): void {
    this.paneCommands.delete(id);
    const draft = this.popups.find((popup) => popup.key === draftKey(id));
    if (draft) {
      this.host.destroy(draft.id);
      this.popupExited(draft.id);
    }
    this.paneNames.delete(id);
    this.agents.delete(id);
    this.seeReply(id);
    this.replies.delete(id);
    this.replySessions.delete(id);
    this.beforeTurn.delete(id);
    this.quieted.delete(id);
    this.wakeups.delete(id);
    this.turns.delete(id);
    this.sentPrompts.delete(id);
    this.commands.delete(id);
    this.activities.delete(id);
    this.background.delete(id);
    this.restarting.delete(id);
    this.modes.delete(id);
    this.dormant.delete(id);
    this.jobTexts.delete(id);
    this.trayTexts.delete(id);
    this.notes = this.notes.filter((note) => note.id !== id);
  }

  private newPane(axis: Axis | undefined): void {
    this.addPane((_root, _focused, id) => this.placeNew(this.tab, id, axis));
  }

  private placeNew(tab: Tab, id: PaneId, axis: Axis | undefined): LayoutNode {
    const { root, layoutFocus } = tab;
    const grouped = axis === undefined ? (inPaneTabs(root, layoutFocus) ? addPaneTab(root, layoutFocus, id) : addToFirstTabs(root, id)) : undefined;
    return grouped ?? splitPane(root, layoutFocus, axis ?? this.preferredAxis(tab), id);
  }

  private addPane(place: (root: LayoutNode, focused: PaneId, id: PaneId) => LayoutNode): void {
    const tab = this.tab;
    const id = this.nextPaneId++;
    tab.root = place(tab.root, tab.layoutFocus, id);
    const cwd = this.host.cwd(this.focused);
    tab.layoutFocus = id;
    tab.zoomed = false;
    this.leaveDrawer(tab);
    this.host.create(id, cwd, undefined, tab.id);
  }

  private preferredAxis(tab: Tab): Axis {
    const rect = paneRects(tab.root).get(tab.layoutFocus)!;
    const { cols, rows } = this.host.screen();
    return rect.width * cols > rect.height * rows * 2.2 ? "row" : "column";
  }

  private openTab(
    cwd: string | undefined,
    options: { name?: string; layout?: LayoutEntry; withJobs?: boolean; allJobs?: boolean; opened?: Opened; saved?: SavedTab; workspaceId?: string; createdAt?: number; described?: Description } = {},
  ): void {
    const number = this.nextTabNumber++;
    const entry: LayoutEntry | undefined = options.saved
      ? { jobs: options.saved.jobs, layout: options.saved.layout, ...(options.saved.drawer ? { drawer: options.saved.drawer } : {}), ...(options.saved.labels ? { labels: options.saved.labels } : {}) }
      : options.layout;
    options = { ...options, layout: entry };
    const layout = options.layout?.layout ?? {};
    const tab: Tab = {
      id: number,
      name: options.name ?? `Tab #${number}`,
      root: leaf(0),
      layoutFocus: 0,
      zoomed: false,
      layout,
      layoutJobs: options.layout?.jobs ?? [],
      layoutRuns: new Map(),
      cwd,
      drawerSpec: options.layout?.drawer,
      opened: options.opened,
      ...(options.layout?.labels ? { labels: options.layout.labels } : {}),
      focusedAt: this.now(),
      workspaceId: options.workspaceId ?? newWorkspaceId(),
      createdAt: options.createdAt ?? this.now(),
      ...(options.described ? { described: options.described } : {}),
      ...(options.saved?.initial ? { initialJobs: options.saved.initial } : {}),
    };
    this.tabs.splice(this.tabs.length === 0 ? 0 : this.active + 1, 0, tab);
    this.active = this.tabs.length === 1 ? 0 : this.active + 1;
    this.createLayoutPanes(tab);
    const starting = (options.withJobs ?? true) ? (options.saved && !options.allJobs ? options.saved.start : tab.layoutJobs.map((_, index) => index)) : [];
    for (const index of starting) if (index < tab.layoutJobs.length) this.runLayoutJob(tab, index);
    this.remember(tab);
    if (options.saved && !options.allJobs && (options.withJobs ?? true)) this.offerJobs(tab);
  }

  private stoppedJobs(tab: Tab): number[] {
    return tab.layoutJobs.flatMap((_, index) => {
      const id = tab.layoutRuns.get(index);
      return id !== undefined && this.jobStatus(id)?.state === "running" ? [] : [index];
    });
  }

  private offerJobs(tab: Tab): void {
    const stopped = this.stoppedJobs(tab);
    if (stopped.length === 0) return;
    const initial = stopped.filter((index) => tab.initialJobs === undefined || tab.initialJobs.includes(index));
    const label = (index: number) => tab.layoutJobs[index]!.name ?? tab.layoutJobs[index]!.command.join(" ");
    const candidates: SwitchEntry[] = [
      ...(initial.length > 0 && initial.length < stopped.length ? [{ kind: "tab" as const, name: `Its initial jobs (${initial.length})`, dir: initial.map(label).join(", "), jobs: "initial" as const }] : []),
      { kind: "tab", name: stopped.length === 1 ? "Its job" : `All its jobs (${stopped.length})`, dir: stopped.map(label).join(", "), jobs: "all" },
      ...(stopped.length > 1 ? stopped.map((index): SwitchEntry => ({ kind: "tab", name: label(index), dir: tab.layoutJobs[index]!.command.join(" "), job: index })) : []),
    ];
    this.prompt = { kind: "start-jobs", title: `Start ${tab.described?.title ?? tab.name}'s jobs?`, detail: "Esc starts none", text: "", candidates, matches: candidates, marked: [], selected: 0, target: tab.workspaceId };
  }

  private createLayoutPanes(tab: Tab): void {
    const plan = planLayout(tab.layout, () => this.nextPaneId++);
    Object.assign(tab, { root: plan.root, layoutFocus: plan.focus, zoomed: false });
    for (const pane of plan.panes) {
      if (pane.name) this.paneNames.set(pane.id, pane.name);
      this.paneCommands.set(pane.id, pane.command);
      this.host.create(pane.id, pane.cwd ?? tab.cwd, pane.command, tab.id);
    }
  }

  private restartTab(): void {
    const tab = this.tab;
    const withJobs = tab.layoutRuns.size > 0;
    for (const job of this.tabJobs(tab)) this.closeJob(job.id);
    this.destroyTabPanes(tab);
    tab.layoutRuns = new Map();
    const configured = tab.opened ? projectTab(this.config, tab.opened.project, tab.opened.args ?? {}) : undefined;
    if (configured && !("error" in configured)) {
      Object.assign(tab, { layout: configured.layout?.layout ?? {}, layoutJobs: configured.layout?.jobs ?? [], drawerSpec: configured.layout?.drawer });
      if (configured.layout?.labels) tab.labels = configured.layout.labels;
    }
    this.createLayoutPanes(tab);
    if (withJobs) tab.layoutJobs.forEach((_, index) => this.runLayoutJob(tab, index));
  }

  private runLayoutJob(tab: Tab, index: number): void {
    const spec = tab.layoutJobs[index]!;
    const id = this.runJob(tab.layoutFocus, spec.command, spec.name, { cwd: spec.cwd ?? tab.cwd, dock: spec.dock });
    const started = id === undefined ? undefined : this.jobStatus(id);
    if (!started) return;
    started.layout = true;
    tab.layoutRuns.set(index, started.id);
  }

  private startLayoutJobs(): void {
    const tab = this.tab;
    if (tab.layoutJobs.length === 0) {
      this.message = "This tab's layout has no jobs";
      return;
    }
    let started = 0;
    tab.layoutJobs.forEach((_, index) => {
      const id = tab.layoutRuns.get(index);
      const job = id === undefined ? undefined : this.jobStatus(id);
      if (job?.state === "running" || (id !== undefined && !job && paneIds(tab.root).includes(id))) return;
      started++;
      if (job) this.rerunJob(job);
      else this.runLayoutJob(tab, index);
    });
    if (started === 0) this.message = "All of this tab's layout jobs are running";
  }

  private removeTab(index: number): void {
    const tab = this.tabs[index]!;
    for (const job of this.tabJobs(tab)) this.closeJob(job.id);
    if (tab.drawer) {
      this.host.destroy(tab.drawer.id);
      this.forgetDrawer(tab);
    }
    const [removed] = this.tabs.splice(index, 1);
    this.badges.delete(removed!.id);
    this.host.tabClosed(removed!.id);
    if (this.tabs.length === 0) {
      this.quit = true;
      return;
    }
    if (this.active > index || this.active >= this.tabs.length) this.active = Math.max(this.active - 1, 0);
  }

  private closeTab(index = this.active): void {
    const tab = this.tabs[index]!;
    this.remember(tab);
    this.destroyTabPanes(tab);
    this.removeTab(index);
  }

  private destroyTabPanes(tab: Tab): void {
    for (const popup of this.popups.filter((popup) => popup.tabId === tab.id)) {
      this.host.destroy(popup.id);
      this.popupExited(popup.id);
    }
    for (const id of paneIds(tab.root)) {
      this.host.destroy(id);
      this.forgetPane(id);
    }
  }

  private editPrompt(key: InputKey): void {
    const prompt = this.prompt!;
    if (key.name === "escape") {
      this.prompt = undefined;
      if (prompt.kind === "delete-workspace" && prompt.fromPicker) this.openSwitcher();
      return;
    }
    if (prompt.kind === "switch" && this.switchAction(key, prompt)) return;
    if (prompt.inbox && !key.ctrl && !key.meta && isPrintable(key.sequence)) return this.questionKey(key, prompt);
    if (key.name === "return") {
      this.prompt = undefined;
      return this.commitPrompt(prompt, !key.meta);
    }
    const matches = prompt.matches ?? [];
    if ((prompt.kind === "switch" || prompt.kind === "questions" || prompt.kind === "start-jobs") && key.meta && !key.ctrl && /^[1-9]$/.test(key.name)) {
      const pickable = matches.flatMap((entry, at) => (entry.current ? [] : [at]));
      const index = pickable[Number(key.name) - 1];
      if (index === undefined) {
        this.message = `There is no row ${key.name}`;
        return;
      }
      this.prompt = undefined;
      return this.commitPrompt({ ...prompt, selected: index, marked: [] }, true);
    }
    if (key.name === "up" || key.name === "down" || (key.ctrl && (key.name === "p" || key.name === "n"))) {
      const up = key.name === "up" || key.name === "p";
      if (matches.some((entry) => !entry.current)) {
        do prompt.selected = (prompt.selected + (up ? -1 : 1) + matches.length) % matches.length;
        while (matches[prompt.selected]!.current);
      }
      return;
    }
    if (prompt.marked && key.sequence === " ") {
      const selected = matches[prompt.selected];
      if (selected && !selected.current && (selected.kind !== "tab" || selected.job !== undefined)) prompt.marked = toggleMark(prompt.marked, selected);
      return;
    }
    if (key.name === "tab") {
      const selected = matches[prompt.selected];
      if (selected) prompt.text = selected.name;
    } else if (key.name === "backspace") prompt.text = prompt.text.slice(0, -1);
    else if (!key.ctrl && !key.meta && isPrintable(key.sequence)) prompt.text += key.sequence;
    else return;
    if (prompt.candidates) {
      prompt.matches = rankSwitch(prompt.text, prompt.candidates);
      prompt.selected = firstPickable(prompt.matches);
    }
  }

  private commitPrompt(prompt: Prompt, withJobs: boolean): void {
    const text = prompt.text.trim();
    switch (prompt.kind) {
      case "rename-tab":
        if (text) this.tab.name = text;
        return this.remember(this.tab);
      case "start-jobs": {
        const tab = this.tabs.find((candidate) => candidate.workspaceId === prompt.target);
        if (!tab) return;
        const stopped = this.stoppedJobs(tab);
        const entry = prompt.matches?.[prompt.selected];
        const marked = (prompt.marked ?? []).flatMap((mark) => (mark.job === undefined ? [] : [mark.job]));
        const chosen =
          marked.length > 0 ? marked : entry?.jobs === "all" ? stopped : entry?.jobs === "initial" ? stopped.filter((index) => tab.initialJobs === undefined || tab.initialJobs.includes(index)) : entry?.job !== undefined ? [entry.job] : [];
        for (const index of chosen) if (stopped.includes(index)) this.runLayoutJob(tab, index);
        return;
      }
      case "questions": {
        const question = prompt.matches?.[prompt.selected]?.question;
        if (question) this.goToQuestion(question);
        return;
      }
      case "rename-workspace":
        if (text && prompt.target) this.renameWorkspace(prompt.target, text);
        return prompt.fromPicker ? this.openSwitcher() : undefined;
      case "delete-workspace":
        if (text === "yes" && prompt.target) this.message = this.deleteWorkspace(prompt.target) ?? "Deleted the workspace";
        else this.message = "Kept the workspace";
        if (prompt.fromPicker && !this.quit) this.openSwitcher();
        return;
      case "rename-pane":
        if (text) this.paneNames.set(this.focused, text);
        else this.paneNames.delete(this.focused);
        return;
      case "run-job":
        if (text) this.runJob(this.focused, this.host.shellCommand(text), text);
        return;
      case "close-tab":
        return;
      case "restart-tab":
        if (text === "yes") return this.restartTab();
        this.message = "Left the workspace running";
        return;
      case "switch": {
        if (prompt.marked && prompt.marked.length > 0) return this.openMarked(prompt.marked, withJobs);
        const entry = looksLikePath(text) ? undefined : prompt.matches?.[prompt.selected];
        if (entry?.current) return;
        if (entry?.kind === "tab") {
          const index = this.tabs.findIndex((tab) => tab.id === entry.tabId);
          if (index >= 0) this.active = index;
          return;
        }
        const record = entry?.workspaceId === undefined ? undefined : this.host.workspaces().find((candidate) => candidate.id === entry.workspaceId);
        if (record) {
          this.message = this.reopen(record, withJobs);
          return this.selectFocusedTabs();
        }
        if (entry?.opened) {
          this.message = this.showProject(entry.opened.project, withJobs, entry.opened.args);
          return this.selectFocusedTabs();
        }
        if (text) this.message = this.openProject(text, withJobs);
        return;
      }
    }
  }
}

function focusedPane(tab: Tab): PaneId {
  return tab.drawer?.open ? tab.drawer.id : tab.layoutFocus;
}

function ownPanes(tab: Tab): PaneId[] {
  return [...paneIds(tab.root), ...(tab.drawer ? [tab.drawer.id] : [])];
}

function focusedPaneOf(tab: Tab | undefined): PaneId | undefined {
  return tab && focusedPane(tab);
}

function jobBadge(job: Job): CommandState | undefined {
  if (job.state === "running") return job.agent || job.layout || job.dock ? undefined : "running";
  return job.state === "failed" && !job.seen ? "failed" : undefined;
}

function wrap(index: number, length: number): number {
  return ((index % length) + length) % length;
}

function toggleMark(marked: SwitchEntry[], entry: SwitchEntry): SwitchEntry[] {
  return marked.some((mark) => mark.name === entry.name) ? marked.filter((mark) => mark.name !== entry.name) : [...marked, entry];
}

function rankSwitch(query: string, entries: SwitchEntry[]): SwitchEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return entries.filter((entry) => entry.kind !== "project");
  const sections = { tab: 1, closed: 2, project: 3 };
  const section = (entry: SwitchEntry) => (entry.current ? 0 : sections[entry.kind]);
  const scored = entries.flatMap((entry, index) => {
    const texts = [entry.name, entry.described?.title, entry.described?.detail, basename(entry.dir)].filter((text): text is string => text !== undefined && text !== "");
    const scores = texts.flatMap((text) => fuzzyScore(needle, text.toLowerCase()) ?? []);
    return scores.length === 0 ? [] : [{ entry, score: Math.min(...scores), index }];
  });
  return scored
    .sort((a, b) => section(a.entry) - section(b.entry) || a.score - b.score || a.entry.name.length - b.entry.name.length || a.index - b.index)
    .map(({ entry }) => entry);
}

function firstPickable(entries: SwitchEntry[]): number {
  return Math.max(entries.findIndex((entry) => !entry.current), 0);
}

function sameEntry(a: PaletteEntry, b: PaletteEntry): boolean {
  return a.app === b.app && a.name === b.name && a.keys === b.keys;
}

export function openedKey(opened: Opened): string {
  const { name, dir, layout } = opened.project;
  return JSON.stringify([name, dir, layout ?? null, Object.entries(opened.args ?? {}).sort()]);
}

function showKeyName(key: Key): string {
  return key.shift && key.name.length === 1 ? key.name.toUpperCase() : key.name;
}

function isPrintable(sequence: string): boolean {
  return sequence.length > 0 && [...sequence].every((char) => char >= " " && char !== "\x7f");
}

export function commandPopupKey(tabId: number, command: string[]): string {
  return `command:${tabId}:${JSON.stringify(command)}`;
}

export function draftKey(target: PaneId): string {
  return `compose:${target}`;
}

export function runsClaude(command: string[]): boolean {
  const program = command[0]?.split("/").pop();
  return program === "claude" || (program === "komux" && command[1] === "claude");
}

export function resumeClaude(command: string[], session: string): string[] {
  return [...withoutConversation(command), "--resume", session];
}

function withoutConversation(command: string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < command.length; index++) {
    const arg = command[index]!;
    if (arg === "--continue" || arg === "-c") continue;
    if (arg === "--prompt" || arg === "--resume" || arg === "-r") {
      if (command[index + 1] !== undefined && !command[index + 1]!.startsWith("-")) index++;
      continue;
    }
    if (arg.startsWith("--prompt=") || arg.startsWith("--resume=")) continue;
    kept.push(arg);
  }
  return kept;
}

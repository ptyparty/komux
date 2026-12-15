import { rmSync } from "node:fs";
import type { Socket } from "bun";
import { sameBackground, type Background } from "./background.ts";
import type { PaneId } from "./layout.ts";
import type { AgentState, AgentTurn, JobState, PromptSource, TurnToast } from "./workspace.ts";

export type TabFacts = { id: number; number: number; name: string; dir: string; labels?: Record<string, string>; layout?: string; args?: Record<string, string>; workspace?: string; title?: string };
export type AgentFacts = { paneId: PaneId; tabId: number; state: AgentState | "idle"; asking?: boolean; name?: string; sessionId?: string; background?: Background; prompt?: AgentTurn["prompt"]; turnEnd?: AgentTurn["end"] };
export type JobFacts = { id: PaneId; tabId: number; name: string; state: JobState; code?: number | null; agent: boolean; startedBy?: PaneId };
export type ToastFacts = { kind: "reply" | "job"; id: PaneId; tabId: number };
export type World = { tabs: TabFacts[]; focus: { tabId: number; paneId: PaneId } | undefined; agents: AgentFacts[]; jobs: JobFacts[]; toasts: ToastFacts[] };

export const streamFeatures = ["turns", "turn-text"];

export type StreamEvent =
  | ({ type: "snapshot"; features?: string[] } & World)
  | { type: "tab.opened"; tab: TabFacts }
  | { type: "tab.changed"; tab: TabFacts }
  | { type: "tab.closed"; tabId: number }
  | { type: "focus"; tabId: number; paneId: PaneId }
  | { type: "agent.state"; agent: AgentFacts }
  | { type: "agent.prompt"; paneId: PaneId; tabId: number; sessionId?: string; by: PromptSource; text?: string }
  | { type: "agent.turn"; paneId: PaneId; tabId: number; sessionId?: string; toast: TurnToast; reply?: string; answerNeeded?: boolean }
  | { type: "agent.gone"; paneId: PaneId; tabId: number }
  | { type: "job.started"; job: JobFacts }
  | { type: "job.finished"; job: JobFacts }
  | { type: "job.closed"; jobId: PaneId; tabId: number }
  | { type: "toast.shown"; toast: ToastFacts }
  | { type: "toast.dismissed"; toast: ToastFacts };

export const emptyWorld: World = { tabs: [], focus: undefined, agents: [], jobs: [], toasts: [] };

export function worldChanges(before: World, after: World): StreamEvent[] {
  const events: StreamEvent[] = [];
  const oldTabs = new Map(before.tabs.map((tab) => [tab.id, tab]));
  const newTabs = new Map(after.tabs.map((tab) => [tab.id, tab]));
  for (const tab of after.tabs) {
    const old = oldTabs.get(tab.id);
    if (!old) events.push({ type: "tab.opened", tab });
    else if (old.name !== tab.name || old.dir !== tab.dir || old.number !== tab.number || JSON.stringify([old.labels, old.layout, old.args, old.workspace, old.title]) !== JSON.stringify([tab.labels, tab.layout, tab.args, tab.workspace, tab.title])) events.push({ type: "tab.changed", tab });
  }

  const oldAgents = new Map(before.agents.map((agent) => [agent.paneId, agent]));
  const newAgents = new Map(after.agents.map((agent) => [agent.paneId, agent]));
  for (const agent of after.agents) {
    const old = oldAgents.get(agent.paneId);
    const turns = turnChanges(old, agent);
    events.push(...turns.before);
    if (!old || old.state !== agent.state || old.asking !== agent.asking || old.tabId !== agent.tabId || old.sessionId !== agent.sessionId || old.name !== agent.name || !sameBackground(old.background, agent.background)) events.push({ type: "agent.state", agent: withoutText(agent) });
    events.push(...turns.after);
  }
  for (const agent of before.agents) if (!newAgents.has(agent.paneId)) events.push({ type: "agent.gone", paneId: agent.paneId, tabId: agent.tabId });

  const oldJobs = new Map(before.jobs.map((job) => [job.id, job]));
  const newJobs = new Set(after.jobs.map((job) => job.id));
  for (const job of after.jobs) {
    const old = oldJobs.get(job.id);
    if (job.state === "running" && old?.state !== "running") events.push({ type: "job.started", job });
    if (job.state !== "running" && (!old || old.state === "running")) events.push({ type: "job.finished", job });
  }
  for (const job of before.jobs) if (!newJobs.has(job.id)) events.push({ type: "job.closed", jobId: job.id, tabId: job.tabId });

  const key = (toast: ToastFacts) => `${toast.kind}:${toast.id}`;
  const oldToasts = new Set(before.toasts.map(key));
  const newToasts = new Set(after.toasts.map(key));
  for (const toast of after.toasts) if (!oldToasts.has(key(toast))) events.push({ type: "toast.shown", toast });
  for (const toast of before.toasts) if (!newToasts.has(key(toast))) events.push({ type: "toast.dismissed", toast });

  for (const tab of before.tabs) if (!newTabs.has(tab.id)) events.push({ type: "tab.closed", tabId: tab.id });
  if (after.focus && (before.focus?.tabId !== after.focus.tabId || before.focus.paneId !== after.focus.paneId)) events.push({ type: "focus", ...after.focus });
  return events;
}

function turnChanges(old: AgentFacts | undefined, agent: AgentFacts): { before: StreamEvent[]; after: StreamEvent[] } {
  const where = { paneId: agent.paneId, tabId: agent.tabId, ...(agent.sessionId ? { sessionId: agent.sessionId } : {}) };
  const prompt: StreamEvent | undefined =
    agent.prompt && agent.prompt.n !== old?.prompt?.n ? { type: "agent.prompt", ...where, by: agent.prompt.by, ...(agent.prompt.text !== undefined ? { text: agent.prompt.text } : {}) } : undefined;
  const end: StreamEvent | undefined =
    agent.turnEnd && agent.turnEnd.n !== old?.turnEnd?.n
      ? { type: "agent.turn", ...where, toast: agent.turnEnd.toast, ...(agent.turnEnd.reply !== undefined ? { reply: agent.turnEnd.reply } : {}), ...(agent.turnEnd.answerNeeded ? { answerNeeded: true } : {}) }
      : undefined;
  if (prompt && end && agent.turnEnd!.n < agent.prompt!.n) return { before: [end, prompt], after: [] };
  return { before: prompt ? [prompt] : [], after: end ? [end] : [] };
}

function withoutText({ prompt, turnEnd, ...agent }: AgentFacts): AgentFacts {
  return {
    ...agent,
    ...(prompt ? { prompt: { n: prompt.n, by: prompt.by, at: prompt.at } } : {}),
    ...(turnEnd ? { turnEnd: { n: turnEnd.n, toast: turnEnd.toast, at: turnEnd.at } } : {}),
  };
}

export class EventStream {
  private readonly subscribers = new Set<Socket<undefined>>();
  private world: World = emptyWorld;
  private readonly listener: ReturnType<typeof Bun.listen<undefined>>;

  constructor(
    private readonly path: string,
    private readonly session: string,
    private readonly server: string,
    private readonly current: () => World,
    private readonly now: () => number = Date.now,
  ) {
    rmSync(path, { force: true });
    this.listener = Bun.listen<undefined>({
      unix: path,
      socket: {
        open: (socket) => {
          if (this.subscribers.size === 0) this.world = this.current();
          this.subscribers.add(socket);
          socket.write(this.line({ type: "snapshot", features: streamFeatures, ...this.world, agents: this.world.agents.map(withoutText) }));
        },
        data: () => {},
        close: (socket) => void this.subscribers.delete(socket),
        error: (socket) => void this.subscribers.delete(socket),
      },
    });
  }

  get listening(): boolean {
    return this.subscribers.size > 0;
  }

  sync(): void {
    if (this.subscribers.size === 0) return;
    const world = this.current();
    const events = worldChanges(this.world, world);
    this.world = world;
    if (events.length === 0) return;
    const text = events.map((event) => this.line(event)).join("");
    for (const socket of this.subscribers) socket.write(text);
  }

  stop(): void {
    this.listener.stop(true);
    rmSync(this.path, { force: true });
  }

  private line(event: StreamEvent): string {
    return `${JSON.stringify({ session: this.session, server: this.server, at: this.now(), ...event })}\n`;
  }
}

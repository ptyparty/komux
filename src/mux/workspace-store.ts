import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { komuxStateDir } from "../claude/hooks-setup.ts";
import { drawerSpec, jobSpec, layoutSpec, type DrawerSpec, type JobSpec, type LayoutSpec } from "./config.ts";
import type { Project } from "./projects.ts";
import { loadRecentTabs, recentTabsPath } from "./recent.ts";

export type SavedTab = { layout: LayoutSpec; jobs: JobSpec[]; start: number[]; initial?: number[]; drawer?: DrawerSpec; labels?: Record<string, string> };
export type Description = { title?: string; detail?: string };
export type WorkspaceRecord = {
  id: string;
  title: string;
  project: Project;
  args?: Record<string, string>;
  saved?: SavedTab;
  described?: Description;
  createdAt: number;
  usedAt: number;
};

const saveDelayMs = 1000;

const record = z.object({
  id: z.string().min(1),
  title: z.string(),
  project: z.object({ name: z.string(), dir: z.string(), layout: z.string().optional() }),
  args: z.record(z.string(), z.string()).optional(),
  saved: z
    .object({
      layout: layoutSpec,
      jobs: z.array(jobSpec),
      start: z.array(z.number().int()),
      initial: z.array(z.number().int()).optional(),
      drawer: drawerSpec.optional(),
      labels: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  described: z.object({ title: z.string().optional(), detail: z.string().optional() }).optional(),
  createdAt: z.number(),
  usedAt: z.number(),
});

export function workspacesPath(): string {
  return join(komuxStateDir(), "workspaces.json");
}

export function newWorkspaceId(): string {
  return crypto.randomUUID();
}

export function parseWorkspaces(text: string): WorkspaceRecord[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry): WorkspaceRecord[] => {
    const result = record.safeParse(entry);
    return result.success ? [result.data as WorkspaceRecord] : [];
  });
}

export function loadWorkspaces(path = workspacesPath()): WorkspaceRecord[] | undefined {
  try {
    return parseWorkspaces(readFileSync(path, "utf8"));
  } catch {
    if (!existsSync(path)) return undefined;
    try {
      renameSync(path, `${path}.unreadable-${Date.now()}`);
    } catch {
      return [];
    }
    return [];
  }
}

export function fromRecentTabs(legacy = recentTabsPath()): WorkspaceRecord[] {
  return loadRecentTabs(legacy).map((tab) => ({
    id: newWorkspaceId(),
    title: tab.title,
    project: tab.project,
    ...(tab.args ? { args: tab.args } : {}),
    createdAt: tab.at,
    usedAt: tab.at,
  }));
}

export function saveWorkspaces(records: WorkspaceRecord[], path = workspacesPath()): void {
  const staging = `${path}.${process.pid}`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(staging, `${JSON.stringify(records)}\n`);
    renameSync(staging, path);
  } catch {
    return;
  }
}

export class WorkspaceStore {
  private readonly changed = new Map<string, WorkspaceRecord>();
  private readonly deleted = new Set<string>();
  private timer: Timer | undefined;

  constructor(
    private readonly path = workspacesPath(),
    legacy = recentTabsPath(),
    private readonly delayMs = saveDelayMs,
  ) {
    if (loadWorkspaces(path) === undefined) saveWorkspaces(fromRecentTabs(legacy), path);
  }

  list(): WorkspaceRecord[] {
    return this.merged();
  }

  save(record: WorkspaceRecord): void {
    this.deleted.delete(record.id);
    this.changed.set(record.id, record);
    this.schedule();
  }

  delete(id: string): void {
    this.changed.delete(id);
    this.deleted.add(id);
    this.schedule();
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.changed.size === 0 && this.deleted.size === 0) return;
    saveWorkspaces(this.merged(), this.path);
    this.changed.clear();
    this.deleted.clear();
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => this.flush(), this.delayMs);
  }

  private merged(): WorkspaceRecord[] {
    const records = new Map((loadWorkspaces(this.path) ?? []).map((kept) => [kept.id, kept]));
    for (const id of this.deleted) records.delete(id);
    for (const [id, changed] of this.changed) records.set(id, changed);
    return [...records.values()].sort((a, b) => b.usedAt - a.usedAt);
  }
}

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { leaf, type LayoutNode, type PaneId } from "./layout.ts";
import { expandHome, type Project } from "./projects.ts";
import { keymap } from "./keymap.ts";
import { inboxSource } from "./inbox.ts";
import { defaultTray, trayEntry, type TrayEntry } from "./tray.ts";

export type PaneSpec = { command?: string[]; name?: string; focus?: boolean; cwd?: string };
export type SplitSpec = { row: LayoutSpec[] } | { column: LayoutSpec[] };
export type TabsSpec = { tabs: PaneSpec[] };
export type LayoutSpec = PaneSpec | SplitSpec | TabsSpec;
export type JobSpec = { command: string[]; name?: string; dock: boolean; cwd?: string };
export type DrawerSpec = { command?: string[]; name?: string; height?: number };
export type LayoutEntry = { jobs: JobSpec[]; drawer?: DrawerSpec; args?: string[]; name?: string; labels?: Record<string, string>; layout: LayoutSpec };

const paneSpec = z
  .object({
    command: z.array(z.string()).min(1).optional().describe("Program and arguments; defaults to $SHELL"),
    name: z.string().optional(),
    focus: z.boolean().optional(),
    cwd: z.string().optional().describe("Directory to start in; defaults to the tab's"),
  })
  .strict();

export const layoutSpec: z.ZodType<LayoutSpec> = z.lazy(() =>
  z.union([
    z.object({ row: z.array(layoutSpec).min(1) }).strict(),
    z.object({ column: z.array(layoutSpec).min(1) }).strict(),
    z.object({ tabs: z.array(paneSpec).min(1) }).strict(),
    paneSpec,
  ]),
);

export const jobSpec = z
  .object({
    command: z.array(z.string()).min(1).describe("Program and arguments"),
    name: z.string().optional(),
    dock: z.boolean().default(false).describe("Show the job's name and last line of output at the bottom of the tab"),
    cwd: z.string().optional().describe("Directory to run in; defaults to the tab's"),
  })
  .strict();

export const drawerSpec = z
  .object({
    command: z.array(z.string()).min(1).optional().describe("Program and arguments; defaults to $SHELL"),
    name: z.string().optional(),
    height: z.number().int().min(20).max(80).optional().describe("Starting height as a percentage of the screen; defaults to 40"),
  })
  .strict();

const layoutEntry: z.ZodType<LayoutEntry, unknown> = z
  .looseObject({
    jobs: z.array(jobSpec).default([]).describe("Jobs started out of sight with the tab and closed with it"),
    drawer: drawerSpec.optional().describe("What Alt d opens in the tab's drawer; started the first time it opens"),
    args: z
      .array(z.string().regex(/^\w[\w-]*$/, "args are names like \"pr\"").refine((arg) => arg !== "project", "project is always filled in; pick another name"))
      .optional()
      .describe("Values komux project --arg must give, filled in wherever {name} appears in commands and the tab name"),
    name: z.string().min(1).optional().describe("Tab name; {project} and {arg} are filled in. Defaults to the project's name"),
    labels: z
      .record(z.string(), z.string())
      .optional()
      .describe("Labels sent with the tab's events for other programs to read, such as { strand: \"pr-{pr}\" }; {project} and {arg} are filled in"),
    services: z.undefined({ error: "services are now jobs: rename `services:` to `jobs:`" }).optional(),
  })
  .transform(({ jobs, drawer, args, name, labels, services: _services, ...layout }) => ({
    jobs,
    ...(drawer ? { drawer } : {}),
    ...(args ? { args } : {}),
    ...(name ? { name } : {}),
    ...(labels ? { labels } : {}),
    layout: layout as unknown,
  }))
  .pipe(
    z.object({
      jobs: z.custom<JobSpec[]>(),
      drawer: z.custom<DrawerSpec>().optional(),
      args: z.custom<string[]>().optional(),
      name: z.string().optional(),
      labels: z.custom<Record<string, string>>().optional(),
      layout: layoutSpec,
    }),
  );

const keyBinding = z
  .object({
    key: z.string().regex(/^((ctrl|alt|shift)\+)*[^\s+]+$/, "keys look like \"alt+m\" or \"ctrl+alt+r\"").describe("Key, such as \"alt+m\""),
    popup: z.array(z.string()).min(1).optional().describe("Command shown in a popup over the tab"),
    tab: z.array(z.string()).min(1).optional().describe("Command opened in a new tab"),
    name: z.string().optional().describe("Popup title or tab name; defaults to the program's name"),
    width: z.number().min(10).max(100).optional().describe("Popup width, percent of the screen"),
    height: z.number().min(10).max(100).optional().describe("Popup height, percent of the screen"),
  })
  .strict()
  .refine((binding) => (binding.popup === undefined) !== (binding.tab === undefined), "give a key either popup or tab");

export type KeyBinding = z.infer<typeof keyBinding>;

const keyMode = z
  .object({
    key: z.string().regex(/^(shift\+)?[^\s+]+$/, "a mode's key is one key after Ctrl Space, such as \"m\" or \"shift+m\"").describe("Key after Ctrl Space that enters the mode, such as \"m\""),
    name: z.string().min(1).describe("Mode name, shown on the bar and the Ctrl Space card"),
    about: z.string().optional().describe("What the mode is for, shown beside its name"),
    keys: z.array(keyBinding).min(1).describe("Keys inside the mode, such as { key: \"o\", popup: [\"htop\"] }; each runs once and leaves the mode"),
  })
  .strict();

export type KeyMode = z.infer<typeof keyMode>;

const plugin = z
  .object({
    name: z.string().optional(),
    tray: z.array(trayEntry).default([]).describe("Widgets added after the config's own"),
    keys: z.array(keyBinding).default([]).describe("Key bindings added after the config's own"),
    modes: z.array(keyMode).default([]).describe("Ctrl Space modes added after the config's own"),
    run: z.array(z.array(z.string()).min(1)).default([]).describe("Helper programs komux runs for the session's life, restarting any that exit"),
    inbox: inboxSource.optional().describe("An inbox komux shows on Alt q in place of its own unread replies, with keys to handle each item"),
  })
  .strict();

export type Plugin = z.input<typeof plugin>;

const agentJobCommand = z.string().regex(/^[^\s.][^\s]*$/, "agentJobs are a program path like \"scripts/up\", without arguments or a leading ./");

export const configSchema = z
  .object({
    defaultCwd: z.string().optional().describe("Directory for new tabs; defaults to the focused pane's directory"),
    env: z.record(z.string(), z.string()).default({}).describe("Environment variables set in every pane, such as EDITOR"),
    scrollback: z.number().positive().max(4000).default(50).describe("Megabytes of history each pane keeps; 50 is roughly 70,000 lines at 80 columns"),
    untrackedCommands: z.array(z.string()).default([]).describe("Programs that never get a long-running command badge, such as editors and agents"),
    agentJobs: z
      .array(z.union([agentJobCommand, z.object({ command: agentJobCommand, longLived: z.boolean().default(false) }).strict()]))
      .default([])
      .transform((entries) => entries.map((entry) => (typeof entry === "string" ? { command: entry, longLived: false } : entry)))
      .describe("Commands, such as \"scripts/build\", that agents must run in the background as jobs; foreground runs are refused. Mark stacks and servers { command: \"scripts/up\", longLived: true } to start them as jobs that outlive the agent's call"),
    layouts: z.record(z.string(), layoutEntry).default({}),
    tabs: z
      .record(z.string(), z.object({ layout: z.string(), cwd: z.string().optional().describe("Working directory; defaults to defaultCwd") }).strict())
      .default({})
      .describe("Named tabs, opened from the tab switcher or komux project like projects"),
    tray: z.array(trayEntry).default(defaultTray).describe("Widgets on the right of the mode bar, such as { widget: \"clock\" }, { widget: \"system\" }, or { command: [...] }"),
    startup: z.array(z.string()).default([]).describe("Named tabs a new session opens instead of a plain tab"),
    keys: z.array(keyBinding).default([]).describe("Keys that open a command in a popup or a new tab, such as { key: \"alt+m\", popup: [\"htop\"] }"),
    modes: z.array(keyMode).default([]).describe("Modes entered with Ctrl Space and one key, each holding keys that open a command, such as { key: \"m\", name: \"ponpoko\", keys: [...] }"),
    run: z.array(z.array(z.string()).min(1)).default([]).describe("Helper programs komux runs for the session's life, restarting any that exit"),
    plugins: z.array(plugin).default([]).describe("Slices of config from plugins, each adding tray widgets, keys and helpers"),
    projects: z
      .object({
        roots: z.array(z.string()).default(["~/work/*/*"]),
        layout: z.string().optional().describe("Layout for tabs opened from the tab switcher or komux project"),
        layoutFor: z.record(z.string(), z.string()).default({}).describe("Layouts for particular projects, by project name"),
      })
      .default({ roots: ["~/work/*/*"], layoutFor: {} }),
  })
  .strict()
  .superRefine((config, ctx) => {
    const checkLayout = (layout: string, path: (string | number)[]) => {
      if (!(layout in config.layouts)) ctx.addIssue({ code: "custom", path, message: `no layout named ${layout}` });
      else if (config.layouts[layout]!.args?.length) ctx.addIssue({ code: "custom", path, message: `${layout} takes args, so only komux project --layout can open it` });
    };
    if (config.projects.layout) checkLayout(config.projects.layout, ["projects", "layout"]);
    for (const [name, tab] of Object.entries(config.tabs)) checkLayout(tab.layout, ["tabs", name, "layout"]);
    config.startup.forEach((name, index) => {
      if (!(name in config.tabs)) ctx.addIssue({ code: "custom", path: ["startup", index], message: `no tab named ${name}` });
    });
    for (const [project, layout] of Object.entries(config.projects.layoutFor)) checkLayout(layout, ["projects", "layoutFor", project]);
    const seen = new Map<string, string>();
    const checkKey = (binding: KeyBinding, path: (string | number)[], owner: string) => {
      const builtIn = keymap.normal.bindings.find((candidate) => candidate.keys.includes(binding.key));
      if (builtIn) ctx.addIssue({ code: "custom", path, message: `${binding.key} is komux's ${builtIn.name ?? "own key"}; pick another key` });
      else if (seen.has(binding.key)) ctx.addIssue({ code: "custom", path, message: `${binding.key} is already bound by ${seen.get(binding.key)}` });
      else seen.set(binding.key, owner);
    };
    config.keys.forEach((binding, index) => checkKey(binding, ["keys", index, "key"], "the config"));
    config.plugins.forEach((entry, index) => entry.keys.forEach((binding, at) => checkKey(binding, ["plugins", index, "keys", at, "key"], entry.name ?? `plugin ${index + 1}`)));
    const seenModes = new Map<string, string>();
    const checkMode = (mode: KeyMode, path: (string | number)[], owner: string) => {
      const builtIn = keymap.leader.bindings.find((candidate) => candidate.keys.includes(mode.key));
      if (builtIn) ctx.addIssue({ code: "custom", path: [...path, "key"], message: `Ctrl Space ${mode.key} is komux's ${builtIn.name ?? "own key"}; pick another key` });
      else if (seenModes.has(mode.key)) ctx.addIssue({ code: "custom", path: [...path, "key"], message: `Ctrl Space ${mode.key} is already a mode of ${seenModes.get(mode.key)}` });
      else seenModes.set(mode.key, owner);
      const inside = new Set<string>();
      mode.keys.forEach((binding, at) => {
        if (binding.key === "escape") ctx.addIssue({ code: "custom", path: [...path, "keys", at, "key"], message: "escape leaves the mode; pick another key" });
        else if (inside.has(binding.key)) ctx.addIssue({ code: "custom", path: [...path, "keys", at, "key"], message: `${binding.key} is bound twice in ${mode.name}` });
        inside.add(binding.key);
      });
    };
    config.modes.forEach((mode, index) => checkMode(mode, ["modes", index], "the config"));
    config.plugins.forEach((entry, index) => entry.modes.forEach((mode, at) => checkMode(mode, ["plugins", index, "modes", at], entry.name ?? `plugin ${index + 1}`)));
    const inboxes = config.plugins.flatMap((entry, index) => (entry.inbox ? [index] : []));
    for (const index of inboxes.slice(1)) ctx.addIssue({ code: "custom", path: ["plugins", index, "inbox"], message: `only one plugin can supply the inbox, and ${config.plugins[inboxes[0]!]!.name ?? `plugin ${inboxes[0]! + 1}`} already does` });
  })
  .transform(({ plugins, ...config }) => ({
    ...config,
    tray: [...config.tray, ...plugins.flatMap((entry): TrayEntry[] => entry.tray)],
    keys: [...config.keys, ...plugins.flatMap((entry) => entry.keys)],
    modes: [...config.modes, ...plugins.flatMap((entry) => entry.modes)],
    run: [...config.run, ...plugins.flatMap((entry) => entry.run)],
    inbox: plugins.find((entry) => entry.inbox)?.inbox,
  }));

export type Config = z.infer<typeof configSchema>;

export const defaultConfig: Config = configSchema.parse({});

export function configPath(): string {
  if (process.env.KOMUX_CONFIG) return process.env.KOMUX_CONFIG;
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "komux", "config.ts");
}

export type LoadedConfig = { config: Config; error?: string };

export async function loadConfig(path = configPath()): Promise<LoadedConfig> {
  if (!existsSync(path)) return { config: defaultConfig };
  try {
    const module = await import(`${pathToFileURL(path).href}?loaded=${Date.now()}`);
    const parsed = configSchema.safeParse(module.default);
    if (parsed.success) return { config: parsed.data };
    return { config: defaultConfig, error: `${path}: ${z.prettifyError(parsed.error).replaceAll("\n", " ")}` };
  } catch (error) {
    return { config: defaultConfig, error: `${path}: ${(error as Error).message}` };
  }
}

export type PlannedPane = { id: PaneId; command?: string[]; name?: string; cwd?: string };

export function namedTabs(config: Config): Project[] {
  return Object.entries(config.tabs).map(([name, tab]) => ({ name, dir: expandHome(tab.cwd ?? config.defaultCwd ?? "~"), layout: tab.layout }));
}

export function projectLayout(config: Config, project: Project): LayoutEntry | undefined {
  const name = layoutName(config, project);
  return name === undefined ? undefined : config.layouts[name];
}

export type ProjectTab = { name: string; layout?: LayoutEntry };

export function projectTab(config: Config, project: Project, args: Record<string, string> = {}): ProjectTab | { error: string } {
  const layoutKey = layoutName(config, project);
  const entry = layoutKey === undefined ? undefined : config.layouts[layoutKey];
  if (layoutKey !== undefined && !entry) return { error: `No layout named ${layoutKey}` };
  const declared = entry?.args ?? [];
  const missing = declared.find((arg) => !(arg in args));
  if (missing) return { error: `${layoutKey} needs --arg ${missing}=VALUE` };
  const extra = Object.keys(args).find((arg) => !declared.includes(arg));
  if (extra) return { error: layoutKey === undefined ? `${project.name} has no layout to take --arg ${extra}` : `${layoutKey} takes no ${extra} arg` };
  const values = { ...args, project: project.name };
  const fill = (text: string) => text.replace(/\{([\w-]+)\}/g, (match, key: string) => (Object.hasOwn(values, key) ? values[key as keyof typeof values]! : match));
  if (!entry) return { name: project.name };
  return { name: fill(entry.name ?? "{project}"), layout: fillLayout(entry, fill) };
}

function layoutName(config: Config, project: Project): string | undefined {
  return project.layout ?? config.projects.layoutFor[project.name] ?? config.projects.layout;
}

function fillLayout(entry: LayoutEntry, fill: (text: string) => string): LayoutEntry {
  const fillPane = <T extends { command?: string[]; name?: string; cwd?: string }>(pane: T): T => ({ ...pane, ...(pane.command ? { command: pane.command.map(fill) } : {}), ...(pane.name ? { name: fill(pane.name) } : {}), ...(pane.cwd ? { cwd: fill(pane.cwd) } : {}) });
  const fillSpec = (spec: LayoutSpec): LayoutSpec => {
    if ("tabs" in spec) return { tabs: spec.tabs.map(fillPane) };
    if ("row" in spec) return { row: spec.row.map(fillSpec) };
    if ("column" in spec) return { column: spec.column.map(fillSpec) };
    return fillPane(spec);
  };
  return {
    ...entry,
    jobs: entry.jobs.map((job) => ({ ...job, command: job.command.map(fill), ...(job.name ? { name: fill(job.name) } : {}) })),
    ...(entry.drawer ? { drawer: fillPane(entry.drawer) } : {}),
    ...(entry.labels ? { labels: Object.fromEntries(Object.entries(entry.labels).map(([key, value]) => [key, fill(value)])) } : {}),
    layout: fillSpec(entry.layout),
  };
}

export function planLayout(spec: LayoutSpec, allocate: () => PaneId): { root: LayoutNode; panes: PlannedPane[]; focus: PaneId } {
  const panes: PlannedPane[] = [];
  let focus: PaneId | undefined;
  const build = (node: LayoutSpec): LayoutNode => {
    if ("tabs" in node) {
      const members = node.tabs.map(addPane);
      if (members.length === 1) return leaf(members[0]!);
      const focused = members.findIndex((id) => id === focus);
      return { kind: "tabs", panes: members, selected: Math.max(focused, 0) };
    }
    if ("row" in node || "column" in node) {
      const axis = "row" in node ? "row" : "column";
      const children = "row" in node ? node.row : node.column;
      return { kind: "split", axis, children: children.map(build) };
    }
    return leaf(addPane(node));
  };
  const addPane = (node: PaneSpec): PaneId => {
    const id = allocate();
    panes.push({ id, command: node.command, name: node.name, ...(node.cwd ? { cwd: node.cwd } : {}) });
    if (node.focus && focus === undefined) focus = id;
    return id;
  };
  const root = build(spec);
  return { root, panes, focus: focus ?? panes[0]!.id };
}

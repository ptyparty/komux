import { rmSync } from "node:fs";
import { z } from "zod";
import { inboxVerbs } from "./inbox.ts";

const background = z.object({ agents: z.number().int().min(0), tasks: z.number().int().min(0) });

export const controlRequest = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("popup.open"),
    params: z.object({ title: z.string(), command: z.array(z.string()).min(1), paneId: z.number().int().optional() }),
  }),
  z.object({
    method: z.literal("project.open"),
    params: z.union([
      z.object({ target: z.string().min(1), layout: z.string().min(1).optional(), args: z.record(z.string(), z.string()).default({}), focus: z.boolean().default(true).describe("Go to the workspace; false opens it and stays where you are") }),
      z.object({ repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/), layout: z.string().min(1).optional(), args: z.record(z.string(), z.string()).default({}), focus: z.boolean().default(true) }),
    ]),
  }),
  z.object({
    method: z.literal("claude.start"),
    params: z.object({
      target: z.string().min(1).describe("The project directory whose tab holds the Claude"),
      resume: z.string().min(1).optional().describe("A session to resume; a new conversation when left out"),
      prompt: z.string().min(1).optional().describe("The first message of a new conversation"),
      layout: z.string().min(1).optional().describe("The layout to open the project's tab with, when it isn't already open"),
      args: z.record(z.string(), z.string()).optional().describe("The layout's args, such as a PR number"),
    }),
  }),
  z.object({
    method: z.literal("agent.state"),
    params: z.object({ paneId: z.number().int(), state: z.enum(["working", "waiting", "done", "clear"]), detail: z.string().optional(), sessionId: z.string().min(1).optional(), reply: z.string().optional(), toast: z.enum(["brief", "none"]).optional(), answerNeeded: z.boolean().optional(), prompt: z.string().optional(), wakeup: z.boolean().optional(), turn: z.enum(["prompt", "end"]).optional(), background: background.optional() }),
  }),
  z.object({
    method: z.literal("pane.open"),
    params: z.object({
      command: z.array(z.string()).min(1),
      near: z.number().int().optional().describe("The pane to open beside; the focused pane when left out"),
      cwd: z.string().optional().describe("Directory to run the command in; the near pane's when left out"),
      placement: z.enum(["right", "below", "tab", "popup"]).default("right"),
      name: z.string().optional(),
      focus: z.boolean().default(true),
      width: z.number().min(10).max(100).optional().describe("Popup width, percent of the screen"),
      height: z.number().min(10).max(100).optional().describe("Popup height, percent of the screen"),
    }),
  }),
  z.object({
    method: z.literal("job.run"),
    params: z.object({ command: z.array(z.string()).min(1), near: z.number().int(), name: z.string().optional(), cwd: z.string().optional(), env: z.record(z.string(), z.string()).optional(), awaited: z.boolean().optional() }),
  }),
  z.object({ method: z.literal("job.status"), params: z.object({ jobId: z.number().int() }) }),
  z.object({ method: z.literal("job.find"), params: z.object({ near: z.number().int(), name: z.string().min(1) }) }),
  z.object({ method: z.literal("job.stop"), params: z.object({ jobId: z.number().int() }) }),
  z.object({ method: z.literal("job.restart"), params: z.object({ jobId: z.number().int() }) }),
  z.object({ method: z.literal("agent.session"), params: z.object({ paneId: z.number().int(), sessionId: z.string().min(1) }) }),
  z.object({ method: z.literal("claude.sessions") }),
  z.object({ method: z.literal("agent.activity"), params: z.object({ paneId: z.number().int(), text: z.string() }) }),
  z.object({ method: z.literal("agent.background"), params: background.extend({ paneId: z.number().int() }) }),
  z.object({ method: z.literal("agent.mode"), params: z.object({ paneId: z.number().int(), mode: z.string() }) }),
  z.object({ method: z.literal("agent.command"), params: z.object({ paneId: z.number().int(), command: z.string(), background: z.boolean() }) }),
  z.object({ method: z.literal("pane.focus"), params: z.object({ paneId: z.number().int(), closing: z.number().int().optional(), onlyJob: z.boolean().optional() }) }),
  z.object({ method: z.literal("tab.focus"), params: z.object({ tabId: z.number().int() }) }),
  z.object({ method: z.literal("workspace.list"), params: z.object({}).default({}) }),
  z.object({
    method: z.literal("claude.new"),
    params: z.object({
      target: z.string().min(1).describe("The directory or project to work in"),
      prompt: z.string().min(1).max(8000).describe("The new Claude's first message"),
      labels: z.record(z.string(), z.string()).optional().describe("Labels for the new workspace, such as a strand for ponpoko"),
      name: z.string().min(1).max(120).optional().describe("The workspace's name; defaults to its layout's"),
      focus: z.boolean().default(true).describe("Go to the new workspace; false opens it and stays where you are"),
    }),
  }),
  z.object({ method: z.literal("workspace.open"), params: z.object({ id: z.string().min(1) }) }),
  z.object({
    method: z.literal("workspace.describe"),
    params: z.object({
      id: z.string().min(1),
      title: z.string().min(1).max(120).nullable().optional().describe("The title shown for the workspace, or null to go back to its name"),
      detail: z.string().min(1).max(200).nullable().optional().describe("A line about the workspace for the picker, or null to clear it"),
    }),
  }),
  z.object({ method: z.literal("pane.zoom"), params: z.object({ paneId: z.number().int(), zoomed: z.boolean() }) }),
  z.object({ method: z.literal("claude.register"), params: z.object({ paneId: z.number().int(), socket: z.string().min(1).nullable(), dormant: z.boolean().optional() }) }),
  z.object({
    method: z.literal("claude.compose"),
    params: z.object({ paneId: z.number().int(), context: z.object({ text: z.string().min(1), label: z.string().min(1) }).optional() }),
  }),
  z.object({ method: z.literal("inbox.open"), params: z.object({ id: z.string().min(1) }) }),
  z.object({ method: z.literal("inbox.handle"), params: z.object({ id: z.string().min(1), verb: z.enum(inboxVerbs), text: z.string().optional() }) }),
  z.object({ method: z.literal("agent.prompt"), params: z.object({ paneId: z.number().int(), text: z.string().min(1), inbox: z.string().min(1).optional() }) }),
  z.object({ method: z.literal("popup.hide"), params: z.object({ paneId: z.number().int() }) }),
  z.object({ method: z.literal("job.hide"), params: z.object({ jobId: z.number().int() }) }),
  z.object({ method: z.literal("job.dock"), params: z.object({ jobId: z.number().int(), text: z.string().max(200).nullable() }) }),
  z.object({ method: z.literal("script.tray"), params: z.object({ paneId: z.number().int(), text: z.string().max(200).nullable() }) }),
  z.object({ method: z.literal("script.toast"), params: z.object({ paneId: z.number().int(), text: z.string().max(200) }) }),
  z.object({ method: z.literal("script.state"), params: z.object({ paneId: z.number().int() }) }),
  z.object({
    method: z.literal("tab.badge"),
    params: z.object({
      tabId: z.number().int(),
      owner: z.string().min(1).max(32).refine((owner) => owner !== "komux", "komux is komux's own badge owner"),
      text: z.string().min(1).max(8).nullable().describe("Badge text, or null to clear it"),
      color: z.string().regex(/^(text|muted|accent|ok|warning|error|#[0-9a-fA-F]{6})$/).optional(),
    }),
  }),
  z.object({ method: z.literal("session.info") }),
  z.object({ method: z.literal("session.quit") }),
]);

export type ControlRequest = z.infer<typeof controlRequest>;
export type QuietToast = NonNullable<Extract<ControlRequest, { method: "agent.state" }>["params"]["toast"]>;
export type TurnMark = NonNullable<Extract<ControlRequest, { method: "agent.state" }>["params"]["turn"]>;
export type ControlResponse = { ok: true; result?: unknown } | { ok: false; error: string; unknownMethod?: true };

const knownMethods: ReadonlySet<string> = new Set(controlRequest.options.map((option) => option.shape.method.value));

export function isUnknownMethod(response: ControlResponse): boolean {
  return !response.ok && (response.unknownMethod === true || response.error.includes("Invalid discriminator"));
}
export type ControlHandler = (request: ControlRequest) => ControlResponse | Promise<ControlResponse>;

export class ControlError extends Error {}

export function serveControl(path: string, handler: ControlHandler): { stop: () => void } {
  const buffers = new WeakMap<object, string>();
  const server = Bun.listen({
    unix: path,
    socket: {
      async data(socket, data) {
        const text = (buffers.get(socket) ?? "") + data.toString();
        const lines = text.split("\n");
        buffers.set(socket, lines.pop()!);
        for (const line of lines) {
          if (line.trim() === "") continue;
          socket.write(`${JSON.stringify(await respond(line, handler))}\n`);
        }
      },
    },
  });
  return {
    stop: () => {
      server.stop(true);
      rmSync(path, { force: true });
    },
  };
}

export async function sendControl(path: string, request: ControlRequest, timeoutMs = 3000): Promise<ControlResponse> {
  return new Promise((resolve, reject) => {
    let received = "";
    const timer = setTimeout(() => reject(new ControlError(`komux did not answer on ${path}`)), timeoutMs);
    Bun.connect({
      unix: path,
      socket: {
        open(socket) {
          socket.write(`${JSON.stringify(request)}\n`);
        },
        data(socket, data) {
          received += data.toString();
          const newline = received.indexOf("\n");
          if (newline < 0) return;
          clearTimeout(timer);
          socket.end();
          resolve(JSON.parse(received.slice(0, newline)) as ControlResponse);
        },
        error(_socket, error) {
          clearTimeout(timer);
          reject(new ControlError(`could not reach komux on ${path}: ${error.message}`));
        },
      },
    }).catch((error: Error) => {
      clearTimeout(timer);
      reject(new ControlError(`could not reach komux on ${path}: ${error.message}`));
    });
  });
}

async function respond(line: string, handler: ControlHandler): Promise<ControlResponse> {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return { ok: false, error: "request is not valid JSON" };
  }
  const method = (json as { method?: unknown } | null)?.method;
  if (typeof method !== "string" || !knownMethods.has(method)) return { ok: false, error: `unknown method ${JSON.stringify(method ?? null)}`, unknownMethod: true };
  const parsed = controlRequest.safeParse(json);
  if (!parsed.success) return { ok: false, error: z.prettifyError(parsed.error) };
  try {
    return await handler(parsed.data);
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { startScript, stopScript } from "../script/run.ts";
import { ScriptStore } from "../script/store.ts";

const defaultWaitSeconds = 50;

const scriptDescription = `Run a TypeScript program in a sandbox inside the user's komux, as a job in your tab. Use it for UI a single form can't do: a live checklist or progress panel you update as you work, a multi-step wizard, a table the user picks rows from.

The sandbox can only draw komux things. It has no fetch, files, processes, modules or Node/Bun APIs; it sees the JSON \`input\` you pass and a \`komux\` object:
- komux.render(elements): the panel's content. Elements: {type:"text", text, style?}, {type:"markdown", text}, {type:"progress", value, max, label?}, {type:"list", id, items:[{value, text, mark?, detail?}]}, {type:"table", id?, columns, rows}, {type:"buttons", id, options}, {type:"divider"}.
- komux.show() / komux.hide(): pop the panel up over the tab, or tuck it away (Alt j toggles it too).
- komux.dock(text|null), komux.tray(text|null), komux.toast(text): a dock row, a chip by the tray, a brief toast.
- await komux.ask(form): a komux form (text, confirm, choice, number, note and markdown elements; no image or slides); resolves to {status, values}.
- await komux.state(): tab, pane and job names and agent and job states. No screen text.
- komux.onEvent(fn): {type:"select", id, value} when the user presses Enter on a list item, table row or button; {type:"key", key} for other keys.
- komux.onMessage(fn): messages you send with script_send.
- komux.reply(json): a reply you read with script_wait. komux.exit(json?): end the script.
- setTimeout, setInterval, clearTimeout, clearInterval, console.log (kept in a log).

Top-level await works; import does not. A script that throws, hogs the CPU or uses over 64 MB is stopped. It lives until it exits, is stopped, or its tab closes. \`komux script types\` prints full TypeScript declarations.`;

export function createServer(): McpServer {
  const server = new McpServer({ name: "komux", version: "0.1.0" });

  server.registerTool(
    "script_run",
    {
      title: "Run a komux script",
      description: scriptDescription,
      inputSchema: {
        source: z.string().describe("The TypeScript program"),
        input: z.unknown().optional().describe("JSON the script reads as the global `input`"),
        name: z.string().optional().describe("Shown on the job chip, dock row, panel title and toasts; keep it to about 16 characters"),
        show: z.boolean().default(false).describe("Pop the panel up over the tab straight away"),
        dock: z.boolean().default(false).describe("Give the script a dock row from the start"),
        wait_seconds: z.number().min(0).max(600).default(0).describe("How long to wait for the script's first replies or its end"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ source, input, name, show, dock, wait_seconds }) => {
      const scripts = new ScriptStore();
      const meta = await startScript(scripts, source, input ?? null, { name, show, dock });
      return reply({ ...(await scripts.wait(meta.id, wait_seconds * 1000)) });
    },
  );

  server.registerTool(
    "script_send",
    {
      title: "Send a running script a message",
      description: "Deliver a JSON message to a running script's komux.onMessage handler.",
      inputSchema: { id: z.string(), message: z.unknown() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ id, message }) => {
      new ScriptStore().send(id, message ?? null);
      return reply({ id, sent: true });
    },
  );

  server.registerTool(
    "script_wait",
    {
      title: "Read a script's replies",
      description: "Return the script's status and any replies not read yet, waiting up to timeout_seconds for one when there are none. Status is starting, running, exited (with value), error (with error), stopped, or lost.",
      inputSchema: { id: z.string(), timeout_seconds: z.number().min(0).max(600).default(defaultWaitSeconds) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ id, timeout_seconds }) => reply({ ...(await new ScriptStore().wait(id, timeout_seconds * 1000)) }),
  );

  server.registerTool(
    "script_stop",
    {
      title: "Stop a script",
      description: "End a running script and close its panel.",
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const scripts = new ScriptStore();
      await stopScript(scripts, id);
      return reply({ ...scripts.take(id) });
    },
  );

  return server;
}

export async function serveStdio(): Promise<void> {
  await createServer().connect(new StdioServerTransport());
}

function reply(payload: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload };
}

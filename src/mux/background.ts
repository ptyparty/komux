export type Background = { agents: number; tasks: number };

const agentKinds = new Set(["subagent", "local_agent", "teammate", "in_process_teammate", "cloud session", "remote_agent"]);
const taskKinds = new Set(["shell", "local_bash", "workflow", "local_workflow", "MCP task", "mcp_task"]);

const inFlight = new Set(["running", "pending"]);

export function countBackground(tasks: unknown): Background | undefined {
  if (!Array.isArray(tasks)) return undefined;
  const counts: Background = { agents: 0, tasks: 0 };
  for (const task of tasks) {
    if (!task || typeof task !== "object") continue;
    const { type, task_type, ambient, subagent_type, status } = task as Record<string, unknown>;
    const kind = typeof type === "string" ? type : task_type;
    if (ambient === true || typeof kind !== "string" || subagent_type === "main-session") continue;
    if (status !== undefined && !inFlight.has(String(status))) continue;
    if (agentKinds.has(kind)) counts.agents++;
    else if (taskKinds.has(kind)) counts.tasks++;
  }
  return counts;
}

export function hasBackground(background: Background | undefined): background is Background {
  return background !== undefined && background.agents + background.tasks > 0;
}

export function sameBackground(a: Background | undefined, b: Background | undefined): boolean {
  return (a?.agents ?? 0) === (b?.agents ?? 0) && (a?.tasks ?? 0) === (b?.tasks ?? 0);
}

export function backgroundReporter(send: (background: Background) => Promise<boolean>, retryMs = 2000): (background: Background | undefined) => void {
  let sent: Background | undefined;
  let wanted: Background | undefined;
  let sending = false;
  let retry: Timer | undefined;
  const flush = async (): Promise<void> => {
    if (sending || sameBackground(wanted, sent)) return;
    sending = true;
    clearTimeout(retry);
    const target = { agents: wanted?.agents ?? 0, tasks: wanted?.tasks ?? 0 };
    const delivered = await send(target).catch(() => false);
    sending = false;
    if (delivered) sent = target;
    if (sameBackground(wanted, sent)) return;
    if (delivered) void flush();
    else {
      retry = setTimeout(() => void flush(), retryMs);
      retry.unref();
    }
  };
  return (background) => {
    wanted = background;
    void flush();
  };
}

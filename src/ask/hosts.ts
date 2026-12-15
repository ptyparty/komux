import { ControlError, sendControl } from "../mux/control.ts";

export class HostLaunchError extends Error {}

export function selfCommand(): string[] {
  const compiled = Bun.main.startsWith("/$bunfs/") || Bun.main.startsWith("B:\\~BUN\\");
  return compiled ? [process.execPath] : [process.execPath, Bun.main];
}

export function formCommand(askId: string, asksDir: string): string[] {
  return [...selfCommand(), "form", "--ask", askId, "--asks-dir", asksDir];
}

export async function launchForm(askId: string, title: string, asksDir: string): Promise<void> {
  await openKomuxPopup(formCommand(askId, asksDir), title);
}

export function shellQuote(args: string[]): string {
  return args.map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`)).join(" ");
}

export function shellWords(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!;
    if (char === "'") {
      const end = command.indexOf("'", index + 1);
      word += command.slice(index + 1, end < 0 ? undefined : end);
      index = end < 0 ? command.length : end;
      started = true;
    } else if (char === '"') {
      let end = index + 1;
      for (; end < command.length && command[end] !== '"'; end++) {
        if (command[end] === "\\") end++;
        word += command[end] ?? "";
      }
      index = end;
      started = true;
    } else if (char === "\\") {
      word += command[++index] ?? "";
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

async function openKomuxPopup(command: string[], title: string): Promise<void> {
  const socket = process.env.KOMUX_SOCKET;
  if (!socket) throw new HostLaunchError("KOMUX_SOCKET is not set; run this from a komux pane");
  try {
    const paneId = process.env.KOMUX_PANE_ID === undefined ? undefined : Number(process.env.KOMUX_PANE_ID);
    const response = await sendControl(socket, { method: "popup.open", params: { title, command, paneId } });
    if (!response.ok) throw new HostLaunchError(`komux refused the popup: ${response.error}`);
  } catch (error) {
    if (error instanceof ControlError) throw new HostLaunchError(error.message);
    throw error;
  }
}

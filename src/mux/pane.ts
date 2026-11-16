import { BoxRenderable, EmbeddedTerminalRenderable, TextRenderable, type CliRenderer, type MouseEvent, type StyledText } from "@opentui/core";
import { homedir } from "node:os";
import { basename } from "node:path";
import { processCwd } from "./process-cwd.ts";
import { GraphicsScanner, type GraphicsCommand } from "./graphics.ts";
import type { PaneId } from "./layout.ts";
import { Pty, type ReadScheduler } from "./pty.ts";
import { stripeChars, theme } from "./theme.ts";
import { wordAt } from "./words.ts";

export type CommandEvent = { kind: "started"; program?: string; commandLine?: string } | { kind: "finished"; code: number };

export type PaneEvents = {
  onExit: (id: PaneId) => void;
  onHeld: (id: PaneId) => void;
  onClick: (id: PaneId) => void;
  onCommand?: (id: PaneId, event: CommandEvent) => void;
  onClipboard?: (id: PaneId, text: string) => void;
  onGraphics?: (id: PaneId, command: GraphicsCommand) => void;
  onFinished?: (id: PaneId, code: number | null) => void;
  onOutput?: (id: PaneId, data: Uint8Array) => void;
  onTitle?: (id: PaneId) => void;
};

export type PaneChrome = { kind: "strip"; header: StyledText; background: string } | { kind: "bare" } | { kind: "card"; color: string; header?: StyledText };

export type PaneOptions = {
  cwd?: string;
  command?: string[];
  env?: Record<string, string>;
  holdOnExit?: boolean;
  holdOnFailure?: boolean;
  frameless?: boolean;
  job?: boolean;
  scrollbackBytes?: number;
};

const resetTerminal = "\x1bc";
const fishIntegration = new URL("../shell/komux.fish", import.meta.url).pathname;
const commandMark = /\x1b\]133;([CD])(?:;([^\x07\x1b]*))?(?:\x07|\x1b\\)/g;
const markTailLength = 1024;
const clipboardWrite = /\x1b\]52;[^;\x07\x1b]*;([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)/g;
const clipboardStart = "\x1b]52;";
const clipboardPending = /\x1b\]52;[^;\x07\x1b]*(?:;[A-Za-z0-9+/=]*\x1b?)?$/;
const clipboardTailLength = 1024 * 1024;
const doubleClickMs = 400;
const titleSet = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const titleStart = "\x1b]";
const titleTailLength = 1024;
const privateModeSet = /\x1b\[\?([\d;]*)h/g;
const unfinishedModeSet = /^\x1b(?:\[(?:\?[\d;]*)?)?$/;

export class Pane {
  readonly frame: BoxRenderable;
  private readonly view: EmbeddedTerminalRenderable;
  private readonly headerRow: BoxRenderable;
  private readonly header: TextRenderable;
  private pty: Pty;
  private size = { cols: 80, rows: 24 };
  private exitCode: number | null | undefined;
  private command: string[] | undefined;
  private markTail = "";
  private readonly clipboard = new ClipboardScanner();
  private readonly graphics = new GraphicsScanner();
  private readonly focusMode = new FocusModeScanner();
  private readonly titles = new TitleScanner();
  private program: string | undefined;
  private programTitle: string | undefined;
  private background: string = theme.background;
  private lastClick = { at: 0, x: -1, y: -1 };

  constructor(
    private readonly renderer: CliRenderer,
    readonly id: PaneId,
    private readonly options: PaneOptions,
    private readonly scheduler: ReadScheduler,
    private readonly events: PaneEvents,
  ) {
    this.view = new EmbeddedTerminalRenderable(renderer, {
      width: "100%",
      flexGrow: 1,
      flexBasis: 0,
      minHeight: 0,
      selectable: true,
      maxScrollback: options.scrollbackBytes,
      onMouseDown: (event) => this.clicked(event),
      onData: (data) => this.pty.write(data),
      onTerminalResize: (cols, rows) => {
        this.size = { cols, rows };
        this.syncSize();
      },
    });
    this.frame = new BoxRenderable(renderer, {
      customBorderChars: stripeChars,
      backgroundColor: theme.background,
      flexDirection: "column",
      width: "100%",
      height: "100%",
      overflow: "hidden",
      onMouseDown: () => events.onClick(id),
    });
    this.headerRow = new BoxRenderable(renderer, { height: 1, flexShrink: 0, visible: false });
    this.header = new TextRenderable(renderer, { flexGrow: 1, wrapMode: "none" });
    this.headerRow.add(this.header);
    this.frame.add(this.headerRow);
    this.frame.add(this.view);
    this.view.write(defaultBackground(this.background));
    this.pty = this.start(options.command);
    this.syncSize();
  }

  owns(renderable: unknown): boolean {
    return renderable === this.view;
  }

  get code(): number | null | undefined {
    return this.exitCode;
  }

  get exited(): boolean {
    return this.exitCode !== undefined;
  }

  cwd(): string | undefined {
    return processCwd(this.pty.child.pid) ?? this.options.cwd;
  }

  get name(): string {
    return basename(this.program ?? this.command?.[0] ?? shellCommand()[0]!);
  }

  get title(): string {
    return this.programTitle ?? this.directoryLabel();
  }

  get frameless(): boolean {
    return this.options.frameless ?? false;
  }

  show(chrome: PaneChrome, focused: boolean): void {
    const card = chrome.kind === "card";
    const header = chrome.kind === "strip" ? chrome.header : chrome.kind === "card" ? chrome.header : undefined;
    this.frame.border = card ? ["left"] : false;
    if (card) this.frame.borderColor = chrome.color;
    this.frame.backgroundColor = card ? theme.raised : theme.background;
    this.paint(card ? theme.raised : theme.background);
    this.frame.paddingLeft = card && header ? 1 : 0;
    this.headerRow.visible = header !== undefined;
    if (header) {
      this.header.content = header;
      this.headerRow.backgroundColor = chrome.kind === "strip" ? chrome.background : theme.raised;
    }
    if (focused) {
      this.view.focus();
      this.scheduler.setPriority(this.pty);
    } else {
      this.view.blur();
    }
  }

  syncSize(): void {
    const { cols, rows } = this.size;
    const resolution = this.renderer.resolution;
    if (!resolution || this.renderer.width === 0 || this.renderer.height === 0) return this.pty.resize(cols, rows);
    const cellWidth = resolution.width / this.renderer.width;
    const cellHeight = resolution.height / this.renderer.height;
    this.pty.resize(cols, rows, Math.round(cols * cellWidth), Math.round(rows * cellHeight));
  }

  rerun(): void {
    this.restartWith(this.options.command);
  }

  replaceWithShell(): void {
    this.restartWith(undefined);
  }

  settle(): void {
    this.options.job = false;
  }

  type(data: string): void {
    this.pty.write(data);
  }

  kill(): void {
    this.pty.child.kill();
  }

  redraw(): void {
    this.pty.redraw();
  }

  stop(): void {
    this.pty.stop();
  }

  destroy(): void {
    this.pty.kill();
    this.frame.destroyRecursively();
  }

  private restartWith(command: string[] | undefined): void {
    this.exitCode = undefined;
    this.program = undefined;
    this.programTitle = undefined;
    this.view.write(resetTerminal + defaultBackground(this.background));
    this.pty = this.start(command);
    this.syncSize();
  }

  private paint(background: string): void {
    if (background === this.background) return;
    this.background = background;
    this.view.write(defaultBackground(background));
  }

  private start(command: string[] | undefined): Pty {
    this.command = command;
    const pty: Pty = new Pty({
      command: command ?? shellCommand(),
      cols: this.size.cols,
      rows: this.size.rows,
      cwd: this.options.cwd ?? process.cwd(),
      scheduler: this.scheduler,
      onData: (data) => {
        this.view.write(data);
        if (this.focusMode.scan(data)) this.pty.write(this.view.focused ? "\x1b[I" : "\x1b[O");
        this.events.onOutput?.(this.id, data);
        this.scanCommandMarks(data);
        const title = this.titles.scan(data);
        if (title !== undefined && title !== this.programTitle) {
          this.programTitle = title === "" ? undefined : title;
          this.events.onTitle?.(this.id);
        }
        for (const text of this.clipboard.scan(data)) this.events.onClipboard?.(this.id, text);
        if (this.events.onGraphics) for (const command of this.graphics.scan(data)) this.events.onGraphics(this.id, command);
      },
      onExit: () => this.childExited(pty, command !== undefined),
      env: { ...paneEnvironment(this.id), ...this.options.env },
    });
    return pty;
  }

  private childExited(pty: Pty, ranCommand: boolean): void {
    if (pty !== this.pty) return;
    if (this.options.holdOnFailure) return this.holdIfFailed(pty);
    if (!ranCommand || !this.options.holdOnExit) return this.events.onExit(this.id);
    this.exitCode = null;
    this.events.onHeld(this.id);
    pty.child.exited.then((code) => {
      if (pty !== this.pty) return;
      this.exitCode = code;
      const status = code === null ? "Exited" : `Exited with code ${code}`;
      const keys = this.options.job ? "Enter re-run · p pane · x close · Esc hide" : "Enter re-run · Esc shell · Ctrl+c close";
      this.view.write(`\r\n\x1b[0m\x1b[2m[${status} · ${keys}]\x1b[0m`);
      this.events.onFinished?.(this.id, code);
      this.events.onHeld(this.id);
    });
  }

  private holdIfFailed(pty: Pty): void {
    pty.child.exited.then((code) => {
      if (pty !== this.pty) return;
      if (code === 0) return this.events.onExit(this.id);
      this.exitCode = code;
      const status = code === null ? "Exited" : `Exited with code ${code}`;
      this.view.write(`\r\n\x1b[0m\x1b[2m[${status} · press any key to close]\x1b[0m`);
      this.events.onHeld(this.id);
    });
  }

  private clicked(event: MouseEvent): void {
    if (event.button !== 0) return;
    const now = performance.now();
    const double = now - this.lastClick.at < doubleClickMs && event.x === this.lastClick.x && event.y === this.lastClick.y;
    this.lastClick = double ? { at: 0, x: -1, y: -1 } : { at: now, x: event.x, y: event.y };
    if (!double || !this.view.shouldStartSelection(event.x, event.y)) return;
    const bounds = wordAt(this.view.screen().lines[event.y - this.view.screenY] ?? "", event.x - this.view.screenX);
    if (!bounds) return;
    this.renderer.startSelection(this.view, this.view.screenX + bounds.start, event.y);
    this.renderer.updateSelection(this.view, this.view.screenX + bounds.end, event.y);
  }

  private scanCommandMarks(data: Uint8Array): void {
    const text = this.markTail + Buffer.from(data).toString("latin1");
    for (const match of text.matchAll(commandMark)) {
      if (match.index! + match[0].length <= this.markTail.length) continue;
      const started = match[1] === "C";
      this.program = started ? programOf(match[2]) : undefined;
      this.events.onCommand?.(this.id, started ? { kind: "started", program: this.program, commandLine: commandLineOf(match[2]) } : { kind: "finished", code: Number(match[2] ?? 0) });
    }
    this.markTail = text.slice(-markTailLength);
  }

  private directoryLabel(): string {
    const cwd = this.cwd();
    if (!cwd) return `Pane #${this.id}`;
    return cwd === homedir() ? "~" : basename(cwd);
  }
}

export class FocusModeScanner {
  private tail = "";

  scan(data: Uint8Array): boolean {
    const text = this.tail + Buffer.from(data).toString("latin1");
    let enabled = false;
    let scanned = 0;
    for (const match of text.matchAll(privateModeSet)) {
      scanned = match.index! + match[0].length;
      if (match[1]!.split(";").includes("1004")) enabled = true;
    }
    const pending = text.lastIndexOf("\x1b");
    this.tail = pending >= scanned && unfinishedModeSet.test(text.slice(pending)) ? text.slice(pending) : "";
    return enabled;
  }
}

export class TitleScanner {
  private tail = "";

  scan(data: Uint8Array): string | undefined {
    const text = this.tail + Buffer.from(data).toString("latin1");
    let title: string | undefined;
    let scanned = 0;
    for (const match of text.matchAll(titleSet)) {
      scanned = match.index! + match[0].length;
      title = Buffer.from(match[1]!, "latin1").toString("utf8");
    }
    const pending = text.lastIndexOf(titleStart);
    const unfinished = pending >= scanned && text.length - pending <= titleTailLength && /^\x1b\](?:[02](?:;[^\x07\x1b]*\x1b?)?)?$/.test(text.slice(pending));
    this.tail = unfinished ? text.slice(pending) : text.endsWith("\x1b") ? "\x1b" : "";
    return title;
  }
}

export class ClipboardScanner {
  private tail = "";

  scan(data: Uint8Array): string[] {
    const text = this.tail + Buffer.from(data).toString("latin1");
    const writes: string[] = [];
    let scanned = 0;
    for (const match of text.matchAll(clipboardWrite)) {
      scanned = match.index! + match[0].length;
      const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
      if (decoded !== "") writes.push(decoded);
    }
    const pending = text.lastIndexOf(clipboardStart);
    const unfinished = pending >= scanned && text.length - pending <= clipboardTailLength && clipboardPending.test(text.slice(pending));
    this.tail = unfinished ? text.slice(pending) : text.slice(Math.max(scanned, text.length - clipboardStart.length + 1));
    return writes;
  }
}

export function programOf(params: string | undefined): string | undefined {
  const commandLine = commandLineOf(params);
  if (commandLine === undefined) return undefined;
  const word = commandLine.trim().split(/\s+/).find((token) => !/^\w+=/.test(token));
  return word ? basename(word) : undefined;
}

export function commandLineOf(params: string | undefined): string | undefined {
  const encoded = params?.match(/(?:^|;)cmdline_url=([^;]*)/)?.[1];
  if (encoded === undefined) return undefined;
  try {
    return decodeURIComponent(encoded).trim();
  } catch {
    return undefined;
  }
}

function defaultBackground(color: string): string {
  return `\x1b]11;${color}\x07`;
}

function shellCommand(): string[] {
  const shell = process.env.SHELL ?? "/bin/sh";
  return basename(shell) === "fish" ? [shell, "-C", `source ${fishIntegration}`] : [shell];
}

function paneEnvironment(id: PaneId): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", KOMUX: "1", KOMUX_PANE_ID: String(id) };
  for (const key of Object.keys(env)) if (key.startsWith("ZELLIJ") || key === "TMUX" || key === "TMUX_PANE") delete env[key];
  return env;
}

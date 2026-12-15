import { BoxRenderable, TextRenderable, bg, bold, fg, type CliRenderer } from "@opentui/core";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { styled, type Part } from "../ui/styled.ts";
import { card, theme } from "./theme.ts";
import { fit } from "./fit.ts";
import { looksLikePath } from "./projects.ts";
import type { Prompt, SwitchEntry } from "./workspace.ts";

export type EntryLook = { badge?: string; color?: string; detail?: string; aside?: string };

export class Launcher {
  private readonly box: BoxRenderable;
  private readonly title: TextRenderable;
  private readonly detail: TextRenderable;
  private readonly input: TextRenderable;
  private readonly matches: TextRenderable;
  private readonly marked: TextRenderable;
  private readonly footer: TextRenderable;
  private firstShown = 0;

  constructor(
    private readonly renderer: CliRenderer,
    private readonly look: (entry: SwitchEntry) => EntryLook,
  ) {
    this.box = new BoxRenderable(renderer, {
      position: "absolute",
      left: "20%",
      top: "15%",
      width: "60%",
      zIndex: 200,
      visible: false,
      ...card(theme.accent),
      flexDirection: "column",
      paddingLeft: 1,
      paddingRight: 1,
      paddingBottom: 1,
    });
    this.title = new TextRenderable(renderer, { height: 1, wrapMode: "none" });
    this.detail = new TextRenderable(renderer, { fg: theme.muted });
    this.input = new TextRenderable(renderer, {});
    this.matches = new TextRenderable(renderer, { marginTop: 1, wrapMode: "none" });
    this.marked = new TextRenderable(renderer, { marginTop: 1, wrapMode: "none" });
    this.footer = new TextRenderable(renderer, { fg: theme.muted, marginTop: 1 });
    for (const child of [this.title, this.detail, this.input, this.matches, this.marked, this.footer]) this.box.add(child);
    renderer.root.add(this.box);
  }

  render(prompt: Prompt | undefined): void {
    this.box.visible = prompt !== undefined;
    if (!prompt) {
      this.firstShown = 0;
      return;
    }
    const width = Math.max(Math.floor(this.renderer.width * 0.6) - 3, 20);
    const switching = prompt.kind === "switch" || prompt.kind === "questions" || prompt.kind === "start-jobs";
    const starting = prompt.kind === "start-jobs";
    const asking = prompt.kind === "questions";
    this.title.content = styled([
      bold(fg(theme.text)(prompt.title)),
      ...(switching && prompt.detail ? [fg(theme.muted)(prompt.detail.padStart(Math.max(width - Bun.stringWidth(prompt.title), 0)))] : []),
    ]);
    this.detail.visible = prompt.detail !== undefined && !switching;
    this.input.marginTop = switching ? 1 : 0;
    this.detail.content = prompt.detail ?? "";
    this.input.content = styled([bold(fg(theme.accent)("› ")), fg(theme.text)(prompt.text), bg(theme.text)(" ")]);
    const marked = prompt.marked ?? [];
    const markedRows = marked.length > 0 ? marked.length + 2 : 0;
    const fixedRows = 2 + (this.detail.visible || switching ? 1 : 0) + 1 + 1 + markedRows + 2;
    const path = prompt.kind === "switch" && looksLikePath(prompt.text.trim());
    const shown = path ? [] : this.showMatches(prompt, Math.max(Math.floor((Math.floor(this.renderer.height * 0.75) - fixedRows - 2) / 2), 3));
    const matches = prompt.matches;
    this.matches.visible = matches !== undefined;
    const none = asking ? "Nothing matching is waiting" : "No matching workspaces or projects";
    const lines = path ? [fg(theme.accent)("+ "), fg(theme.text)(`new workspace at ${prompt.text.trim()}`)] : shown.length > 0 ? this.matchLines(prompt, shown, width) : [fg(theme.muted)(none)];
    if (matches) this.matches.content = styled(lines);
    this.marked.visible = marked.length > 0;
    if (marked.length > 0) this.marked.content = styled(this.markedLines(marked, width));
    const keys: [string, string][] = starting
      ? [
          ["⏎", marked.length > 0 ? `start ${marked.length}` : "start"],
          ["␣", "mark jobs"],
          ["Esc", "start none"],
        ]
      : asking && prompt.inbox
      ? [
          ["⏎", "open"],
          ["a", "answer"],
          ["m", "mark read"],
          ["l", "leave"],
          ["u", "unread"],
          ["e", "archive"],
          ["Esc", "close"],
        ]
      : asking
      ? [
          ["⏎", "go"],
          ["Alt 1–9", "pick"],
          ["Esc", "close"],
        ]
      : matches
      ? [
          ["⏎", marked.length > 0 ? `open ${marked.length}` : "go"],
          ["Alt 1–9", "pick"],
          ["␣", "mark"],
          ["^a", "another"],
          ["^x", "close"],
          ["^r", "rename"],
          ["^d", "delete"],
          ["Alt⏎", "no jobs"],
        ]
      : [
          ["Enter", "confirm"],
          ["Esc", "cancel"],
        ];
    const footerWidth = (shown: [string, string][]) => shown.reduce((total, [key, label], index) => total + (index > 0 ? 2 : 0) + Bun.stringWidth(`${key} ${label}`), 0);
    while (keys.length > 2 && footerWidth(keys) > width) keys.splice(keys.length - 1, 1);
    this.footer.content = styled(keys.flatMap(([key, label], index) => [...(index > 0 ? ["  "] : []), fg(theme.text)(key), fg(theme.muted)(` ${label}`)]));
    const matchRows = matches ? Math.max(lines.filter((part) => part === "\n").length + 1, 1) + 1 : 0;
    this.box.height = 2 + (this.detail.visible || switching ? 1 : 0) + 1 + matchRows + markedRows + 2;
  }

  private matchLines(prompt: Prompt, shown: SwitchEntry[], width: number): Part[] {
    const group = (entry: SwitchEntry) => (entry.current ? "current" : entry.kind === "tab" ? "running" : entry.kind === "closed" ? "not running" : "new workspace");
    const grouped = prompt.kind === "switch";
    const all = prompt.matches ?? shown;
    return shown.flatMap((match, index) => {
      const absolute = this.firstShown + index;
      const before = absolute > 0 ? group(all[absolute - 1]!) : undefined;
      const heading = grouped && group(match) !== before && (before !== undefined || all.some((entry) => group(entry) !== group(match))) ? group(match) : undefined;
      const pickable = all.slice(0, absolute).filter((entry) => !entry.current).length;
      return [
        ...(index > 0 ? ["\n"] : []),
        ...(heading ? [fg(theme.faint)(`  ─ ${heading} ${"─".repeat(Math.max(width - heading.length - 7, 0))}`), "\n"] : []),
        ...this.entryRow(match, width, {
          selected: absolute === prompt.selected,
          marked: prompt.marked?.some((mark) => mark.name === match.name) ?? false,
          number: !match.current && pickable < 9 ? pickable + 1 : undefined,
        }),
      ];
    });
  }

  private markedLines(marked: SwitchEntry[], width: number): Part[] {
    return [fg(theme.muted)("To open"), ...marked.flatMap((entry) => ["\n", ...this.entryRow(entry, width, { selected: false, marked: true })])];
  }

  private entryRow(entry: SwitchEntry, width: number, state: { selected: boolean; marked: boolean; number?: number }): Part[] {
    const look = this.look(entry);
    const paint = (part: Part) => (state.selected ? bg(theme.selection)(part) : part);
    const lead = state.marked ? "✓ " : state.selected ? "▸ " : "  ";
    const number = state.number === undefined ? "   " : `${String(state.number).padStart(2)} `;
    const aside = look.aside ?? "";
    const badge = look.badge ? ` ${look.badge}` : "";
    const room = Math.max(width - Bun.stringWidth(lead + number + badge + aside) - 2, 8);
    const name = fit(entry.kind === "project" ? `+ ${entry.name}` : (entry.described?.title ?? entry.name), room);
    const gap = Math.max(width - Bun.stringWidth(lead + number + name + badge + aside), 1);
    const indent = " ".repeat(Bun.stringWidth(lead + number));
    const detail = fit(look.detail ?? (entry.kind === "project" ? shortenHome(dirname(entry.dir)) : shortenHome(entry.dir)), Math.max(width - indent.length, 8));
    return [
      paint(state.marked ? bold(fg(theme.accent)(lead)) : fg(theme.accent)(lead)),
      paint(fg(theme.muted)(number)),
      paint(state.selected ? bold(fg(theme.text)(name)) : fg(theme.text)(name)),
      paint(fg(look.color ?? theme.muted)(badge)),
      paint(fg(look.color ?? theme.faint)(`${" ".repeat(gap)}${aside}`)),
      "\n",
      paint(fg(theme.muted)(`${indent}${detail}${" ".repeat(Math.max(width - indent.length - Bun.stringWidth(detail), 0))}`)),
    ];
  }

  private showMatches(prompt: Prompt, rows: number): SwitchEntry[] {
    const matches = prompt.matches ?? [];
    let top = prompt.selected;
    while (top > 0 && matches[top - 1]!.current) top--;
    if (top < this.firstShown) this.firstShown = top;
    if (prompt.selected >= this.firstShown + rows) this.firstShown = prompt.selected - rows + 1;
    this.firstShown = Math.max(Math.min(this.firstShown, matches.length - rows), 0);
    return matches.slice(this.firstShown, this.firstShown + rows);
  }
}

function shortenHome(path: string): string {
  const home = homedir();
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

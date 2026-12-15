<p align="center"><img src="docs/komux.svg" alt="A blue glass terminal window split into panes, with fluffy grey koala ears on its top corners, shaded with a glass screen and a soft shadow" width="170"></p>

<h1 align="center">komux</h1>

A terminal multiplexer that agents can drive. Phase 1 is the agent forms layer: an agent asks the user questions, a form pops up in their terminal, and the answers come back as JSON. The form opens as a popup when the agent runs inside komux, or in a zellij floating pane or a tmux popup.

![komux running quoll, remax and a docked native Claude that asks a question through a popup](docs/komux.gif)

*A tab in the `ide` layout: quoll on the left, remax on the right, and native Claude docked below. Alt+c sends Claude a bug to fix. quoll follows the plan as Claude writes it, Claude asks how to round through a komux popup, and remax follows the edit when it lands. Then the dock shows Claude's reply, Alt+p opens it, and Alt+j opens the conversation. Waiting on the model is time-lapsed.*

## Setup

```bash
bun install
bun link                          # puts `komux` on PATH
claude mcp add komux -- komux mcp # gives Claude Code the script tools
komux setup --yes                 # adds komux's hooks, skill and rules to Claude Code's config
```

`komux setup` lists what komux adds to Claude Code's config and whether each part is there: the hooks below, the `komux-script` skill so agents know when and how to run scripts, and three rules. `komux-jobs` has Claude run long commands as komux jobs with short names, `komux-replies` lets it quiet replies that need nothing from you, and `komux-workspaces` has it hand separate work to a fresh Claude in a workspace of its own, which you can open and talk to, rather than a hidden subagent. `--yes` sets up whatever is missing, `--pick` lets you choose in a form, and `--remove` takes it all out again. The skill and rules are links into this checkout, so they follow it as you update it. Anything else already there under the same name is moved to `~/.claude/komux-backup/` and put back by `--remove`; `komux claude`'s offer only adds what is missing, and leaves moving things aside to `komux setup`. `komux claude` offers the same when it starts inside komux.

The `script_*` tools are marked read-only, so Claude Code can use them in plan mode without asking permission. Scripts can only change what komux shows, so they count as read-only too.

### macOS support

komux runs on macOS, but it needs `setsid`, which is available in the util-linux package. Homebrew installs util-linux keg-only (off your PATH), so link just `setsid` to minimize impact to your runtime:

```bash
brew install util-linux
mkdir -p ~/.local/bin   # or any directory on your PATH
ln -s "$(brew --prefix util-linux)/bin/setsid" ~/.local/bin/setsid
```

komux uses OSC52 escape sequences to copy to clipboard. The terminal application bundled with macOS does not support OSC52 sequences. Run with a modern terminal emulator instead to resolve, e.g.:

```bash
brew install iterm2
```

## Usage

```bash
komux form examples/deploy.json                   # try a form in this terminal
komux ask examples/deploy.json --wait             # pop it up for the user and wait
komux ask spec.json                               # pop it up and return an id
komux wait <id> --timeout 50                      # collect the answer later
komux open <id>                                   # show a pending ask's form, e.g. one asked with no host
komux pending                                     # list unanswered asks
komux schema                                      # JSON Schema for form specs
komux mcp                                         # MCP server on stdio
```

Run `komux --help` for every option, and `komux schema` for the form spec.

Agents no longer ask forms through komux: the `ask` and `wait` MCP tools and the `komux-ask` skill are gone. With ponpoko, an agent asks through ponpoko's `ask` tool, which takes the same form spec. The form waits in ponpoko's inbox, and komux draws it when you answer it from Alt q. Without ponpoko, agents ask in chat, and Claude's own questions and permission prompts still open as komux popups.

### Keys in a form

| Key | Action |
|-----|--------|
| Tab / Shift+Tab | next / previous field |
| ↑ ↓ | move through choice options; move between other fields; leave a multi-line box from its first or last line |
| ← → | Yes/No on a confirm (also `y`/`n`), adjust a number |
| Space | toggle a multi-choice option |
| Enter | next field (a new line in a multi-line box); submit when on the submit button |
| Ctrl+S | submit from anywhere |
| Esc / Ctrl+C | cancel; on Claude's permission, plan and question popups, Esc means later instead |

The bottom bar lists the keys that work in the focused field.

## Keys in komux

komux takes one key from the programs in its panes, **Ctrl Space**, plus a handful of Alt keys. Everything else, Ctrl+p, Ctrl+t, Ctrl+s, Ctrl+o and Ctrl+g included, goes to the program.

- **The leader:** Ctrl Space, then a letter. Pause for a moment, or click `^␣ keys` at the right of the bar, and a card above the bar lists every group and its keys, with a column for the focused program's own commands when it offers them. Esc closes it, and Ctrl Space twice sends a Ctrl Space to the program.
- **Modes:** `p` pane, `w` workspace, `j` jobs, `s` session and `i` tray each open a mode that lasts until Esc, so a stray key never drops you out of one. Its card stays above the bar while you're in it. One-shot keys such as `n` (new pane) run and return to normal.
- **Every command by name:** `?` on the leader, or `/`, opens a palette of every komux command with its keys, filtered as you type; Enter runs one. `?` in a mode lists just that mode's commands. The focused program's commands are in the palette too, tagged with its name, and picking one types its keys into the pane.
- **Locking:** Ctrl Space `l` sends every key to the program until Ctrl Space `l` again.

| Without the leader | |
|---|---|
| Alt h / t / n / s | focus the pane left, up, down, right |
| Alt u | the workspace picker |
| Alt q | the questions waiting for you |
| Alt o / e | previous / next pane |
| Alt c, Alt C | message Claude, with what you're looking at |
| Alt 1–9, Alt x | open the toast with that number, dismiss the top toast |
| Alt g | in a reply you opened from its toast, go to its Claude |
| Alt r, Alt l, Alt U, Alt A | with a plugin's inbox, in an open reply: mark it read, leave it unanswered, mark it unread, archive it |
| Alt j | hide or reopen a job or question |
| Alt d | the shell drawer |
| Alt a | the next agent that needs you |

| After Ctrl Space | |
|---|---|
| Space or o | the workspace picker |
| a | the last workspace |
| ← ↓ ↑ →, n, x, f | focus, new pane, close pane, zoom |
| r, b | run a job, send this pane to the background |
| c, C, g | message Claude, about this, the next agent that needs you |
| d | detach |
| p, w, j, s, i | pane, workspace, jobs, session and tray modes |
| l | lock |
| ? or / | every command |

### Workspaces

The mode row shows the current workspace's title, as a plugin described it or else its tab name, with its badges. After it, `need you:` lists the other running workspaces with an agent waiting, finished or failed, or a question open. There are no tab numbers: you reach a workspace through the picker.

Alt u (or Ctrl Space Space, or Space in workspace mode) opens the workspace picker. It lists the workspace you're in at the top under "current", where it can't be picked (Esc takes you back to it), then the other workspaces that are running, most recently used first, then the ones that aren't, including the ones open when komux last quit. Each row shows the workspace's title, its Claude state and running jobs, and below it what's known about it: a description a plugin gave it, the latest Claude conversation in its directory, and the directory itself. Alt and `1`–`9` pick that row, and plain digits search, so a story number finds its workspace, and Enter goes there, reopening a workspace that isn't running.

Typing filters the workspaces by title, description and directory, and offers a new workspace for each matching project under `projects.roots` that doesn't have one yet. A path offers a new workspace there. Space marks several to open at once, and Alt+Enter opens them without their layout's jobs. Ctrl a opens another workspace like the chosen one, Ctrl x closes it (it stays in the list as not running), Ctrl r renames it, and Ctrl d deletes it once you type `yes`, closing it first if it's running.

When komux starts with no `startup` tabs and you have workspaces from before, it opens the picker as "Pick up a workspace". Picking one goes there instead of the fresh tab, which is then forgotten; Esc keeps the fresh tab.

**Waiting for you.** The tray always starts with `? N`, the number of things agents are waiting on you for in every running workspace: permission requests, plans, questions and komux forms that are still open, Claudes waiting for input, and Claude replies you haven't read (brief and silent replies don't count). Alt q, or a click on the chip, lists them oldest first with the workspace each is in and how long it has waited. Enter goes to that workspace and puts the question or reply on screen. Alt q and Alt u work while a question is showing.

**A plugin's inbox.** When a plugin supplies an `inbox`, as ponpoko's does, Alt q and the `? N` chip list its items, read or not, in place of komux's unread replies. `●` marks an unread item and `○` a read one still open. Enter opens a Claude's reply over the workspace you're in, which reads it, opens an item with a form as that form, and hands any other item to the plugin. A submitted form answers its item with the values, and **Not right now** leaves it in the inbox, marked in progress. Typing doesn't filter this list: **a** answers, **m** marks a report read, **l** leaves a question unanswered, **u** marks it unread and **e** archives it. In an open reply, **Ctrl s** sends your answer and **Alt r**, **Alt l**, **Alt U** and **Alt A** do the same as m, l, u and e. Toasts and the tab's `💬` stay komux's own.

Workspace mode, Ctrl Space w, works on the current workspace: `c` opens a new one in `defaultCwd`, or else the focused pane's directory, `x` closes it straight away (it stays in the picker; the only open workspace can't be closed), `r` renames it, `R` rebuilds it from its layout with a new Claude once you type `yes`, `d` deletes it once you type `yes`, and `a` goes back to the last one.

Every tab is kept as a workspace in `$XDG_STATE_HOME/komux/workspaces.json`, and stays there after it's closed. A closed tab reopens as you left it: its panes, each in its directory, and its labels. A Claude it ran picks up the conversation it last had. Its other jobs don't start on their own: komux asks whether to start its initial jobs (the layout's), all its jobs (including ones started by hand or by an agent that were still running when it was last saved, each in its own directory), or the ones you mark with Space. Esc starts none, and Ctrl Space j s starts the layout's jobs later. The workspaces komux opens at startup start all their jobs.

## How asks work

Each ask is stored as a directory under `$XDG_RUNTIME_DIR/komux/asks/<id>/`. Set `KOMUX_STATE_DIR` to store them somewhere else.

- **Files:** `spec.json` holds the form, and `result.json` appears once the user submits or cancels. The first result written wins.
- **Lifecycle:** closing the form's pane records a cancel. Asks older than a day are deleted.
- **No daemon:** `ask`, `wait`, the MCP server, and the form process share state only through these files.

## Layout jobs

A layout in `~/.config/komux/config.ts` can list `jobs`: commands that start out of sight with the tab, like jobs from Ctrl Space r, and close with it. `dock: true` docks one from the start. `projects.layoutFor` picks a layout for a particular project, overriding `projects.layout`:

```ts
export default {
  projects: { layout: "ide", layoutFor: { dotfiles: "shell" } },
  layouts: {
    ide: {
      jobs: [{ command: ["komux", "claude", "--mode", "auto"], name: "claude", dock: true }],
      row: [{ command: ["hx", "."], focus: true }, {}],
    },
    shell: { row: [{}] },
  },
};
```

Every project opened with `ide` gets an editor, a shell, and a [native Claude](#native-claude-experimental) docked below them. Claude waits there without starting until Alt c in the tab picks a conversation, so opening a project costs nothing until you talk to it.

- **Named tabs:** `tabs: { home: { layout: "ide", cwd: "~/work" } }` defines a tab with its own layout and working directory. Named tabs appear in the workspace picker and work with `komux project`, so a closed one can be reopened.
- **Args:** a layout with `args: ["pr"]` is opened by `komux project --layout pr-review --arg pr=12`, which fills `{pr}` into its commands, job names, drawer, and tab `name`, along with `{project}`. `name: "{project} #{pr}"` gives each PR its own tab, so the same args switch back to it. Such a layout can't be a project's or named tab's default.
- **Labels:** `labels: { strand: "sc-{story}" }` tags the layout's tabs for other programs, such as ponpoko, which read them from the event stream. `{project}` and the args are filled in the same way.
- **Repos:** `komux project --repo ptyparty/komux` opens the clone under `projects.roots` whose path ends in `ptyparty/komux`.
- **Startup:** `startup: ["home"]` opens those named tabs when a session starts, instead of a plain tab.
- **Shared directory:** every pane and job in a tab gets `KOMUX_TAB_DIR`, a private directory for that tab, and `KOMUX_TAB_ID`, the tab's id in the event stream. A job can put its socket there for the tab's panes to find.
- **Without jobs:** Alt+Enter in the workspace picker opens a project without starting its layout's jobs. Ctrl Space j s starts them later.
- **Earlier configs:** layouts used to take `services`; rename them to `jobs`.

From inside a pane, `komux pane open [--right|--below|--tab] [--name NAME] [--no-focus] -- COMMAND...` opens a pane beside it in the same tab and prints the new pane's id. With `--popup` (and optionally `--width`/`--height` in percent), the command opens over the tab at once and takes the keys. The popup closes when the command exits successfully. After a failure it stays up until the next key, so the error can be read.

## The drawer

**Alt d** slides a shell up over the bottom of the tab, full width, above the mode row. Each tab has its own drawer, started in the focused pane's directory the first time it opens. Hiding it leaves the shell running, so Alt d brings it back with its scrollback.

- **Open means focused:** the drawer hides when focus leaves it, by Alt d, Alt t, Alt o/e, or a click on a pane above, and focus goes back to the pane you came from. Other focus keys do nothing while it is open. Pane mode works on it: **f** fills the screen with it, **x** closes it, **c** renames it.
- **Height:** pane mode **e** enters resize mode, where ↑/k/t make it taller and ↓/j/n shorter, from 20% to 80% of the screen.
- **Popups:** questions, jobs, and peeks open over the drawer and take the keys until they close, and the drawer is still open when they do.
- **Exits:** a shell that exits closes the drawer, and the next Alt d starts a new one.

A layout can put something other than a shell in its tabs' drawers. Like any layout pane, a command that exits is held until Enter re-runs it, Esc swaps in a shell, or Ctrl+c closes it:

```ts
layouts: {
  ide: { drawer: { command: ["lazygit"], name: "git", height: 50 }, row: [{}, {}] },
},
```

## Jobs

A job is a command that runs out of sight in a tab, in a terminal of its own. Press Ctrl Space j for jobs mode, which lists the tab's jobs:

- **n** prompts for a command and runs it as a job in the focused pane's directory.
- **b** sends the focused pane to the background while it is busy with a long command. Its shell keeps running, and the job is done when that command finishes. This needs the fish integration that also drives the `⏳` badges.
- **↑/↓** pick a job, **Enter** opens it over the tab, **h** hides it again, **r** re-runs it, **p** moves it into the layout as a pane, and **x** closes it, stopping it if it is still running.
- **d** docks the job, or undocks it. Docked jobs sit in a strip at the bottom of the tab, one row each: the job's name, then its last line of output, or for an agent its state and the first line of its last reply. Docking doesn't depend on whether the job is shown. Click a row to open the job.
- **s** starts the tab's layout jobs that aren't running, for example after opening a project without them or closing one.

The mode row lists the tab's jobs that aren't docked, just left of the tray, each with its state, such as `⏳ make  💥 build`. Click one to open it. When the row is short of room, names get shorter, then the jobs collapse to counts like `⏳2 💥1`. While a job runs, its tab shows `⏳`. A job that succeeds shows a toast for five seconds. A job that fails keeps its toast and puts `💥` on its tab until you open or dismiss it; Alt a, Alt and the toast's number, or a click on the toast opens it, and Alt x dismisses it. A finished job's popup takes Enter to re-run, p to move into the layout, x to close, and Esc to hide. While a job runs, keys go to it, so Ctrl+c stops it. **Alt j** hides the open job, running or not, and with no job open reopens the last one you opened in this tab. It never changes tabs. A job running an agent that Alt a opened for you hides by itself once you reply and the agent is back at work.

`komux job run [--name NAME] [--wait] -- COMMAND...` runs a job in the tab of the pane it is called from. With `--wait` it prints the job's output, without colours, as it runs and exits with the job's exit code. That lets an agent run builds and tests that you can watch too, for example with this line in a `CLAUDE.md`:

```
Run builds and test suites with `komux job run --wait -- <command>` so the user can follow them.
```

Without `--wait`, `komux job run` prints the job's id and returns at once, and the job keeps running. `komux job wait NAME --until PATTERN [--timeout DURATION]` then waits until a line of the job's output matches the regular expression PATTERN, and prints that line. A line printed before the wait started counts, and the wait says it was already there; with `--new`, only output printed after komux finds the job counts, which is what you want after restarting part of a running stack. It exits 1 with the job's last lines if the job ends first, and 124 if `--timeout` (such as `90s`, `9m` or `1h`) passes first; with no timeout it waits as long as it takes. An agent's Bash tool gives up after its own timeout, at most 600000ms, so agents pass `--timeout 9m` and set that Bash timeout. NAME is the name of a job in this tab, or `#ID` for any job by its id. `komux job stop NAME` stops a job and closes it, and `komux job restart NAME` stops it if it is running and runs its command again in the same job. An agent starts a stack and gets on with testing the moment it is up:

```
komux job run --name stack -- ./scripts/up
komux job wait stack --until 'Listening on' --timeout 9m
```

Closing a tab closes its jobs. A job's output is also written to `$KOMUX_TAB_DIR/jobs/<id>.log`.

## Scripts

Agents can run small TypeScript programs that draw in komux: a panel with text, markdown, progress bars, lists, tables and buttons, a dock row, a chip beside the tray, and toasts. A script can also ask a `komux ask` form, read tab, pane and job names and states, and swap JSON messages with the agent that started it. That covers UI a single form can't, such as a checklist the agent ticks off as it works or a table you pick rows from.

```
komux script run steps.ts --name migrate --show --input '{"steps":["schema","backfill"]}'
komux script send ID '{"done":1}'      # reaches komux.onMessage
komux script wait ID --timeout 50      # replies from komux.reply, then the exit value
komux script stop ID
komux script types                     # what a script can call
```

The MCP server offers the same as `script_run`, `script_send`, `script_wait` and `script_stop`, and the `komux-script` skill teaches agents to use them.

A script runs as a job in the tab it was started from, so jobs mode, Alt j and the job chips work on it. Its panel is the job's popup; ↑/↓ move between list items, table rows and buttons, and Enter selects one. It runs until it exits, is stopped, or its tab closes.

Scripts run in QuickJS compiled to WebAssembly, on a thread of their own. The sandbox has no `fetch`, file, process, module or Node/Bun APIs, only the `komux` calls above, and every value crosses into komux as plain JSON. Those calls reach only what komux shows: none of them can start a command, type into a pane, or prompt another agent, and forms from scripts can't show images, since those read files. A script is stopped when one step runs over 100 ms, when it stops responding for 2 s, when it uses 64 MB, or when it throws.

## Native Claude (experimental)

`komux claude [--resume ID|--continue] [-- CLAUDE_ARGS...]` runs a Claude Code session in the pane with komux drawing the conversation instead of Claude's own TUI. Claude's text renders as markdown as it streams, each tool call is one line that gets a ✓ or ✗ when it finishes, and a status line shows whether Claude is ready, working or waiting for you, with the model, cost and session id. Arguments after `--` go to `claude`, for example `-- --model sonnet --permission-mode acceptEdits`. `--prompt TEXT` starts a new conversation and sends TEXT as its first message, without showing the picker.

- **Enter** sends the message in the box at the bottom, **Alt+Enter** adds a newline, and messages sent while Claude works wait their turn.
- **/** lists Claude's slash commands, skills included, filtered as you type. ↑↓ pick one, **Tab** completes it so you can add arguments, **Enter** runs it, and **Esc** hides the list. `/exit` and `/quit` quit. `/clear` starts a new conversation in the same pane and mode, and `/resume` picks one to carry on; Esc in its picker goes back.
- **Esc** hides Claude's view, as it does other komux popups, and leaves Claude working. **Ctrl+c** interrupts Claude while it works.
- **PgUp/PgDn** or the mouse wheel scroll back through the conversation.
- **Ctrl+d** on an empty box quits and prints `claude --resume <id>`, so the conversation can carry on in Claude's TUI. A conversation can't be open in both at once.

Permission requests, plans to review and Claude's questions open as the same komux popups the hooks use, wherever you are in the tab, and the hooks keep the tab's `🧠` and `🚀` badges up to date. From any pane in the tab, **Alt+c** opens a box that sends a message to the tab's native Claude (the focused one, or else the first) without moving focus. Typing `/` there lists Claude's commands too, like the native view. **Alt+shift+c** opens the same box with what you're looking at attached: komux asks the focused pane's program for context, and the box shows a chip for each piece. Backspace in an empty box drops the last chip, and on send the context goes ahead of your message. quoll, remax and kowari answer; any other program gets the plain box, and the status line says so. Esc hides a box that holds a draft, and Alt c brings it back as you left it, while Esc on an empty box or Ctrl c throws it away. A hidden draft shows `✎ draft` on Claude's dock row, and the box shows the draft's age once it has sat a minute and warns when the conversation behind it has changed since it was written. Alt+shift+c while a draft waits adds the new context to it as another chip, so one message can carry context from several programs. A message that fails to send stays in the box. The draft lasts as long as its Claude pane and the komux server.

### Context from a pane

A program offers context by listening on `$KOMUX_TAB_DIR/context/$KOMUX_PANE_ID.sock` while it runs and removing it on exit. On Alt+shift+c, komux connects to the focused pane's socket and the two trade one JSON line at a time, on one connection that stays open while you pick.

| komux sends | Meaning |
|---|---|
| `{"context": 1}` | The user pressed the key |
| `{"cancel": true}` | The user pressed it again; leave pick mode |

| The program answers | Meaning |
|---|---|
| `{"picking": "Pick a block, Esc cancels"}` | Pick mode is on; komux shows the hint on its status line and waits |
| `{"attach": [{"label": "…", "text": "…"}]}` | The context; komux opens the box and closes the connection |
| `{"none": "Nothing selected"}` | No context; komux opens the plain box and shows the reason |
| `{"cancelled": true}` | The user left pick mode in the program; no box opens |

The first answer must come within a second, or komux opens the plain box; after `picking` it waits as long as it takes. Closing the connection at either end cancels. `text` is markdown that tells Claude where the context is, with a path it can open, then a quote. Send images and long output as file paths.

The same socket tells komux which keys the program takes, for the leader card and the command palette. When the card or the palette opens, komux sends `{"keys": 1}` and waits a moment for one line before closing the connection:

```json
{"keys":{"app":"remax","groups":[{"name":"Review","commands":[{"label":"accept hunk as reviewed","keys":"⏎","send":"\r"}]}]}}
```

`keys` is what the card and palette show, and `send` is what komux types into the pane to run the command. A command without `send` is listed but can't be run from komux. List only what works in the program's current state. A program that doesn't answer in time adds nothing.

`komux claude compose --from-stdin --label LABEL` still opens the box with stdin attached, for programs that predate the socket. It will go away.

Started without `--resume` or `--continue` in a directory with past conversations, `komux claude` first lists them in the pane: **New conversation** first, then the last few past ones with their age and last prompt, then conversations open in another komux pane and ones running in other terminals. Picking one open in a komux pane moves focus there instead of opening the conversation twice, and closes this pane unless it runs as a job. Esc quits. Run as a job, such as from a layout, it waits without starting Claude: its dock row reads `not started · Alt c to talk`. **Alt c** in that tab (or Enter in the job) shows the picker. After you pick, the job hides itself and the message box opens for your first message. Esc in the picker, or picking a conversation open in another pane, puts it back to waiting, so Alt c still works in that tab.

Add `komux` to `untrackedCommands` if the `⏳` badge on a pane running `komux claude` gets in the way.

## Scrollback

Each pane keeps 50 MB of history by default, roughly 70,000 lines at 80 columns and fewer in wider panes. Memory is only used as history fills. Set `scrollback` in the config to another number of megabytes.

## Tray

The right end of the mode bar holds the tray: by default a CPU and memory widget and a clock. Click a widget, or press Ctrl Space i, pick one with h/s, and press Enter, to open its popup. The system widget opens btop, htop, or top, whichever is installed first in that order.

```ts
export default {
  tray: [
    { widget: "system" },
    { name: "branch", command: ["git", "branch", "--show-current"], every: 5000 },
    { name: "uptime", render: () => `up ${Math.round(process.uptime())}s`, open: ["htop"] },
    { widget: "clock", format: "ddd D MMM HH:mm" },
  ],
};
```

- **Streaming widgets** (`{ name, stream: [...] }`) run one long-lived program and show the last line it printed, so the text changes the moment the program says so. A line is plain text, or JSON like `{"text": "● 2 yours", "color": "warning"}` to colour it (`text`, `muted`, `accent`, `ok`, `warning`, `error`, or `#rrggbb`). If the program exits, the widget shows `!` and komux starts it again five seconds later.
- **Command widgets** show the first line a program prints. They run every `every` milliseconds (10 seconds by default) and show `!` after a failure.
- **TypeScript widgets** call `render` every `every` milliseconds (1 second by default). It may return a promise.
- **Popups:** `open` is the command a widget's popup runs. Widgets without one open nothing.
- **Clock formats** use `dddd ddd YYYY MMM MM DD D HH mm ss`, on a 24 hour clock.

## Keys and plugins

Bind a key to a command, shown in a popup over the tab or opened in a new tab. A key komux already uses, such as Alt n, is refused with the name of what it does, so pick another.

```ts
export default {
  keys: [
    { key: "alt+m", popup: ["ponpoko", "deal"], width: 60, height: 40 },
    { key: "alt+shift+b", tab: ["btop"] },
  ],
};
```

Pressing a popup's key again while the popup is in front closes it. If the popup is open but behind another one, the key brings it back to the front. A popup brought back this way gets a `SIGWINCH`, even though its size hasn't changed, so a program that listens for it can redraw and reload what it shows.

A mode puts a group of keys behind one key on the leader. Ctrl Space and the mode's key show its card, and each key in it runs once and goes back to normal; Esc leaves without running anything. Modes are listed under More on the Ctrl Space card, and can't take a key the leader already uses.

```ts
export default {
  modes: [
    {
      key: "m",
      name: "ponpoko",
      about: "whose move",
      keys: [
        { key: "m", popup: ["ponpoko", "deal"], name: "your move" },
        { key: "o", popup: ["ponpoko"], name: "overview" },
      ],
    },
  ],
};
```

A plugin is a slice of config, a function returning `tray` widgets, `keys`, `modes` and `run` helpers, which komux adds after the config's own. A helper is a program komux runs for as long as the session lives, restarting it five seconds after it exits and stopping it when the session ends. It gets the same environment as a pane, plus `KOMUX_EVENTS_SOCKET`, the session's event stream. List plugins under `plugins`:

```ts
import ponpoko from "./plugins/ponpoko.ts";

export default {
  plugins: [ponpoko()],
};
```

Removing the line removes the plugin. Plugins can't use a key the config or another plugin already binds.

One plugin can also supply an `inbox`, which komux shows on Alt q in place of its own unread replies:

- `stream`: a program komux runs for the session's life, as with a helper. Each time the inbox changes it prints the whole of it on one line, as `{"items": [...]}`. Each item has an `id`, a one-line `title`, `at` in milliseconds, `read`, `answerNeeded`, and optionally `session` (the Claude's session id, so komux knows its pane), `detail` (shown under the title), `text` (the reply to show) and `form` (a form spec, as `komux schema` describes, which komux draws when the item is opened). While the program isn't running, komux falls back to its own replies.
- `handle`: komux runs it with the item's id and a verb appended (`read`, `unread`, `done`, `declined`, `progress` or `archive`), plus `--text TEXT` for an answer typed in the reply view. A submitted form is `done` with the form's result as JSON in `--text`, and **Not right now** is `progress` with its result.
- `open`: optional; komux runs it with the item's id appended for an item it can't show itself, such as one not from a Claude.

## Event stream

Each session offers a stream of what it sees on `<session>.events.sock` in `$XDG_RUNTIME_DIR/komux/sessions/`: one JSON object per line, starting with a `snapshot` of the tabs with their directories and layout labels, Claude panes with their states, whether they have a question open and how many background agents and tasks they have running (`background: { agents, tasks }`, left out when none), jobs and the toasts waiting for you, then a line for each change (`tab.opened`, `agent.state`, `job.finished`, `toast.dismissed`, `focus` and others). `agent.prompt` carries the prompt's `text`, and `agent.turn` carries the turn's final `reply`, without its marker line, and `answerNeeded: true` when it ended with `**KOMUX: ANSWER NEEDED**`. Both are cut to 8000 characters. Every line names its session and the komux server, which changes when komux restarts. Watch it with `socat - UNIX-CONNECT:$XDG_RUNTIME_DIR/komux/sessions/main.events.sock`.

## Tab badges

A program can put a short badge on a tab's chip through the control socket, and clear it again by sending `null`. Badges are keyed by tab and owner, so each program manages its own; komux's own agent, reply and command badges come first, then the others by owner name.

```json
{"method":"tab.badge","params":{"tabId":3,"owner":"ponpoko","text":"●","color":"warning"}}
```

`color` is one of `text`, `muted`, `accent`, `ok`, `warning`, `error`, or a `#rrggbb` colour. Tab ids are in the event stream. A tab's badges go when the tab closes.

## Describing workspaces

Each tab in the event stream carries its workspace's id as `workspace`. A program can give a workspace a title and a line of detail through the control socket, and komux shows them in the mode row and the picker instead of the tab's name. Sending `null` clears either one. `workspace.list` lists every workspace, running or not, and `workspace.open` goes to one, reopening it if it isn't running.

```json
{"method":"workspace.describe","params":{"id":"5f0c…","title":"sc-52983 Rate agents on rates","detail":"in review"}}
{"method":"workspace.open","params":{"id":"5f0c…"}}
```

`project.open` takes `"focus": false` to open a workspace without going to it, as `komux project --no-focus` does, so a program can start one in the background.

`claude.new` (and `komux claude new DIR --prompt TEXT`) opens a new workspace in a directory with its usual layout and a fresh Claude given the prompt, adding a docked Claude if the layout has none. It takes `labels`, such as `{"strand": "sc-1 › part"}` for ponpoko, `name`, and `"focus": false`. It always opens a new workspace, even where one is already open, so several Claudes can work in one directory.

## Images

When the terminal komux is attached to supports kitty graphics, programs in panes can show images using kitty's Unicode placeholders, the same way they would inside tmux. In fish panes, `kitten icat shot.png` adds `--unicode-placeholder` for you; elsewhere, pass it yourself. The image scrolls and moves with the pane's text, and it shows in tabs and popups.

- **Other placements:** images placed at the cursor in the classic way (`kitten icat` without `--unicode-placeholder`) are not shown.
- **Extra terminals:** a terminal that attaches later is sent the images panes have shown. Images from a pane are deleted when it closes.
- **Pixel size:** panes report their size in pixels, so programs can size images to fit.
- **Forms:** an `image` element shows a picture in an ask. On a terminal without kitty graphics, the form shows the image's caption and path instead. Panes get `KOMUX_KITTY_GRAPHICS=1` when the attached terminal supports kitty graphics.

## Claude Code hooks

`komux hook` lets Claude Code sessions running in komux panes report what they are doing. `komux setup` adds them, as does `komux hooks --install`, which handles only the hooks; both keep the old file as `settings.json.komux-backup`. Point these hook events at it in `~/.claude/settings.json`: `UserPromptSubmit`, `Stop`, `SessionEnd`, `Notification` (matcher `*`) and `PermissionRequest` (matcher `*`, with a long timeout such as 3600 seconds):

```json
{ "type": "command", "command": "komux hook" }
```

The installer writes `komux hook` when `komux` and `bun` are on your PATH. Otherwise it writes absolute paths, such as `/home/you/.bun/bin/bun /home/you/.bun/bin/komux hook`, since Claude may run hooks without `~/.bun/bin` on their PATH.

With the hooks in place:

- **Badges:** pane titles and tabs show `🧠` working, `!` needs you, and `🚀` done. In the dock and the mode row, an agent with nothing to report shows `💤`.
- **Long commands:** in a fish pane, a command that runs a second or more shows `⏳` while it runs, then `🎉` or `💥` when it finishes. These sit beside an agent's badge, so a tab can show both. List programs that should never get these badges, such as editors and agents, in the config's `untrackedCommands`.
- **Alt+a** jumps to the next agent that needs you, then to failed jobs, then to finished agents. Typing in a finished pane clears its `🚀`.
- **Notifications:** an agent that needs you or finishes in a pane you are not looking at sends a terminal notification.
- **Replies:** when an agent finishes in a pane you are not looking at, its last reply waits for you. Its tab shows `💬` and a toast shows the reply's first line until you look at the pane. komux keeps each agent's last ten replies. **Toasts that stay until you deal with them are numbered**, unread replies and failed jobs, oldest first at the top, so a number never shifts when another toast comes or goes. Toasts that go by themselves after five seconds, such as a passed job, a brief reply or a script's note, sit below them without a number. **Alt and a toast's number** opens it: a reply opens as rendered markdown in a popup over the workspace you're in, without taking you elsewhere, and a failed job opens as a click on it does. When the agent has more than one unread reply, the popup lists its replies newest first, with `new` on unread ones; Enter opens one, and Esc from a reply goes back to the list. **Alt g** in that popup closes it and goes to the agent's pane or job. Replies whose toasts you've dismissed are in **Alt q**. **Alt x** dismisses the top toast, a reply or a job, without opening it. With no toast up, Alt x goes to the program in the pane as usual, and so do Alt and a number with no numbered toast up.
- **Quiet replies:** an agent can end a reply with a line that says how loudly it should arrive. `**KOMUX: BRIEF TOAST**` shows the reply's toast for five seconds, like a finished job, without marking the tab. `**KOMUX: NO TOAST**` makes no toast and leaves the tab as it was before the turn, for turns such as a background job event that needed nothing from you. Neither replaces the reply you haven't read yet, and no-toast replies aren't kept. `**KOMUX: ANSWER NEEDED**` toasts as usual and tells the event stream the reply asks you something. komux leaves the marker line out of the reply it shows and keeps.
- **Wakeups:** when a background job wakes an agent for a turn you didn't start, its tab and badge stay as they were, and the dock row adds `· handling a job event`. A reply from that turn still toasts unless it is marked quiet, and a permission request still shows `!`.
- **Permission popups:** a permission request opens a popup in the agent's tab with Allow once, Always allow and Deny. Esc means later: it hides the popup and leaves the request pending, like Alt j, so the tab keeps its `?` badge and Alt j or Alt a brings it back. Deny is the way to say no. Ctrl+c hands the question back to Claude's own prompt.
- **Plan review:** when Claude finishes planning, the plan opens as rendered markdown in a popup. Approve in auto mode, approve and auto-accept edits, approve and review each edit, or keep planning with a note for Claude. Esc hides the plan until Alt j or Alt a brings it back; Ctrl+c dismisses it and stops Claude.
- **Hiding a question:** **Alt j** hides an open komux form so you can look around before answering. It stays pending, the tab keeps its `?`, and a notice above the bar says a question is waiting. Alt j (or Alt a) shows it again.
- **Claude's questions:** with a `PreToolUse` hook on `AskUserQuestion`, Claude's questions open as a komux popup in the agent's tab, and the answers go straight back to Claude. Esc hides the question for later; Ctrl+c falls back to Claude's own dialog.
- **Sessions:** with `SessionStart` (no matcher) also pointed at the hook, komux knows which conversation each pane holds as soon as it starts. Without it, a pane's conversation is known from its first prompt. `komux claude` uses this to send you to a conversation that is already open.
- **Background commands as jobs:** with a `PreToolUse` hook on `Bash` (matcher `AskUserQuestion|Bash` covers both), commands Claude runs in the background, such as dev servers and watchers, run as jobs in the agent's tab, named after Claude's description of them. The job starts in the directory and environment of Claude's shell. Claude still reads its output and can stop it; stopping one closes its job. Permission rules and prompts see the command wrapped in `komux job run`, so the komux popup offers no "Always allow" for it. A command listed as long-lived in `agentJobs` instead starts as a job that doesn't belong to Claude's tool call: the call returns at once with the job's name, and the job keeps running when Claude's background-task time limit passes or Claude exits.
- **Commands that must be jobs:** list them in the config's `agentJobs`, such as `["scripts/build", { command: "scripts/up", longLived: true }]`. When an agent runs one in the foreground or with `--detach`, the hook refuses and tells it to run the command in the background, so it becomes a job. A second run while one is still going in the tab is refused too. Only commands in command position count, so `cat scripts/up` is fine. Mark stacks and servers `longLived` so they outlive the agent, as above; the `komux-jobs` rule tells agents to wait on them with `komux job wait`.

- **Waking on answers:** a second `Stop` hook running `komux hook --wake` with `"async": true, "asyncRewake": true` waits, in the background, for forms the agent opened and left pending. When you answer or dismiss one, Claude wakes up with the answer instead of waiting for your next prompt.

```json
{ "type": "command", "command": "/home/you/.bun/bin/bun /home/you/.bun/bin/komux hook --wake", "async": true, "asyncRewake": true, "timeout": 86400 }
```

Outside komux, `komux hook` exits at once and does nothing.

## Development

```bash
bun test
bun check
```

`scripts/hero-cast` regenerates `docs/komux.gif`. It runs a real Claude Code session, so each take costs model calls and comes out a little different. It builds a demo checkout from `scripts/hero-fixture` in `/tmp/demo`, gives komux, fish and Claude Code a scratch config there, and runs komux, quoll and remax from the ptyparty checkouts beside this one (`PTYPARTY_DIR` points elsewhere). It drives the session in a pty and draws each frame with Pillow. It needs `python3`, `fish`, `remax` on the PATH and a monospace TTF; pyte and Pillow install into a scratch venv on the first run.

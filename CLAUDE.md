Default to using Bun instead of Node.js.

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`
- Use `bun test` instead of `jest` or `vitest`
- Use `bun check` instead of `tsc --noEmit`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bunx <package> <command>` instead of `npx <package> <command>`
- Prefer `Bun.file` over `node:fs`'s readFile/writeFile
- Bun.$`ls` instead of execa.

## Layout

- `src/form/`: the form spec schema, the `when` expression language, the form state machine (`controller.ts`), key bindings, and the OpenTUI view.
- `src/ask/`: the file-backed ask store and the komux popup that shows a form, used by the hooks' permission, plan and question popups and by scripts.
- `src/mcp/`: the MCP server, with the script tools.
- `src/cli.ts`: the `komux` command.
- `skills/komux-script/`: the agent skill for scripts. Agents ask forms through ponpoko, whose inbox items can carry a form that komux draws (`src/mux/inbox.ts`).
- `rules/`: Claude Code rules for sessions inside komux, linked into `~/.claude/rules`.

## Logging

- While an OpenTUI renderer is running, as it always is in the session server, log with `writeLog` from `src/log.ts`, not `console.*`. The renderer replaces the global console and keeps its output in memory, so it never reaches stderr or the session log.

## Testing

- Keep form behaviour in `FormController` so it can be tested without a terminal.
- View tests use `createTestRenderer` from `@opentui/core/testing`.
- OpenTUI changes often, so `@opentui/core` is pinned to an exact version. Check its `.d.ts` files in `node_modules` rather than trusting memory of its API.

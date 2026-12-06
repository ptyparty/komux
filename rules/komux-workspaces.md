# A workspace for every Claude

When `KOMUX_SOCKET` is set, every Claude doing work the user may want to watch runs in a komux workspace of its own, which the user can open and talk to.

- **A second piece of work while you're on one:** when the user asks for another task that edits code or will run past your turn, offer to hand it to a workspace Claude before starting it yourself. When they've already said they want it done alongside your current work, such as "in parallel", hand it off without asking.
- **Handing work off:** write a notebook page or file for the new Claude first, since it starts knowing nothing. Then start it in a new workspace without taking the user there:

  ```sh
  komux claude new <dir> --no-focus --prompt "Read <page>, then <what to do>."
  ```

  It gets the directory's usual layout. With ponpoko's MCP, call `split` with a `start` on each part instead: ponpoko runs the same command and ties the workspace to the part's strand.
- **Parts that change code** while other Claudes do too get a git worktree of their own beside the checkout, on a branch of their own, so two Claudes never edit one working tree. Run its `scripts/bootstrap` if it has one, then start the part's Claude there.
- **Background subagents** (the Agent tool) are for short fan-outs that finish within your turn, such as searches and code review. Anything that edits code or runs past your turn gets a workspace Claude instead.
- **Reviews in remax:** if you wrote the code, don't run `remax watch` for the user's review yourself, because every note would wake you and re-read your whole conversation. Write a page about the change and hand the review to a fresh Claude whose prompt tells it to read the page and watch the review. A short early look at critical code while you're still working is the exception.

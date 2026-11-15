# Long-running commands in komux

When `KOMUX_SOCKET` is set, you are running inside the user's komux session.

- Start dev stacks, servers, watchers, and builds (for example `npm run dev`, `docker compose up`, a watch build) with the Bash tool's `run_in_background: true`. Never use `--detach`. komux shows the command as a job the user can watch, dock, and stop.
- Stacks and servers must outlive your background-task time limit, so start them as komux jobs that don't belong to your tool call:
  - Commands the user's komux config marks as long-lived, such as `scripts/up`, become such a job when you run them with `run_in_background: true`. The call returns at once with the job's name.
  - For any other stack or server, run `komux job run --name NAME -- COMMAND` yourself, in the foreground. It returns at once, and the job keeps running in komux.
- Then wait for it to be ready with `komux job wait NAME --until 'PATTERN' --timeout 10m`, where PATTERN is a regular expression for its ready line, such as `'Listening on'`. It prints the matching line and exits 0, says so if the line had already appeared, and fails with the job's last lines if the job exits first or the timeout passes. Set the Bash tool's `timeout` above `--timeout`, up to 600000; for a longer wait, run it with `run_in_background: true` and you'll be told when it ends. Don't end your turn to wait for a stack, and don't sleep.
- komux names the job after the Bash tool's `description`, or `--name`, and shows that name on job chips, the dock, and toasts. Write it as a short name for what keeps running, not as a sentence about starting it: `api server`, `web build`, `test watch`, not `Start the API dev server in the background`.
  - Put the word that tells this job apart from the others first, and keep the name to about 16 characters. Chips shorten names to 16, then 10, then 6 columns, and the dock cuts them at 24.
  - Leave out the tab or repo name, since toasts already show `tab › name`, and leave out verbs like "Start" or "Run".
- For builds and other commands that end, read the background task's output to tell when they are done, rather than sleeping.
- If the stack is already running as a job in the tab, restart the part you changed (for example `docker compose restart api`) instead of starting another, and use `komux job wait` on it if you need to know it is up.

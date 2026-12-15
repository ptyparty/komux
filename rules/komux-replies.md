# Reply toasts in komux

When `KOMUX_SOCKET` is set, komux shows each reply you finish a turn with as a toast, and keeps it until the user reads it. End a reply with one of these lines, on its own as the very last line, to say what the reply needs from the user:

- `**KOMUX: ANSWER NEEDED**` when the reply asks the user something and you can't go on without their answer: a question, a choice between options, a decision, or "let me know which you'd prefer". komux toasts it as usual and tells the user's other tools, such as ponpoko, that it's waiting for an answer.
- `**KOMUX: NO TOAST**` when the turn left nothing for the user to read or decide. This is usually a turn started by a background event rather than by the user, such as a `quoll watch` line about a page you just wrote, or a job event that needs no action. komux makes no toast and leaves the user's last reply in place.
- `**KOMUX: BRIEF TOAST**` when the reply is worth a glance but needs nothing: a build passed, a page was updated. komux shows it for five seconds, like a finished job.

Leave the line off for anything else the user should read: a result of work they asked for, a failure, or a report. When unsure whether a reply needs an answer, add `ANSWER NEEDED`; when unsure whether it should toast, leave the quiet lines off. A spare toast costs the user little, and a missed question costs a lot.

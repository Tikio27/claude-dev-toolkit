---
name: handoff
description: Write a session handoff so a fresh Claude Code session can pick up this work. Records the task, progress, decisions, open questions, blockers, pending approvals, next steps and evidenced test results, plus the repository's branch, HEAD and uncommitted changes. Use when the user asks for a handoff, to wrap up or pause, or before clearing or switching sessions.
argument-hint: "[optional focus or extra notes]"
disable-model-invocation: true
---

# Session handoff

Write a handoff with **one** shell command. A script collects the repository facts (branch, HEAD, changed files, in-progress operations). You supply only the narrative, which is the part you know from this session.

## 1. Run one command with your notes

Run it from the project directory. Write one `key: value` per line, repeating a key for each list item:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" create --notes - <<'NOTES'
task: What we are trying to achieve, in 1-2 sentences
status: Where it stands right now, in one sentence
progress: Something that is done
decision: A choice the next session must not undo | why
question: An unresolved question
blocker: Something that prevents progress
approval: Something waiting on the user's approval
next: The first concrete next step
next: The second step
validation: the exact command you ran | the result you saw | evidence, such as exit 0, 12 passed
note: Anything else the next session needs
NOTES
```

Only `task` is required. Leave out any key you have nothing for, and keep each line short: the next session reads every line.

Rules:
- **`validation` only for checks you actually ran in this session.** Leave out the third part (evidence) if you did not observe the result yourself. Never invent or assume results.
- **No secrets.** Refer to credentials by name ("uses `STRIPE_KEY` from .env"), never by value. The script also redacts known secret formats as a backstop.
- Don't paste file contents or diffs, and avoid `{`, `}` and quote characters in the notes. The script records which files changed.
- If the user passed arguments, treat them as extra focus or notes: $ARGUMENTS

The script only reads the repository. It never stages, commits, stashes or changes files. If it reports a notes error, fix the lines and run it again.

## 2. Report

Tell the user, in 2–4 lines:
- the handoff file path the script printed;
- how many uncommitted files were recorded, and any redaction warning;
- how to resume: open a fresh session in the same directory and run `/session-handoff:resume`.

Do not commit, stash, clean or revert anything as part of a handoff. Uncommitted work stays exactly where it is.

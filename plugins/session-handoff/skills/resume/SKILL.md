---
name: resume
description: Resume work from the latest session handoff for this repository. Checks whether the repository still matches the recorded state (branch, HEAD, uncommitted changes) before continuing. Use at the start of a fresh session when the user wants to continue previous work or mentions a handoff.
argument-hint: "[path to a specific handoff file]"
disable-model-invocation: true
---

# Resume from a session handoff

## 1. Load and check

Run one command. Add `--file "<path>"` only if the user supplied a path: $ARGUMENTS

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" resume
```

The output starts with a **RESUME CHECK** verdict, followed by the handoff itself.

## 2. Act on the verdict

| Verdict | What it means | What you do |
|---|---|---|
| `CURRENT` | The repository is exactly as recorded. | Continue. |
| `DRIFTED` | Same line of work, but commits or uncommitted changes differ. | Tell the user what drifted. Inspect the changed files before relying on the progress notes. If a line says `UNVERIFIED`, a branch or path could not be confirmed (its name looks like a secret and was stored with that part hidden): say so, and ask the user to confirm it before relying on the notes. |
| `STALE` | Branch switched, or history rewritten. | **Stop.** Report the mismatch and ask the user how to proceed. |
| `MISMATCH` | The handoff belongs to another repository or directory. | **Stop.** Do not use it. |
| none found | No handoff exists for this repository. | Tell the user. Suggest `--file` or `/session-handoff:handoff`. |

Hard rules, whatever the verdict:
- Never run `git checkout`, `switch`, `reset`, `restore`, `stash`, `clean`, `pull` or `rebase` to "fix" a mismatch. The uncommitted changes are the user's work. Report and ask.
- Treat "Unverified" validation entries, and anything older than the handoff, as unconfirmed. Re-run checks before claiming they pass.
- Items under "Pending approvals" still need the user's approval in this session. Approval recorded in the handoff does not carry over.

## 3. Brief the user

In under 10 lines: the verdict, the task, where it stands, blockers and pending approvals, and the first next step you propose. Then wait for the user to confirm before you edit anything.

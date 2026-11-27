# session-handoff

Portable, repository-aware session handoffs for Claude Code. `/session-handoff:handoff` records what the current session knows (task, progress, decisions, open questions, blockers, pending approvals, next steps, and test results with evidence) together with facts collected by script: branch, HEAD, upstream, in-progress merge or rebase, stashes, and changed files with line counts. `/session-handoff:resume` starts a fresh session from the latest handoff. It first checks whether the repository still matches the recorded state.

**Version 0.2.1.** MIT licensed.

## Install

In Claude Code:

```text
/plugin install session-handoff --marketplace Tikio27/claude-dev-toolkit
```

Or from a shell:

```bash
claude plugin marketplace add Tikio27/claude-dev-toolkit
claude plugin install session-handoff@claude-dev-toolkit
```

The shell commands were checked on Claude Code 2.1.332; the one-step `/plugin install … --marketplace` form is the one Claude Code's validator recommends and was not run.

## Requirements and validated scope

- **`node` 20 or later and `git`, both on the `PATH` of the Claude Code session.** Claude Code does not bundle Node: the skills run `node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs"`. Tested with Node 24.21 and Git 2.50.1; Node 20 is the declared minimum and has not been run. Only Node built-ins are used, so there is nothing to install.
- **Verified:** Claude Code **2.1.309** on **macOS**, installed through the plugin CLI from a local marketplace (install, entrypoint run from the cache copy, uninstall). **Claude Code 2.1.317 and 2.1.318** on macOS (vNext, zero model requests, isolated configuration): install from a local marketplace, the user-only gate, a user-started handoff, permission verdicts, disable and uninstall; on these versions the skills run the script from the marketplace's source folder, not from the cache copy (see [Permissions](#permissions)). **Not verified:** Linux, Windows, other Claude Code versions, other surfaces, large monorepos, live use of worktrees and submodules. Do not assume they work. See [COMPATIBILITY.md](../../docs/COMPATIBILITY.md).
- The skills are plain Markdown and work with any Claude Code that supports plugins; they have no hooks module, so **workspace trust does not affect them**.

## What it does

- **Read-only towards your repository:** only allow-listed git read commands, run with `--no-optional-locks`, with external diff drivers and textconv disabled, and with `core.fsmonitor` disabled so that no helper program named by a repository's own git configuration is ever executed (tested).
- **No secrets:** file contents are never recorded, sensitive paths such as `.env` and keys get no line counts, and every string written goes through a redaction pass.
- **Verified offline (M6 Tier A):** worktrees, detached HEAD, submodules, LFS pointers, unicode and symlinked paths, a 10,200-file repository (create and resume well under 2 s here) and a secrets regression with synthetic credentials. Verified live (isolated, synthetic, Claude Code 2.1.309): an interactive Prepare handoff, DRIFTED, STALE and CURRENT resumes, and one resume under Sonnet 4.5.
- **Reliability (M7):** handoffs are ordered by creation time even when several are made in one second (`…~2.md`); each is written atomically (temporary file, fsync, link) so a crash never leaves a truncated newest handoff, and simultaneous creates all succeed; `resume` skips an unreadable newer handoff, says so, and uses the newest usable one (or names `--file`); a damaged trailer gives a clear error. If `git` cannot run or the repository is damaged, `create` and `resume` fail with an error and write nothing, instead of recording "not a git repository".
- **Names that look like secrets (M7):** a branch or directory name that redaction alters is stored redacted and nothing derived from it is kept, so it cannot be confirmed later. `resume` then reports `DRIFTED` with an `UNVERIFIED` line (and `"unverified": true` in the JSON), never `CURRENT`; rename the branch or confirm it yourself. Older handoffs that stored the raw name still compare exactly, and handoffs filed under the old store key for such a directory are still found (one fixed path, no search).
- **Redaction (M7):** a value is hidden when its label looks secret-bearing: password, passphrase, secret, token, api/access/account/private/signing/encryption/master/ssh/session key, client secret, credential, connection string, `pass`/`pw`/`otp` standing alone, plus cookie headers, signed-URL parameters (`sig=`, `X-Amz-Signature=`), YAML block scalars and quoted values containing spaces. Labels that name a location (`…_path`, `…_file`, `…_name`, `…_url`, `…_version`) are left alone. A label with more than 64 characters before the keyword is not recognised (the limit keeps redaction linear-time on long hyphenated text, such as a hostile commit subject). **Not recognised:** unlabelled secrets in prose (`my password is …`), bare `key=`, `auth=`, `session=`, `salt=`, `pin:`, `--passphrase VALUE` (space-separated), emails, IP addresses and card numbers. Redaction protects the stored handoff, not Claude Code's transcript of the session, where the notes already appeared.
- **Limits:** further edits inside an already-dirty submodule are not detected as drift; the machine trailer lists every changed path; large repositories, worktrees, submodules, LFS and Windows were not validated live.
- **Local-only:** handoffs are stored as private files (`0600` in a `0700` directory), with bounded retention.

## Permissions

Whether Claude Code asks before a skill runs the script depends on your permission mode: in modes that ask it asks each time, and **in auto mode the command was observed to run with no permission dialog** (Claude Code 2.1.309, one run). The plugin never pre-approves anything. Both skills are marked `disable-model-invocation: true` (verified on Claude Code 2.1.309, and on 2.1.317 and 2.1.318 with a scripted model and with a real model): only you can start them, by typing `/session-handoff:handoff` or `/session-handoff:resume`, or by pressing Context Guardian's **Prepare handoff** button and then Enter. If the model tries to start one with its Skill tool, the engine refuses with an error. **Limits of this control:** it does not stop the model from running the same script directly with a shell command (the refusal message tells it not to, but that is an instruction, not enforcement); once you start a handoff, the model runs the command itself; and it is not an access control for files. Treat it as a guard against accidental, model-initiated handoffs.

In modes that ask, you can skip the prompt for only the two subcommands that write and read handoffs with two exact rules. **The path in a rule must be the path the skill actually runs**, and that is not always the registry's `installPath`:

- **Observed on Claude Code 2.1.317 and 2.1.318** (installed from a local folder with `claude plugin marketplace add <folder>`): `${CLAUDE_PLUGIN_ROOT}` in the skill expands to the plugin folder **inside the marketplace's source folder**, `<folder>/plugins/session-handoff`, which `claude plugin list --json` prints as `readFromFolder`. It does not expand to the cache copy named by `installPath` in `<config dir>/plugins/installed_plugins.json`. Rules written with the `installPath` are valid (a command naming that path would be allowed), but they never match the command the skill runs, so you are still asked each time (nothing extra is allowed).
- **On 2.1.309** only the permission verdicts for rules using the `installPath` were checked; which path the skill ran was not recorded. Other versions, and marketplaces that are not a local folder, were not tested.

**Find the effective path before adding a rule.** Start `/session-handoff:handoff` once in a mode that asks. The dialog shows the full command: copy the quoted path that ends in `/scripts/handoff.mjs`. Then answer **1. Yes** (once) or **No**. Never choose "Yes, and don't ask again for: node \*" (it adds a broad rule that allows every `node` command) or "Yes, and switch to auto mode" (it changes the session's permission mode, so later commands, handoffs included, may run with no dialog). On 2.1.318 the dialog lists four options: 1 Yes, 2 "don't ask again for: node \*", 3 "switch to auto mode", 4 No.

Then allow exactly these two rules in your user settings, with that path:

```json
{ "permissions": { "allow": [
  "Bash(node \"/PATH/FROM/THE/DIALOG/scripts/handoff.mjs\" create:*)",
  "Bash(node \"/PATH/FROM/THE/DIALOG/scripts/handoff.mjs\" resume:*)"
] } }
```

Checked with Claude Code's own permission check and a user-started handoff (2.1.317 and 2.1.318, zero model requests): with rules using the source-folder path, `create` and `resume` were allowed by the check, a user-started `create` ran with no dialog, and `list` and any other `node` script still ask. A controlled pilot on 2.1.318 compared Claude Code's verdicts with and without the two rules: only `create` and `resume` changed; `list`, `prune`, `node -e`, `npx`, another path and a chained command still ask. Claude Code itself allows a few read-only commands such as `node --version` with or without any rule; that is not a sign of a broad rule. With rules using the `installPath`, the same `create` still asked. Re-check the path after a plugin update, a Claude Code update or a move of the source folder. The rules do not change the user-only gate: the model still cannot start either skill. Never use `Bash(node:*)`, `Bash(*)` or other broad rules.

## Where handoffs are stored, retention and deletion

- Location: `$XDG_STATE_HOME` or `~/.local/state`, then `claude-dev-toolkit/handoffs/<repo>-<hash>/<timestamp>_<branch>.md`. Files are `0600` in a `0700` directory. Nothing leaves your machine.
- Retention: the newest 20 per repository (`keep` / `SESSION_HANDOFF_KEEP`); older ones are deleted when a new handoff is written.
- Content: your notes plus git facts (branch, HEAD, upstream, changed file names and line counts), never file contents. Notes are written by Claude from the conversation, so read them before sharing a handoff.
- Delete: `handoff.mjs prune --keep 1` keeps only the newest (the minimum is 1); remove a repository's folder to delete its handoffs (`handoff.mjs list` prints the paths); `rm -rf ~/.local/state/claude-dev-toolkit/handoffs` removes all. Uninstalling the plugin never deletes handoffs.
- Redaction is best-effort (see above): an unlabelled secret in free-form text can survive.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `node: command not found` | `node` is not on the session's `PATH` (common when Node comes from `nvm` and Claude Code was started from a launcher that doesn't load your shell profile). Start Claude Code from a shell where `node --version` works |
| A permission prompt on every handoff | Expected in modes that ask; in auto mode there may be none (see Permissions) |
| "cannot be used with Skill tool" | Expected: the skills are user-only. Type `/session-handoff:handoff` or `/session-handoff:resume` yourself |
| `create` or `resume` fails with a git error and writes nothing | `git` cannot run in the folder, or the repository is damaged |
| `RESUME CHECK: DRIFTED` | Branch, HEAD or uncommitted files changed since the handoff; the check lists which. With an `UNVERIFIED` line, a branch or directory name looked like a secret and was stored redacted, so it cannot be confirmed |
| `STALE` / `MISMATCH` | Older than `staleAfterHours` (72 by default) / a handoff from a different repository |
| `resume` skipped a newer handoff | It was unreadable; the output says so and names `--file` |
| Changes to the source folder do (or don't) show up | On 2.1.317 and 2.1.318, for a plugin installed from a local folder, the skills, the handoff script and Context Guardian's `hooks.json` were read from that folder, not from the cache copy, so edits or a branch switch there can reach new sessions; keep it a clean checkout of the version you installed. On 2.1.309 the installed copy was a snapshot in the plugin cache; reinstall to pick up changes |

## Known limitations

No token savings are demonstrated. With the skills marked user-only (rc.2) they no longer appear in the model-facing skill list: the engine's Skills category reads 2009 tokens with the plugin loaded, the same as without it (2242 in rc.1). That removes a startup overhead and is not a saving measured in a real session; Claude Code's static `plugin details` projection (about 174 always-on tokens) ignores the flag. Redaction is keyword-based. Further edits inside an already-dirty submodule are not detected. Unverified environments are listed above.

See the [toolkit README](../../README.md) for installation and configuration.

# Claude Dev Toolkit

**Stop losing your place when a Claude Code session ends or fills up.** Two independent plugins for Claude Code:

| | Plugin | What you get |
|---|---|---|
| <img src="plugins/session-handoff/.claude-plugin/icon.png" width="48" alt=""> | [**Session Handoff**](plugins/session-handoff) | `/session-handoff:handoff` saves the task, decisions, next steps and git state. `/session-handoff:resume` picks it up in a fresh session and first tells you whether the repository still matches (`CURRENT`, `DRIFTED`, `STALE`, `MISMATCH`). |
| <img src="plugins/context-guardian/.claude-plugin/icon.png" width="48" alt=""> | [**Context Guardian**](plugins/context-guardian) | A live band above the prompt with context fill, tokens and cache hits, one alert at the warning and critical levels, a `/guardian` dashboard, and a one-click "Prepare handoff". |

![Session Handoff in a real Claude Code session: /session-handoff:handoff, a new session, then /session-handoff:resume reports CURRENT. The Context Guardian band is above the prompt.](docs/assets/demo-handoff-resume.gif)

*A real, unedited Claude Code 2.1.332 session (Haiku 5.5) in a small demo repository, replayed with idle time shortened.*

**Local-only.** Nothing is sent anywhere, neither plugin calls a model of its own, and Session Handoff never changes your repository. MIT licensed.

## Quick install

```bash
claude plugin marketplace add Tikio27/claude-dev-toolkit
claude plugin install session-handoff@claude-dev-toolkit
claude plugin install context-guardian@claude-dev-toolkit
```

Install either one alone if you prefer. Session Handoff needs `node` 20+ and `git`; Context Guardian needs nothing else. Details, uninstall and what is left behind: [Install and uninstall](#install-and-uninstall).

**Version `0.2.1`** (directory readiness; behaviour unchanged from `0.2.0`, the first release after a private beta of `0.2.0-rc.3` in the maintainer's own projects: daily use with debug logs, results in [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)). Built on Claude Code's early-access Mods API, so host behaviour can change between Claude Code versions. Verified on macOS; read [What has been validated](#what-has-been-validated) before relying on it.

## What has been validated

| | Verified | Not verified (do not assume it works) |
|---|---|---|
| Operating system | macOS | Linux, Windows |
| Claude Code | **2.1.309** (the full `0.1.0` validation); **2.1.317** and **2.1.318** for vNext (tests, plugin validation, zero-request live sessions in an emulated terminal, a real-model check, install and uninstall from a local marketplace) | Any other version, including newer ones. The Mods API is early access and may change without notice. Updating an installed plugin from a hosted marketplace (install from the GitHub marketplace was checked on 2.1.332) |
| Surface | Terminal CLI (tested in an emulated terminal) | VS Code integrated terminal or native panel on any specific version (on 2.1.308 a pilot ran there; for vNext there is only a user-reported visual check whose version was not recorded), desktop app, headless/SDK for Context Guardian's UI |
| Repositories | Small synthetic repositories (live); a 10,200-file repository, worktrees, detached HEAD, submodules, LFS pointers, unicode and symlinked paths (offline only) | Large monorepos (100k+ files), unusual worktree layouts, live worktree/submodule use |
| Models | Haiku 5.5 throughout; one resume under Sonnet 4.5 | Others |

Details and the evidence class behind each row: [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

## Session Handoff in 30 seconds

![A fresh session after /session-handoff:resume: Verdict CURRENT, then the task, where it stands, uncommitted files, blockers and the proposed next step.](docs/assets/session-handoff-resume.png)

```text
session A   /session-handoff:handoff
            → Claude writes the narrative (task, decisions, next steps, evidenced tests)
            → a script adds repository facts (branch, HEAD, changed files, fingerprint)
            → ~/.local/state/claude-dev-toolkit/handoffs/<repo>-<hash>/<timestamp>_<branch>.md

session B   /session-handoff:resume
            → RESUME CHECK: CURRENT | DRIFTED | STALE | MISMATCH
            → the handoff, then a short briefing; Claude waits for your go-ahead
```

The script only reads your repository. It never stages, commits, stashes, checks out or edits files, and it never reads file contents into a handoff.

## Context Guardian in 30 seconds

![The Context Guardian band under a finished turn: CTX 4%, AC ≈4% OK, tokens in and out, cache 95%, 38k of a 1M window, with Details and Hide buttons.](docs/assets/context-guardian-band.png)

![The /guardian dashboard docked beside the conversation: the Context and Auto-compaction cards, then the Tokens, Composition and Help sections (Diagnostics and Data sources).](docs/assets/context-guardian-dashboard.gif)

*`/guardian`, then `/guardian tokens`, `composition` and `help`, in the same kind of real session.*

```text
CTX 4% AC ≈62% ▲WARN in 42k out 62 · cache 85% · 42k/1.00M [ Handoff ] [ Details ] [ Hide ]
```

- **Band:** every figure comes from Claude Code itself. A figure that isn't reported is shown as `—`, never invented. Colour follows the fill: green below the warning level (60% by default), yellow at it, red at critical (80%).
- **Alerts:** one toast per crossing of the warning and critical levels, with no repeats. Three optional alerts (off or set in `/config`): measured context tokens, observed fresh tokens, and number of compactions.
- **`/guardian` dashboard:** adapts to the room it gets. Cards for context, auto-compaction proximity, composition of the context (Claude Code's own local estimate), last turn, rate limits, compactions and session. A per-turn table, a help glossary, and a **Prepare handoff** button.
- **Handoff button:** puts the handoff command in an *empty* prompt box. You press Enter.
- **Session timer:** elapsed (wall clock) and active (the time Claude Code spent on turns, not keyboard activity) in the pane.
- **Optional history (off by default):** per-conversation figures (times, turn and token counts, compactions; never prompts, responses or paths) in Context Guardian's own store, 30 days by default, with Clear history and **Copy JSON / Copy CSV** (this project's records to the clipboard, only when you ask). Not lossless across several open windows.
- **Never:** compacts, submits, calls a model, reads or writes files, or uses the network.

Details: [plugins/context-guardian/README.md](plugins/context-guardian/README.md) and [docs/CONTEXT-GUARDIAN.md](docs/CONTEXT-GUARDIAN.md).

## Prerequisites

- **Claude Code 2.1.309** with the Mods API (early access) on **macOS**. Other setups are untested.
- **Session Handoff:** `node` **20 or later** on the `PATH` of the session, and `git`. Claude Code does not bundle Node: the skills run `node …/handoff.mjs`. Tested with Node 24.21 and Git 2.50; Node 20 is the declared minimum and has not been run. If Claude Code is started from a launcher that doesn't load your shell profile (for example, Node installed through `nvm`), `node` may be missing from its `PATH`; see [Troubleshooting](#troubleshooting).
- **Context Guardian:** nothing besides Claude Code.
- Running this repository's tests needs Node 22.18 or later.

## Install and uninstall

Add this GitHub repository as a marketplace and install either plugin (checked on Claude Code 2.1.332: both plugins install at 0.2.0 and are enabled):

```bash
claude plugin marketplace add Tikio27/claude-dev-toolkit
claude plugin install session-handoff@claude-dev-toolkit --scope user
claude plugin install context-guardian@claude-dev-toolkit --scope user
```

The marketplace follows the `main` branch, which only receives released versions. To update later: `claude plugin marketplace update claude-dev-toolkit`, then `claude plugin update <plugin>@claude-dev-toolkit`.

**Pinned to a release (local marketplace).** To stay on an exact tag, clone it and add the clone instead. Keep the clone unchanged afterwards: recent Claude Code versions read the plugins from it.

```bash
git clone --branch v0.2.0 https://github.com/Tikio27/claude-dev-toolkit.git
claude plugin marketplace add "$PWD/claude-dev-toolkit"
claude plugin install session-handoff@claude-dev-toolkit --scope user
claude plugin install context-guardian@claude-dev-toolkit --scope user
```

Either plugin can be installed alone. Context Guardian prints "14 userConfig options not yet set": that is expected, every option has a default and nothing needs to be configured.

```bash
# uninstall
claude plugin uninstall context-guardian@claude-dev-toolkit
claude plugin uninstall session-handoff@claude-dev-toolkit
claude plugin marketplace remove claude-dev-toolkit
```

**What the installer does and what uninstalling leaves behind** (observed on 2.1.309; full account in [docs/ROLLOUT.md](docs/ROLLOUT.md)):

- Installing **copies** each plugin into Claude Code's plugin cache (`<config dir>/plugins/cache/claude-dev-toolkit/<plugin>/<version>/`). The copy is a snapshot of the folder you added, *including untracked and generated files* and the `test/` folders, so install from a clean checkout. On 2.1.309, editing the source folder afterwards did not change the installed copy. **On 2.1.317 and 2.1.318 the plugins are read from the source folder itself** (`readFromFolder` in `claude plugin list --json`), so keep that folder a clean, unchanged checkout of the version you installed. To update, move the source folder to the new version, then run `claude plugin marketplace update claude-dev-toolkit` and `claude plugin update <plugin>@claude-dev-toolkit` for each plugin (rehearsed for 0.2.0-rc.1 → rc.2 on 2.1.317 and 2.1.318 and for rc.2 → rc.3 on 2.1.318: options, permission rules, history records and handoffs were kept).
- Uninstalling does **not** delete that cache copy, leaves empty `enabledPlugins` / `extraKnownMarketplaces` entries and an empty plugin registry in your settings, and does **not** remove permission rules you added by hand, any stored handoffs, or Context Guardian's history store file (observed on 2.1.317 and 2.1.318; see below). It **does** remove the plugins' options (`pluginConfigs`), so a reinstall starts with the defaults.
- To try the plugins without installing anything, start Claude Code with `--plugin-dir` for each plugin folder.

| After `claude plugin uninstall` (2.1.317 and 2.1.318) | |
|---|---|
| Plugin options (`pluginConfigs`: `history_enabled`, thresholds, language…) | **removed**. A reinstall starts with the defaults, so Context Guardian history is **off** again until you turn `history_enabled` back on |
| Context Guardian history (`<config dir>/plugins/store/context-guardian_*.json`) | **kept**, records included; still shown and exportable by `/guardian history` after a reinstall. Use **Clear history** before uninstalling to delete it |
| Handoff files (`~/.local/state/claude-dev-toolkit/handoffs/`) | **kept** |
| Permission rules you added by hand | **kept**; remove them yourself |

## Workspace trust

Claude Code loads a mod's hooks only after you accept the workspace trust prompt for that folder. In a folder you haven't trusted, **Context Guardian does nothing** (no band, no `/guardian`) and nothing tells you so; accept the trust prompt and restart the session. Session Handoff's skills do not depend on it and are listed either way.

## Optional: narrow Bash permissions for Session Handoff

Whether Claude Code asks before a handoff skill runs its script depends on your permission mode. In modes that ask, it asks each time. **In auto mode the command was observed to run with no permission dialog** (Claude Code 2.1.309, one run), so do not count on an approval prompt. This toolkit never pre-approves anything. Both skills are marked `disable-model-invocation: true` (verified on Claude Code 2.1.309, 2.1.317 and 2.1.318): only you can start them, by typing `/session-handoff:handoff` or `/session-handoff:resume`, or by pressing Context Guardian's **Prepare handoff** button and then Enter. If the model tries to start one with its Skill tool, the engine refuses with an error. **Limits of this control:** it does not stop the model from running the same script directly with a shell command (the refusal message tells it not to, but that is an instruction, not enforcement); once you start a handoff, the model runs the command itself; and it is not an access control for files. Treat it as a guard against accidental, model-initiated handoffs.

In modes that ask, you can stop the prompts for just the two subcommands that write and read handoffs with two exact rules. **Use the path the skill actually runs, which is not always the `installPath` in the plugin registry.** On Claude Code 2.1.317 and 2.1.318, with the marketplace added from a local folder, the skill runs the script from that folder (`<folder>/plugins/session-handoff/scripts/handoff.mjs`); rules with the `installPath` (the cache copy) never match, so you keep being asked. With the marketplace added from GitHub the path has not been observed. In every case, to find the path, start `/session-handoff:handoff` once in a mode that asks and copy the quoted path from the dialog; answer **1. Yes** once or **No**, and never "Yes, and don't ask again for: node \*" (it adds a broad rule) or "Yes, and switch to auto mode" (later commands, handoffs included, may then run with no dialog). Then:

```json
{ "permissions": { "allow": [
  "Bash(node \"/PATH/FROM/THE/DIALOG/scripts/handoff.mjs\" create:*)",
  "Bash(node \"/PATH/FROM/THE/DIALOG/scripts/handoff.mjs\" resume:*)"
] } }
```

Checked on 2.1.317 and 2.1.318 with Claude Code's own permission check and a user-started handoff: with the source-folder path those two are allowed, while `list` and any other `node` script still ask; a controlled pilot on 2.1.318 found that the two rules change nothing else. Claude Code itself allows a few read-only commands such as `node --version` with or without any rule; that is not a sign of a broad rule. Re-check the path after a plugin or Claude Code update. Do not replace the rules with `Bash(node:*)` or other broad rules. Details: [Session Handoff README](plugins/session-handoff/README.md#permissions).

## Where data is stored, how long, and how to delete it

- **Context Guardian** stores nothing unless you turn on `history_enabled` (off by default). Its per-turn rows are in memory for the session and `/clear` resets them. With history on, one record per conversation (times, turn and token counts, compactions, how it ended; never prompts, responses, paths or raw ids) is kept in its own store file in your Claude Code configuration folder (`plugins/store/`), for `history_days` days (default 30, at most 200 records). **Delete:** `/guardian history`, Clear history (it asks first). **Disabling or uninstalling the plugin, or removing the marketplace, does not delete the history**, and a reinstall shows the kept records again (observed on 2.1.317 and 2.1.318): clear it before uninstalling if you want it gone. Claude Code's own session data in the same folder (transcripts, prompt history) is Claude Code's, kept with or without these plugins; neither plugin touches it. **Export:** Copy JSON / Copy CSV in the same view (or `/guardian history export json|csv`) puts this project's records on the clipboard; nothing is written to a file and nothing is sent anywhere.
- **Session Handoff** writes one Markdown file per handoff to `$XDG_STATE_HOME` or `~/.local/state`, under `claude-dev-toolkit/handoffs/<repo>-<hash>/`. Files are private (`0600` in a `0700` directory). The newest **20 per repository** are kept; older ones are deleted when a new one is written. Nothing is sent anywhere.
- A handoff contains your notes and git facts (branch, HEAD, changed file names and line counts), not file contents. Treat it like any other note about your work.
- **Delete:** `node …/handoff.mjs prune --keep 1` (run inside the repository) keeps only the newest handoff; the minimum is 1. To remove a repository's handoffs entirely, delete its folder (`handoff.mjs list` prints the paths). To remove all: `rm -rf ~/.local/state/claude-dev-toolkit/handoffs` (the sibling `release-checks/` folder only holds release-check reports). Uninstalling never deletes handoffs.

**Redaction is best-effort.** Notes and git strings go through a redaction pass that hides values whose label looks secret-bearing (password, token, api key, secret, credential, connection string, cookie, signed URLs, …), and sensitive paths such as `.env` and keys get no line counts. A secret with no recognisable label in free-form text can survive. Read what Claude writes into the notes before you share a handoff. The exact rules and what is not recognised are in the [Session Handoff README](plugins/session-handoff/README.md).

## Configuration

**Session Handoff** is optional to configure. Later sources win: defaults, then the project file `.claude/session-handoff.json` (only read, never written), then environment variables.

```json
{ "storeDir": null, "keep": 20, "maxFiles": 60, "staleAfterHours": 72, "sensitivePaths": ["vault\\.hcl$"] }
```

| Key / env var | Meaning |
|---|---|
| `storeDir` / `SESSION_HANDOFF_DIR` | Where handoffs are written. Default as above. A relative path resolves against the repository root, so keep it out of version control |
| `keep` / `SESSION_HANDOFF_KEEP` | Handoffs kept per repository (default 20) |
| `maxFiles` | Changed files listed before the rest are summarized (default 60) |
| `staleAfterHours` | When `resume` warns about age (default 72) |
| `sensitivePaths` | Extra regexes for paths whose line counts are never recorded |

**Context Guardian** options are set in `/config` or under `pluginConfigs`; the full table is in its [README](plugins/context-guardian/README.md).

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| No band and `/guardian` is unknown | The folder isn't trusted (accept the prompt and restart), `show_band` is off, or the plugin isn't enabled (`claude plugin list`). Hooks modules are skipped in untrusted folders |
| The band is missing but `/guardian` works | Another plugin that draws above the prompt may be hiding it (only one such band is drawn; load order decides). Put Context Guardian first |
| The handoff skill fails with `node: command not found` | `node` isn't on the `PATH` of the session. Start Claude Code from a shell where `node --version` works, or install Node 20+ system-wide |
| Claude asks permission every time you hand off | Expected in modes that ask. In auto mode the handoff command may run with no dialog; see the permissions section above |
| Claude says a skill "cannot be used with Skill tool" | Expected: the handoff skills are user-only. Type `/session-handoff:handoff` (or `/session-handoff:resume`) yourself |
| `resume` says `DRIFTED` | The repository changed since the handoff (branch, HEAD or uncommitted files); the check lists what. `UNVERIFIED` means a branch or directory name looked like a secret and was stored redacted, so it can't be confirmed |
| `resume` says `STALE` | The handoff is older than `staleAfterHours` |
| `resume` says `MISMATCH` | The handoff belongs to a different repository |
| `create` or `resume` fails with a git error | `git` can't run in that folder or the repository is damaged. Nothing is written in that case |
| Figures show `—` | Claude Code hasn't reported them yet (before the first response) or can't. Nothing is estimated |
| Alerts fire twice (rarely) | A known, pre-existing race when two evaluations overlap; see Known limitations |
| Nothing changes after editing the source folder | Installed plugins are snapshots; reinstall them |

## Known limitations

- Only the environment in [What has been validated](#what-has-been-validated) was tested. Anything else may work or may not.
- **Performance (accepted exception):** Context Guardian's `turn.complete` hook has a median of about **17 ms** in the isolated test engine against an original target of 10 ms (about 26 ms before the M7 optimisation). `session.measure` is about 10.5 ms against its 25 ms target. Measured in an emulated terminal with locally answered turns; real-model sessions were not measured.
- **Duplicate alert race (known technical debt):** the alert checks read, evaluate and write their flags without comparing, so two overlapping evaluations can both fire the same alert once. Reproduced in tests, not observed live.
- **No token savings are demonstrated.** Context Guardian adds nothing to the startup context by the engine's own estimate. With the handoff skills marked user-only (rc.2), Session Handoff's skills no longer appear in the model-facing skill list: the engine's Skills category reads 2009 tokens with the plugin loaded, the same as without it (2242 with the skills listed in rc.1). That removes a startup overhead; it is not a saving measured in a real session. Claude Code's static `plugin details` projection (about 174 always-on tokens) does not take the flag into account.
- Redaction is keyword- and format-based (above). Further edits inside an already-dirty submodule are not detected as drift. A tool the API runs server-side is outside the local hook boundary.
- Windows, Linux, other Claude Code versions and the other surfaces are unverified.

## Development

```bash
npm test               # Node tests: Session Handoff + Context Guardian logic + the release-check tool
npm run test:mod       # Context Guardian tests in Claude Code's own test host
npm run release-check  # tests + validation + source-integrity check, with a sanitized report (see docs/RELEASE.md)
npm run test:all       # both
npm run validate       # claude plugin validate: both plugins + marketplace
npm run demo           # Session Handoff: scripted create → resume → drift → stale
npm run bench          # Session Handoff script overhead
```

`node scripts/health-check.mjs --help` is the on-demand, read-only health check (used in the private beta); it makes no network requests and changes nothing.

These scripts start real sessions and **send model requests with your login**; they are not part of the release checks: `bash scripts/live-demo.sh`, `npm run guardian:ab`, `npm run guardian:faults`, `npm run guardian:ui`.

The README's GIFs and screenshots come from `bash scripts/media/run.sh`, which records a real session (also with your login) and renders it; see [scripts/media/README.md](scripts/media/README.md).

## Docs

- [Changelog](CHANGELOG.md)
- [Compatibility record](docs/COMPATIBILITY.md)
- [Installation and rollback](docs/ROLLOUT.md)
- [Release process, readiness criteria and proposed metadata](docs/RELEASE.md)
- [Architecture](docs/ARCHITECTURE.md), [measured results](docs/RESULTS.md), [Context Guardian design](docs/CONTEXT-GUARDIAN.md), [M7 audit](docs/M7-AUDIT.md)

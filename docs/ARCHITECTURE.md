# Architecture

## Environment verified (2026-10-21)

| Item | Value |
|---|---|
| Claude Code | 2.1.304 (native install, `~/.local/bin/claude`) |
| Node.js / git / Python | 24.21.0 / 2.50.1 / 3.12.4 |
| Plugin APIs used | Plugin manifest, skills (`SKILL.md`, `${CLAUDE_PLUGIN_ROOT}`, `$ARGUMENTS`), marketplace manifest. Checked with `claude plugin validate`. |
| Mods API used | `claude-code.d.ts` (early access): `session.measure`, `$.session.usage`, `turn.complete`, `session.compact`, `session.end`, `$.prompt.read` and `$.prompt.fill`, `ui.render` (AbovePrompt, Pane), `$.ui.toast`, `$.command.register`, `atom`/`$.state`. Re-verified on 2.1.306 for milestone 2 |

## What is reused and what is built

| Need | Built-in capability | Why it isn't enough alone | Decision |
|---|---|---|---|
| Continue a conversation | `claude --continue` / `--resume` | Reloads the whole transcript (expensive, near-full context). It is tied to one machine and session, and doesn't check whether the repository changed meanwhile. | Complement it. A handoff is a compact, portable digest. |
| Shrink context | `/compact`, auto-compact | Summarizes inside the same session. No repository-state record, no drift check. | Complement it. Context Guardian recommends handoff or compact, and never runs either. |
| Persistent project facts | `CLAUDE.md`, auto-memory | Meant for durable facts, not one task's in-flight state. Writing task state there pollutes it. | Not used for handoffs. |
| Repository state | git | git is the source of truth. | Reused via read-only commands. Nothing is re-implemented. |
| Context and token metrics | `/context`, status line, Mods `$.session.usage()`, `turn.complete` usage | They exist, but don't show trend or alert. | Context Guardian builds on them and measures nothing itself. |

## Components

```
claude-dev-toolkit/
├── .claude-plugin/marketplace.json      local marketplace (lists installable plugins)
├── plugins/
│   ├── session-handoff/                 PRIORITY 1: plugin (skills + Node CLI, zero deps)
│   │   ├── .claude-plugin/plugin.json
│   │   ├── skills/handoff/SKILL.md      model writes the narrative, then 1 Bash call
│   │   ├── skills/resume/SKILL.md       1 Bash call, then act on the verdict
│   │   ├── scripts/handoff.mjs          CLI: snapshot | create | resume | list | prune
│   │   ├── lib/
│   │   │   ├── git.mjs                  allow-listed, read-only git runner
│   │   │   ├── snapshot.mjs             deterministic repository snapshot + fingerprint
│   │   │   ├── notes.mjs                notes parsing (line format / JSON) + validation
│   │   │   ├── redact.mjs               secret redaction + sensitive-path rules
│   │   │   ├── render.mjs               Markdown + machine-readable trailer
│   │   │   ├── compare.mjs              resume verdicts
│   │   │   ├── store.mjs                local store, 0600 files, retention
│   │   │   └── config.mjs               defaults < .claude/session-handoff.json < env
│   │   └── test/                        node:test unit + integration (disposable repos)
│   └── context-guardian/                PRIORITY 2: mod (TypeScript Mods API, zero deps)
│       ├── .claude-plugin/plugin.json   userConfig: thresholds, band, history, handoff command
│       ├── hooks/hooks.json             { "modules": ["./register.tsx"] }
│       ├── hooks/register.tsx           thin wiring: events → state → band / pane / toast
│       ├── hooks/core.ts                pure logic (thresholds, hysteresis, formatting)
│       ├── types/index.d.ts             $.state contract (numbers only, session-scoped)
│       └── test/                        core.test.mjs (node) · guardian.test.tsx (claude plugin test)
├── scripts/  demo.sh · bench.mjs · live-demo.sh · guardian-ab.mjs · guardian-faults.mjs · guardian-live-ui.py
└── docs/
```

The two components are independent: neither imports, calls or reads the other. Context Guardian only *suggests* the handoff command. When you press its button and the prompt box is empty, it fills in `/session-handoff:handoff`, and you press Enter. Without session-handoff installed, Context Guardian still works, and the button can be pointed at another command or hidden. Context Guardian's design, data sources and safety evidence are in [CONTEXT-GUARDIAN.md](CONTEXT-GUARDIAN.md).

### Division of labour (low-token design)

| Part | Who produces it | Cost |
|---|---|---|
| Branch, HEAD, upstream, ahead/behind, stashes, in-progress operation, changed files, line counts, fingerprint, recent commits, detected stack | Script (deterministic) | 0 model tokens; 0.25–0.5 s |
| Task, status, progress, decisions, questions, blockers, approvals, next steps, validation evidence | Model, from its own session context | ~500 output tokens |
| Drift verdict on resume | Script | 0 model tokens |

### Interfaces

**CLI** (`scripts/handoff.mjs`; exit 0 = ok, 2 = usage or validation error, 1 = unexpected):

```
snapshot [--json]                  create --notes <file|-> [--json] [--dry-run]
resume [--file <path>] [--json]    list [--json]      prune [--keep N]      common: --cwd <dir>
```

**Notes input.** The line format is the default, because the Bash safety check blocks JSON (braces next to quotes) inside a heredoc. A JSON object is also accepted.

```
task: …             (required)      decision: text | why         validation: command | result | evidence
status: …                           question: …                  approval: …
progress: …   (repeatable)          blocker: …                   next: …   (repeatable, ordered)
note: …                             "  indented line" continues the previous value
```

**Handoff file:** Markdown for humans and models, plus one trailer line `<!-- session-handoff:meta {json} -->` that holds `schema`, `createdAt`, `root`, `rootCommits`, `branch`, `head`, `fingerprint`, `operation`, and `files[{path, code}]`. `resume` strips the trailer before showing the handoff to the model.

**Resume verdicts**

| Verdict | Condition | Prescribed behaviour |
|---|---|---|
| `CURRENT` | Same path, branch, HEAD and fingerprint | Continue |
| `DRIFTED` | New commits on top of the recorded HEAD, a different uncommitted fingerprint, a changed in-progress operation, or the same history at a different path (a clone or worktree) | Report the drift, then continue carefully |
| `STALE` | Branch changed, the recorded HEAD is gone, or history diverged (reset, rebase, amend) | Stop and ask the user |
| `MISMATCH` | No shared root commit, or git and non-git mixed | Stop; don't use the handoff |

**Fingerprint:** a SHA-256 over HEAD, `status --porcelain=v2` (which includes index blob IDs, so staged content counts), and blob hashes of changed and untracked worktree files from `git hash-object` without `-w`. It is one-way, and no content is stored.

## Acceptance criteria (milestone 1)

| # | Criterion | How it is verified |
|---|---|---|
| A1 | A handoff can be generated from a sample project | Integration tests; `demo.sh`; `live-demo.sh` session A |
| A2 | A fresh session recovers the relevant state | `live-demo.sh` session B, a new `claude -p` process with no transcript: it restated task, status, decision, open question and next step, and flagged an outdated test result |
| A3 | Uncommitted changes are preserved | Byte-level digest of the work tree and `.git` (index included) before and after `create` and `resume`, in tests and in both demos |
| A4 | No secrets are exposed | `.env` contents and secrets placed in the notes are absent from the stored handoff and from session outputs (tests, demo, live demo) |
| A5 | Reproducible | Tests and demos run in temporary directories with an isolated git config (`GIT_CONFIG_GLOBAL=/dev/null`) and a private `HOME` and state dir |
| A6 | Token and time overhead measured | `bench.mjs` (script time and size); `live-demo.sh` (real token usage and cost from `--output-format json`). See RESULTS.md |
| A7 | Project-independent | No project names anywhere. Detects 20 stack markers. Works in non-git directories, empty repositories, detached HEAD, and mid-merge |

## Security risks and mitigations

| Risk | Mitigation |
|---|---|
| Secret values copied into a handoff by the model | Skill rule: refer to secrets by name. Notes are deep-redacted on input, and the rendered document is redacted again (known token formats, `KEY=value` assignments, URL credentials, bearer tokens, private-key blocks) |
| Secrets read from files | No file contents are ever read into output. Sensitive paths (`.env*`, keys, `.npmrc`, `.netrc`, credentials, tfstate, plus your own patterns) get no line counts |
| Credentials embedded in remote URLs | Userinfo is redacted from `git remote -v` output |
| Repository modification | The git runner allow-lists read commands and rejects `hash-object -w`, any `stash` other than `list`, and any `config` other than `--get`. Optional locks are off, so even the index stat cache is never refreshed. Tests prove repositories stay byte-identical |
| Code execution through git config | `--no-ext-diff --no-textconv` on every diff, so repository-configured diff drivers never run |
| Unsafe recovery after a mismatch | The resume skill forbids checkout, reset, stash, clean, pull and rebase. STALE or MISMATCH means stop and ask |
| Trusting old test results | Validation entries without evidence render as "Unverified". The resume skill requires re-running checks before claiming a pass |
| Approvals carried over implicitly | The resume skill states that pending approvals must be re-obtained in the new session |
| Data retention | Local only, `0600` files in a `0700` directory, default retention 20 per repository, `prune` command |
| Permission bypass | No `allowed-tools`, no `!`-injection, no hooks, no settings changes. Every command goes through your normal permission flow |
| Redaction gaps | Redaction is a backstop, not a guarantee: an unknown secret format in free text could pass. The skill instructions are the first line of defence. Review handoffs before sharing them |

## Compatibility constraints

- Requires Node ≥ 20 on `PATH`. The native Claude Code installer does not bundle a `node` the skill can call. Python was not chosen because Node is already required for mod work.
- Requires a reasonably recent git, for `status --porcelain=v2 --show-stash`. Tested on git 2.50; older versions are not yet verified.
- macOS and Linux are tested (macOS here). Windows needs Git Bash, or a manual `--notes <file>`, because of the heredoc.
- `${CLAUDE_PLUGIN_ROOT}` substitution in skill bodies is verified on 2.1.304 (live demo).
- The store is keyed by repository path. A moved checkout finds no handoff automatically; use `resume --file`, and the root-commit check still validates identity.

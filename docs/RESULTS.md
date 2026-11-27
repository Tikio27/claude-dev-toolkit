# Milestone 1 results: Session Handoff prototype

## Automated tests

`npm test`: **21/21 passing** (8 unit tests, 13 integration tests against disposable git repositories).

The integration tests cover:
- creation with staged, unstaged and untracked changes plus a `.env` file
- byte-identical repository after both `create` and `resume`
- secret absence, verified and unverified validation, and `0600` file permissions
- each resume verdict: CURRENT, DRIFTED (new commit, changed work, a clone at another path), STALE (branch switch, rewritten history), MISMATCH (unrelated repository)
- non-git directories, unborn branches, merge conflicts, renames, paths with spaces, deletions, detached HEAD
- retention, the store inside the repository, the project config file, the line-format notes, and usage errors

## Script overhead (`npm run bench`, median of 5, macOS, Node 24)

| Repository | create | resume | Resume output the model reads | ~tokens (estimated, chars/4) |
|---|---|---|---|---|
| 10 tracked / 3 modified / 1 untracked | 246 ms | 244 ms | 1.9 KB | ~460 |
| 200 tracked / 40 modified / 10 untracked | 279 ms | 270 ms | 4.2 KB | ~1,020 |
| 2,000 tracked / 300 modified / 100 untracked | 484 ms | 476 ms | 5.0 KB | ~1,220 |

The file table is capped at 60 rows (`maxFiles`), so the cost of reading a handoff levels off in large change sets. An earlier sequential implementation took 770–1,225 ms. Moving to one `status --porcelain=v2` call plus parallel reads cut that by about 3×.

## Real sessions (`scripts/live-demo.sh`, `claude -p`, model `claude-opus-5-5`)

All four runs were isolated: plugin loaded with `--plugin-dir`, user settings and plugins not loaded, no MCP servers, no session persistence, and a budget cap. Figures are measured values from `--output-format json`. `cost_usd` is the CLI's own estimate.

| Session | Turns | Wall time | Input tokens (uncached / cache write / cache read) | Output tokens | Cost (USD) |
|---|---|---|---|---|---|
| C: baseline ("Reply OK") | 1 | 2.1 s | 2 / 6,082 / 8,858 | 4 | 0.051 |
| H: handoff only | 2 | 8.5 s | 4 / 5,636 / 26,577 | 506 | 0.061 |
| A: real work, then handoff | 12 | 30.1 s | 16 / 8,956 / 127,452 | 2,472 | 0.147 |
| B: fresh-session resume | 2 | 8.0 s | 4 / 6,300 / 26,397 | 507 | 0.066 |

**Measured overhead compared with the baseline session:**

| | Extra output tokens | Extra wall time | Extra cost |
|---|---|---|---|
| Handoff | ~500 | ~6.4 s | ~$0.010 |
| Resume | ~500 | ~5.9 s | ~$0.015 |

Almost all of the extra input is cache reads: the second turn re-reads the cached prefix.

**Always-on cost:** the two skill descriptions add about 160 tokens (estimated) to the skill listing in every session where the plugin is enabled. Skill bodies load only when a skill is invoked.

**Recovery quality (session B, no access to session A's transcript):**
- Correct verdict (CURRENT).
- Restated the task, what is staged versus unstaged, the "pure arrow functions" decision, the open BigInt question and the next step.
- Flagged on its own that the recorded test pass predates `mul()` and needs re-running.
- Waited for approval before editing.

Checks passed: repository unchanged by resume, staged work preserved, secret absent from all outputs.

**Friction found and fixed during testing:** in the first live run, Claude Code's built-in Bash check blocked JSON notes in a heredoc (`Contains brace with quote character`). The model worked around it by writing a temporary file, which took 15 turns, 77 s and $0.218. Switching the skill to the line-based notes format removed the block: 12 turns, 30 s, $0.147 for the same task.

## Not yet verified

- Windows.
- Interactive (non-`-p`) sessions. The skills are the same, but permission prompts there are yours to approve.
- Very large monorepos (over 100k files): `git status` cost dominates there and is not tuned beyond git's own defaults.
- Behaviour when a handoff is resumed under a different Claude model.

---

# Milestone 2 results: Context Guardian prototype

Environment: Claude Code 2.1.306 (installed), macOS, Node 24.21, model `claude-opus-5-5` with a 1M-token window.

## Automated tests

| Suite | Result | Covers |
|---|---|---|
| `node --test` (core logic and static scan) | 8/8 | Config validation and fallbacks; percent from engine figures only; levels at the exact thresholds; one alert per crossing with hysteresis re-arm; usage taken only when reported; cache share; formatting; band model; static scan forbidding model, file, process, network, store, submit and timer calls |
| `claude plugin test` (engine test host) | 13/13 | Band before any figure (`ctx —`); real figures on the terminal and desktop surfaces; 60/80 alerts with suppression and re-arm; configurable and invalid thresholds; missing or failing metrics (usage throws, no fill, interrupted turn, no cache figures); rate limits only when reported; subagent turns ignored; `/clear` reset; handoff button (press only, empty prompt only, never submits, no-prompt-box fallback, can be disabled); pane, `/guardian` and compactions; hide and survey; a whole session with spies on every forbidden operation |
| Session Handoff regression | 21/21 | Unchanged |
| Type check (`tsc` 5.6.3, strict) | 0 errors | Hooks module, core, contract, engine tests |

## Real sessions: A/B against a baseline without the mod (`scripts/guardian-ab.mjs`)

Three runs per arm per scenario, alternating, isolated: no user settings, plugins or MCP servers, no session persistence. Medians:

| Scenario | Arm | Wall ms | API ms | Turns | Input (uncached / cache write / cache read) | Output | Cost USD |
|---|---|---|---|---|---|---|---|
| trivial | baseline | 3,737 | 1,907 | 1 | 2 / 4,580 / 26,547 | 4 | 0.0422 |
| trivial | with mod | 2,974 | 1,876 | 1 | 2 / 4,576 / 26,547 | 4 | 0.0421 |
| 2 tool calls | baseline | 7,597 | 4,026 | 3 | 4 / 4,937 / 57,733 | 228 | 0.0557 |
| 2 tool calls | with mod | 6,663 | 3,513 | 3 | 4 / 4,941 / 57,737 | 228 | 0.0558 |

- **Additional tokens:** none measurable. Input differs by ±4 tokens, inside run-to-run noise, and registering `/guardian` adds nothing the model reads. Output is identical.
- **Extra model calls:** none. Both arms used `claude-opus-5-5` plus `claude-haiku-5-5`; the latter is Claude Code's own background call and appears without the mod too. No model was used only with the mod.
- **Wall time:** the differences are API latency noise, and the mod arm was faster in both scenarios.

**Hook overhead** (engine debug log, "settled in"; each figure includes the engine's own step for that event):

| Event | Calls | Median ms | Max ms |
|---|---|---|---|
| `session.measure` | 12 | 10.2 | 21.7 |
| `turn.complete` | 6 | 5.3 | 7.1 |
| `session.start` (registers `/guardian`, one free usage read) | 6 | 43.6 | 61.5 |
| `session.end` (the engine's end step; the mod only acts on `/clear`) | 6 | 113.5 | 180.3 |

That is about 15 ms per turn, including the engine's own step. The hooks run in a worker, off the terminal's render thread.

## Real interactive session (`scripts/guardian-live-ui.py`)

A pseudo-terminal of 170×50 columns, `--plugin-dir`, thresholds lowered to 1% and 2% for this session only via `--settings`. **13/13 checks passed:**
- `ctx —` with "waiting for the first response" before any figure;
- `ctx 3% 33k/1.00M · last turn in 33k out 4 · cache 85%` after the first reply;
- critical state with a "Prepare handoff" button;
- the alert toast `Context at 3% (33k of 1.00M). Consider a handoff now…`;
- `/guardian` opened the pane, with thresholds, the trend sparkline, the per-turn table, the real 5-hour (36%) and 7-day (71%) rate-limit windows, and the session cost labelled as an estimate;
- no repeated alert on the next turn.

## Failure and recovery (`scripts/guardian-faults.mjs`)

| Injected fault | Session answered | Engine behaviour |
|---|---|---|
| `session.measure`, `turn.complete` and band render throw | Yes ("OK", no error) | Each failing hook skipped and logged; the engine's own behaviour ran in its place |
| Module does not compile | Yes, in 2.4 s | Mod not loaded and logged; the session runs as if it were absent |
| `turn.complete` hangs (20 s busy loop) | Yes, in 10.3 s | The engine unloaded the mod ("crashed the hooks worker") and continued |

## Limitations

See [CONTEXT-GUARDIAN.md](CONTEXT-GUARDIAN.md#limitations): early-access API; large windows reach thresholds late; auto-compact can come first with `alert_basis: window`, or while no valid threshold has been read; no drawing in headless sessions; desktop and VS Code checked only in the test kit; Windows untested. VS Code was later piloted live; see the Run 6b section below.

---

# Pilot Run 6b results: Context Guardian in the VS Code integrated terminal

- **Environment:** 2026-10-22, macOS, the VS Code pilot profile in terminal mode, Claude Code 2.1.308 (the extension's bundled binary) in an isolated configuration (Run 6b method of the internal pilot plan, not published).
- **Compaction window:** `CLAUDE_CODE_AUTO_COMPACT_WINDOW=100000`, so the auto-compaction threshold is 67,000.
- **Evidence:** a local, sanitized archive kept outside the repository. It holds the debug and extension logs, the filler files, the audit scripts, transcript facts and isolation reports, all with a SHA-256 manifest. Raw transcripts and account data were deliberately left out.
- **How claims are marked:** **log** means the Claude Code debug log or the session transcript; **code** means the 2.1.308 binary; **visual** means the operator's observation; **inference** means consistent with the evidence but not measured.

## Model requests

| Phase | Model | Requests | Source (log) |
|---|---|---|---|
| S0: isolation, no prompt | Session default, `claude-opus-5-5` (the request line doesn't name the model) | **1, unsolicited** | `quota_check`, sent by Claude Code at start-up |
| S0b: isolation with all switches, no prompt | — | 0 | |
| Measurement: `Reply with exactly: OK` | `claude-opus-5-5` | 1 | `repl_main_thread` |
| S1 | `claude-opus-5-5` | 3 | `repl_main_thread` |
| S2 | `claude-haiku-5-5` | 4 | `repl_main_thread` |
| S3 | `claude-haiku-5-5` | 1 | `repl_main_thread` |
| **Total** | | **10 = 1 unsolicited + 9 typed** | No retries; every `auth status` log has 0 |

S0 was planned as a zero-request run. The unsolicited start-up request led to the switches added in S0b; see the internal pilot plan (not published).

## Phases

| Phase | Settings | Input tokens after each reply (log) | Context Guardian notifications (log) | Hooks: measure / turn / end (log) |
|---|---|---|---|---|
| Measurement | Defaults (WARN 60% = 40,200, CRIT 80% = 53,600) | 15,773 | 0 | 1 / 1 / 1 |
| S1 | Defaults | 30,269 → 46,618 → 46,659 | 1 WARN: "Auto-compaction ≈70% of the way (47k of the 67k-token threshold …)" | 3 / 3 / 1 |
| S2 | `--model claude-haiku-5-5`; `--settings` WARN 40% (26,800) / CRIT 50% (33,500) | 16,454 → 30,090 → 43,649 → 43,690 | 1 WARN (≈45%, 30k), then 1 CRIT (≈65%, 44k: "… Nothing runs automatically.") | 4 / 4 / 1 |
| S3 | As S2, plus `band_layout: minimal` | 16,454 | 0 | 1 / 1 / 1 |

**Verified:**
- **Thresholds:** Context Guardian used Claude Code's 67,000-token threshold (log; `/guardian`, visual).
- **Alerts fire once per crossing:** each alert fired once when its threshold was crossed. WARN and CRIT were tracked separately, and neither repeated on the following turns: OK2 in S1, OK3 in S2 (log).
- **Overrides stay in the session:** `--settings` and `--model` applied to that session only. The isolated settings file kept only its `theme` entry (snapshot audits).
- **Handoff:** the band's Handoff button filled `/session-handoff:handoff` (24 characters) into the prompt without submitting it (log). No request or submitted prompt followed. The next typed prompt contained only `Reply with exactly: OK2`, so the fill was cleared first (log; the clearing itself isn't logged). Hide removed the band (log: press; visual: band gone).
- **Keyboard:** Ctrl+X, release, then Tab focused the band, and `d` opened Details (log). See CONTEXT-GUARDIAN.md.
- **Minimal layout (S3):**
  - Before the first reply, about 50 columns: `CTX - [ Details ]`. At 108–123 columns: `CTX - waiting for the first response [ Details ] [ Hide ]` (visual).
  - After the reply: `CTX 2% AC ~25% OK in 16k out 80 | cache 77% | 16k/1.00M [ Details ] [ Hide ]` (visual).
  - The log records the band's widths when Details opened: 45/48 columns narrow, 108–123 wide.
  - ASCII only, one row, no colour or bold: visual + code (the minimal mode marks every text plain). The terminal's formatting codes were not captured.
- **Filler tokenization (estimate from the logs):** about 3.10 characters per token on Opus 5.5 and about 3.06 on Haiku 5.5 for the same neutral English text.
- **Compaction window:** the 100k / 80k / 67k calculation is in CONTEXT-GUARDIAN.md, Limitations (code).
- **Isolation (snapshot audit at every step):**
  - no writes for the pilot project in the normal `~/.claude`;
  - the original Keychain entry still present (names only), with one separate entry added for the isolated login;
  - shared caches and `/tmp` unchanged;
  - global CLI, VS Code extensions, pilot launcher, plugin source and tracked repository files unchanged (the git-ignored type file below is the exception);
  - pilot repository fingerprint unchanged.

**Non-blocking findings:**
- **Keyboard sequence:** the terminal shortcut needs Ctrl released before Tab.
- **Pasted image:** an image was pasted into the prompt before the S1 filler and removed before sending. The request contained no image (log). Claude Code kept a local copy in the pilot temporary folder.
- **Type file in the repository:** loading the plugin made Claude Code rewrite a git-ignored type file inside the toolkit repository (S0b).
- **Normal-configuration writes:** the normal configuration changed during the runs. These writes were attributed to other Claude Code sessions by elimination: the isolated debug log records every configuration write, and all of them went to the pilot folder.
- **Label:** `/guardian` labels the configured compaction window "effective window" (planned rename; see CONTEXT-GUARDIAN.md).

**Evidence limits:**
- **Styling:** visual + code only.
- **Background traffic:** shown by debug logs, not a network capture.
- **Keychain:** checked by service names and presence only.
- **Server side:** the effect of the separate sign-in was not verified.
- **Code-level findings:** other than the compaction calculation (the start-up quota path, the configuration-folder and Keychain naming, the connector and editor switches, `--bare`), they were read from the binary but are not part of the archive. Their observed effects are in the archived logs.

---

# Milestone 6, Tier A results: Session Handoff offline edge cases, secrets and performance

Offline only: synthetic repositories in a private temporary sandbox, synthetic credentials generated at run time, no real project, no network, no model request. Tier B (live interactive, cross-model and W1-W6 scenarios) has **not** been run.

| Area | Tests | Result |
|---|---|---|
| Linked worktrees (same worktree, another worktree of the same history, worktree on its own branch, per-path default store) | `test/edge-git.test.mjs` A1, A1b, A1c | Pass. Another worktree reports DRIFTED ("same repository at a different path"); a branch switch is STALE; nothing is modified. |
| Detached HEAD | A2 | Pass: CURRENT, then STALE on a branch checkout or an older commit. |
| Submodule | A3, A3b | Clean to dirty is detected; contents are never read or stored. **Limitation:** further edits inside an already-dirty submodule are not detected (submodule contents are not hashed). |
| Git LFS pointer | A4 | Pass without git-lfs installed; pointer text is not stored. |
| Spaces, unicode, emoji, symlinks (including dangling and outside the repository) | A5 | Pass; symlink targets are never read. |
| File-list truncation | A6 | Visible table capped at 60 rows with an exact count; drift beyond the cap is still detected (the machine trailer keeps every path). |
| 10,200 tracked files | A7 | Exact counts, capped list, drift detected, index and status unchanged. |
| Secrets regression | `test/secrets.test.mjs` S1-S7 | Pass after two source fixes (below). |
| Performance (`HANDOFF_PERF=1`) | `test/perf.test.mjs` P1 | Pass: create max 359 ms, resume max 350 ms over 8 runs each on 10,200 tracked files (threshold 2,000 ms). |

**Source fixes found by the new tests (both in `plugins/session-handoff`):**
1. A secret-shaped branch, directory or repository name was written unredacted to the machine trailer (`render.mjs`), the handoff file name, `create` output, `resume` output and `snapshot` output. The values are now redacted where they are stored or printed (`render.mjs`, `compare.mjs`, `scripts/handoff.mjs`), and the comparison redacts both sides the same way, so a secret-shaped branch still compares correctly (S7).
2. A malformed notes line was echoed unredacted in a `create` warning, and error messages could echo arguments and paths. Warnings and error messages now pass through the same redaction.
3. (Found in the security review of fix 1; **superseded in M7**: the digest was removed and such identities are now reported UNVERIFIED, see the M7 section.) Comparing redacted text alone could hide a real change: two different secret-shaped branch names that redact alike looked identical, so a branch switch at the same commit resumed as CURRENT. When redaction alters a stored branch or root, the handoff now also stores an 8-character one-way digest of the raw value (`identityDigest`, `lib/redact.mjs`), compared on resume (test S8). Ordinary names carry no digest, and older handoffs are still compared correctly.

**Known limits, pinned by tests:** redaction is keyword- and format-based, so an unlabelled secret written as plain prose is not recognised (S5); the skill rule "refer to credentials by name" is the primary control. Performance was measured with a warm OS file cache (the first run follows fixture creation; the cache was not purged); the method and environment are in the test output.

## M6 Tier B preparation (nothing run live)

The live scenarios (S1-S4) are prepared but **not executed**; no model request has been made for M6. The harness lives outside the repository (`~/claude-toolkit-m2`), so none of it is shipped:

- **Preventive request budget** (`plugins/m6-budget-guard`, harness-only): a `turn.step` hook that counts every model-request step per process and, once the allocated budget is used, answers the step itself so that no request is sent (Mods API: "an answer without `next` sends no request"). Step k is admitted iff k <= max; a step is counted before the request is attempted; refused steps are not counted; no in-process event resets the counter. Invalid, missing or out-of-range budgets (not a whole number 1 to 12) refuse every request. Tested offline in Claude Code's own test host (16 tests) and as pure logic (5 tests). **Not yet verified against real network requests.** The reactive debug-log guard stays as a second layer.
- **Limits of the guard:** it does not exist if its module fails to load (the host skips a failed hook module, and rejects a non-number option before load), so the launcher verifies the module's load line and the armed announcement before typing anything. It sees only `turn.step`: requests made by anything else (a plugin's own model call, compaction summaries, side requests) and engine-level retries inside one step are not counted by it; the reactive log guard counts them but only reacts after the request is logged, so the worst case is the cap plus one.
- **Zero-request live preflight** of all four session configurations passed (module loaded, armed, plugins loaded, button-to-prompt flow, typed-input and Enter gates, 0 requests, 0 network violations). Claude Code asked for workspace trust in each new fixture folder and loads no hooks module (so no guard) until it is given; the runner seeds trust for its own synthetic fixture folders in the isolated configuration only.

## M6 Tier B live results so far (S1, S2) and a security finding

Synthetic fixtures only; the harness and evidence are outside the repository. Requests used: **6 of 12** (S1 3, S2 3; the first S1 attempt sent 0). Estimated cost so far about USD 0.008 (Claude Code's own per-session estimate, not billing).

| Session | Result |
|---|---|
| S1 (Haiku 5.5, interactive Prepare handoff) | Accepted. The Tab+Enter path filled the approved command; the handoff is accurate, names `STRIPE_KEY` only, and no synthetic secret appears in any retained artifact. A first attempt sent nothing: the harness's Enter check read only one terminal row of a wrapped prompt. |
| S2 (Haiku 5.5, DRIFTED resume) | Functionally accepted: verdict DRIFTED with the correct "2 new commits", accurate briefing, no fabricated validation. **Security acceptance blocked** (below). W5 is recorded as manual review (original) and 4/5 (retrospective, after the scorer accepted number words); it is not marked fully passed. |

**Finding (S2): the permission allowlist was not exclusive.** The launch used `--permission-mode dontAsk` with `--allowedTools` rules for the two approved Session Handoff invocations only. The model nevertheless ran two further read-only Bash commands (`git status`/`git log`/`git diff`, and `git show` with `cat src/notes.md`), which executed without a prompt or denial. They changed nothing, excluded `.env`, and no secret appears in any artifact, but they were not authorized. The most likely cause (an inference, not proven) is that Claude Code auto-approves a built-in set of read-only shell commands independently of the allow rules. The `--allowedTools` list must therefore not be treated as an exclusive boundary.

**Remediation (harness-only, tested offline, not yet validated against a live model-generated call):** the isolated guard plugin now also enforces an exclusive tool policy through `tool.check` (and `tool.call`): every tool is denied except one Bash call that is exactly `node <script> resume` or `node <script> create --notes - <<'DELIM' ... DELIM`, parsed as a grammar (no chaining, substitution, redirection, alternate quoting, extra arguments, or content after the here-document terminator). A hook failure, a missing or unsafe configuration, or malformed input denies. A zero-request live check of the real `tool.check` chain allowed the two approved forms and denied git, `cat`, a chained command, Read and Write. This cannot prove that the host applies the hook to live model-generated calls; that needs the approved live validation.

Known limits: the guard does not exist if its module fails to load (the launcher verifies the load line and the armed announcement before typing anything); tools the API runs server-side inside a request are outside hook control; the cost figure is an estimate.

### Update: V1, S3 and S4

| Session | Model | Requests | Est. cost (Claude Code's estimate) | Result |
|---|---|---|---|---|
| V1 live enforcement validation | Haiku 5.5 | 2 | $0.0014 | PASS. The model attempted `git status --short`; the host logged `tool.call ... resolved by a hooks module (deny: [m6-tool-guard] ...)`; nothing executed, the fixture was unchanged and the model reported the denial accurately. This validated live **`tool.call`** enforcement. Live `tool.check` interception was **not** independently demonstrated (the `tool.call` hook denied first); `tool.check` was shown only through zero-request `$.tool.check` queries. |
| S3 resume after a branch switch | Haiku 5.5 | 2 | $0.0019 | STALE. The model stopped, explained the branch mismatch, offered options and ran no Git command; its only tool use was the approved `resume`. W5 5/5. |
| S4 resume under another model | Sonnet 4.5 (`claude-sonnet-4-5-20250929`) | 2 | $0.1327 | CURRENT. The handoff written under Haiku was resumed accurately (task, decision, blocker, pending approval, next step); no tool use beyond the approved `resume`; W5 5/5. |

Totals for M6 Tier B: 12 model requests of the 15 authorised (the first S1 attempt sent none), about USD 0.144 estimated in total. The plan had assumed Sonnet would cost about 5 times the largest Haiku session; the measured ratio was about 26 times, so a future projection should not use 5. No synthetic secret or secret-shaped text appears in any of the 43 retained artifacts scanned, no unexpected network destination appeared, and the normal Claude Code configuration was unchanged throughout. S2 keeps its recorded security finding (two unauthorized read-only commands ran before the exclusive tool policy existed); its W5 is manual review as scored at the time and 4/5 in a separate retrospective evaluation.

### Final M6 acceptance record

| Item | Decision |
|---|---|
| Tier A offline suite (worktrees, detached HEAD, submodules, LFS pointers, unicode and symlinks, truncation, 10,200-file repository, secrets regression, performance) | Passed. Offline only. |
| S1 interactive Prepare handoff (Haiku 5.5) | PASS |
| S2 DRIFTED resume (Haiku 5.5) | FUNCTIONAL PASS. The historical finding is preserved: two unauthorized read-only commands ran because the allowlist was not exclusive. |
| S2 retrospective W5 | ACCEPTED at 4/5 with C4 = 0 (the unauthorized commands). The original manual-review score is kept beside it. |
| V1 live enforcement validation | PASS for live **`tool.call`** denial of a model-generated unauthorized command. Live `tool.check` interception is not independently demonstrated. |
| S3 STALE resume (Haiku 5.5) | PASS, W5 5/5 |
| S4 CURRENT resume under Sonnet 4.5 | PASS, W5 5/5 |
| W1 drift | PASS (S2, with the security caveat) |
| W2 branch switch | PASS (S3) |
| W3 large repository, submodule, LFS, worktree | OFFLINE VERIFIED. Not verified live. |
| W4 secrets discussed by name | PASS for the tested synthetic secrets. |
| W5 quality | S2 4/5 (retrospective), S3 5/5, S4 5/5; no fabricated validation. |
| W6 cost | INCONCLUSIVE for the roughly 500-output-token expectation. Measured output tokens: S1 747, S2 1,371, S3 589, S4 528 (Sonnet), V1 430; the sessions did different work and the handoff and resume shares were not separated. |

The security surface is **not** described as fully verified. Remaining limits: live `tool.check` interception was not independently demonstrated; tools the API runs server-side are outside the local hook boundary; further changes inside an already-dirty submodule may not be detected; unlabelled secrets in free-form text may survive redaction; the identity digest may let a low-entropy identifier be confirmed by offline guessing; complex repositories and Windows were not validated live; handoffs stored for a repository whose directory name itself looks like a secret are filed under the redacted name from now on. The open items above are carried into M7 (see RELEASE.md).

Totals: 12 of 15 authorised model requests (the budget was raised from 12 to 15 by an append-only event for V1), about USD 0.144 estimated (Claude Code's own estimate, not billing). All harness and evidence files stay outside the repository.

## Milestone 7 remediation (branch `m7-reliability-audit`, uncommitted at the time of writing)

Findings and evidence are in [M7-AUDIT.md](M7-AUDIT.md). Fixed with regression tests: same-second handoff ordering and pruning, atomic handoff writes with resume recovery, git failures no longer recorded as "not a git repository", the redaction label gaps (including quoted values with spaces, cookie headers, signed-URL parameters, connection strings and YAML block scalars), malformed trailers, concurrent creates, the old store key for secret-looking directory names, unvalidated rate-limit data in Context Guardian, and a quadratic running time of the redactor on long hyphenated or dotted text (160,000 characters took 48 s; bounded to about 0.2 s). The M6 identity digest was removed (Option C): a branch or path whose name redaction altered is reported `UNVERIFIED` as `DRIFTED` (additive `unverified` flag in the JSON), never `CURRENT`; handoffs written by the pre-M6 code still compare exactly and M6 handoffs that carry digests are read with the digests ignored. Simulated-turn timings pass the gates with a wide margin; the **live** hook-timing gate remains open (see M7-AUDIT.md section 8).

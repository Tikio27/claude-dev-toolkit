# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/) (0.x: anything may still change).

## [0.2.1] - 2026-11-27

Prepares both plugins for the Claude plugin directory. No change in behaviour.

### Changed
- Context Guardian: relative imports between the hooks modules no longer carry a `.ts`/`.tsx` extension (`./core`, `../types`), the form Claude Code's module loader and its type check (`moduleResolution: bundler`) accept. `claude plugin validate --strict` failed on 0.2.0 with one `TS5097` warning per import; it now passes. Checked on Claude Code 2.1.332: strict validation, the 128 plugin-host tests, and a live session with `--plugin-dir` (all events registered, `/guardian` listed, no hook failed).
- Node unit tests load the hooks through a test-only resolver (`test/support/ts-resolve.mjs`, passed with `--import` by `npm test`) that tries `.ts` and `.tsx` for an extensionless relative import. Production code never loads it.

### Added
- An icon for each plugin (`.claude-plugin/icon.png`, 1024 px; SVG sources in `docs/assets/icons/`).
- An install section in each plugin's README.
- `npm run validate:directory`: `claude plugin validate --strict` for each plugin, the check the directory asks for before a submission.

### Fixed (tooling)
- Release check: accepts the line `✔ These checks found nothing to report` that Claude Code 2.1.332 prints when a plugin's directory checks are clean (both plugins now have an icon). An entry listed under it is still refused.

## [0.2.0] - 2026-11-27

First release after the private beta of `0.2.0-rc.3` (Claude Code 2.1.329 and 2.1.332, macOS, two of the maintainer's projects, real daily use; closed by owner decision). The plugins' behaviour is that of `0.2.0-rc.3`; this release adds licensing and identity metadata and corrects the tooling and documentation found in the beta.

### Added
- MIT `LICENSE` (Copyright (c) 2026 Tikio27); `license` and `author` in both plugin manifests and in `package.json`; the marketplace owner is Tikio27 (was a placeholder).
- Health check: Claude Code 2.1.332 is a verified version, with the scope of what was verified (tests, validation, the private beta); COMPATIBILITY.md records 2.1.329 and 2.1.332.

### Fixed (tooling and documentation)
- Health check `INST`: local- and project-scope installs are judged inside their own project (they were all reported "installed but disabled"; see the rc.3 entry below).
- Beta procedure: debug logs are created `0644` by Claude Code 2.1.329 and later (`chmod 600` them after each session).
- Private project names removed from the documentation (now Project A, B and C).
- Release check: reads the Claude Code 2.1.332 validator output (a `Provides:` section, a type check per hooks module whose only accepted finding is the known host-config `TS5097`, and a second pass over the hooks during marketplace validation). It still fails closed: any other TypeScript error, an unexpected skill or module, a call list repeated within one pass or differing between passes, and the earlier output format all keep their checks.
- Context Guardian types: the history-export failure `reason` includes `unanswered`, which `$.ui.copy` can return on Claude Code 2.1.332 (a type error in the strict type check; at runtime it was already shown as "the copy failed").

### Known limitations (unchanged, documented)
- Live hook timings are above the offline baselines (accepted in the beta; no lag noticed); `turn.complete` performance exception from M7; the wall-clock timing tests can fail under heavy machine load (exact wave-count checks stay exact); best-effort redaction; history not lossless across several windows; VS Code surfaces, Linux and Windows not verified by recorded runs.

## [0.2.0-rc.3] - private release candidate, vNext (not public; not tagged)

Stabilization after the controlled pilot of `0.2.0-rc.2` (Claude Code 2.1.318, macOS; no HIGH or MEDIUM finding). Version fields are `0.2.0-rc.3`. No new feature; permission gates, history storage format and options are unchanged.

### Fixed
- Context Guardian: the compaction-count alert said "1 compactions observed" (English) and "1 compactaciones observadas" (Spanish); it now uses the singular for one ("1 compaction observed", "1 compactación observada").
- Context Guardian: after a successful **Clear history** the History view no longer shows the earlier "Copied N records … to the clipboard" line (it described records that were gone). When the clear fails, the line stays, since the records are still there.

### Changed (documentation)
- Session Handoff permissions (Session Handoff README, toolkit README, ROLLOUT, COMPATIBILITY): on 2.1.318 the Bash dialog has four options; answer 1 (Yes, once) or No, and never "don't ask again for: node \*" (a broad rule) or "switch to auto mode" (later commands may run with no dialog). Claude Code itself allows a few read-only commands such as `node --version` with or without rules; the pilot found that the two documented rules change only `create` and `resume`.
- Update (toolkit README, ROLLOUT, Context Guardian README, COMPATIBILITY): the local-folder update steps (move the source folder, `marketplace update`, `plugin update`), rehearsed for rc.1 → rc.2 and rc.2 → rc.3 with options, rules, history and handoffs kept; no longer listed as untested.
- Uninstall (toolkit README, ROLLOUT, Context Guardian README, COMPATIBILITY): uninstalling removes the plugins' options (`pluginConfigs`), so a reinstall starts with the defaults and history is off again; the history store, handoffs and hand-added permission rules are kept.

### Tests
- Updated: the expected compaction-count text (it asserted the defect) and the toast-count filters, which now match both forms so no count check becomes vacuous.
- Added: singular and plural wording in both languages; Clear history success (export line removed) and failure (export line kept, failure toast).
- M7-05: an exact check of the dependent engine-call depth that does not depend on call durations (every engine call is held and released in 20 ms waves; 3 for `turn.complete`, 5 with the context-token alert armed, `session.measure` fully sequential), added next to the unchanged wall-clock measurement and thresholds. It assumes calls issued together reach the host within 20 ms; if that fails it can only fail spuriously, never pass wrongly.
- The threshold-oscillation fault test has an explicit 30 s harness timeout (the kit's default 5 s is a harness limit, not a performance threshold) and logs its elapsed time; its assertion is unchanged.
- Health check `INST`: local- and project-scope installs are checked only for the projects given with `--project`, and their enabled state is read by listing the plugins inside that project (Claude Code reports them as disabled when listed from elsewhere, observed on 2.1.329; this gave a false "installed but disabled" MEDIUM for every local install). Result ids carry the project label (`INST-context-guardian-project-1`).
- M7-05 wall-clock check: the 80% slope bounds are rounded to one decimal, like the measured slope they are compared with, so an exact match (2.4 against `3 * 0.8` = 2.4000000000000004) no longer fails on floating-point rounding. Thresholds unchanged; under heavy machine load these wall-clock checks can still fail spuriously (beta finding F-001), while the wave-count check above stays exact.

## [0.2.0-rc.2] - private release candidate, vNext (not public; not tagged)

Documentation corrections from the isolated installation rehearsal of `0.2.0-rc.1` (Claude Code 2.1.317 and 2.1.318). Version fields are `0.2.0-rc.2`. **No functional change:** the plugins' code, permission gates, history storage and tests are identical to `0.2.0-rc.1`; the only change outside documentation and version fields is the health check's version-scope text.

### Fixed (documentation)
- Session Handoff permissions (Session Handoff README, toolkit README, ROLLOUT, COMPATIBILITY): on 2.1.317 and 2.1.318 a plugin installed from a local marketplace runs from the marketplace's source folder, not the registry's `installPath`, so rules written with the `installPath` never match (you keep being asked). The docs now say how to read the effective path from the permission dialog, give the two exact `create` and `resume` rules with that path, and warn against the dialog's "don't ask again for: node \*" option and every broad `node` rule.
- Installation behavior: on 2.1.317 and 2.1.318 the source folder is read (`readFromFolder`), so it should stay a clean, unchanged checkout; the earlier "changes to the source folder do not reach the installed copy" holds for 2.1.309 only.
- Context Guardian history lifecycle: off by default; when on, persistent local storage in its own store file; kept through disable, uninstall and marketplace removal; shown again after a reinstall; Clear history is the supported deletion (use it before uninstalling). Separated from Claude Code's own session data.
- Context Guardian prints "14 userConfig options not yet set" (was documented as 11).
- COMPATIBILITY: a verified installation section for 2.1.317 and 2.1.318; the VS Code result marked as user-reported; unverified extension versions, hosted marketplaces and plugin updates listed.

### Changed
- Health check: the verified-version scope for 2.1.317 and 2.1.318 now names the real-model check, the user-only gating and the install rehearsal, and still says the VS Code surfaces are not re-verified.

## [0.2.0-rc.1] - private release candidate, vNext (not public; not tagged)

Version fields are `0.2.0-rc.1`. Not installed in any project; the private beta continues on `0.1.0-rc.2`.

### Added
- Context Guardian Help leads with **Diagnostics** (what is missing, out of date or misconfigured, each with what to do) and **Data sources** (every figure's class, OBSERVED, DERIVED, ESTIMATED or UNAVAILABLE, with its source and event-based freshness). The glossary entries now give source, calculation, how to read it, limits and an example; new entries for turn time, the trend and diagnostics. `/guardian diagnostics` (also `sources`, `status`) opens Help. When something needs action, Full mode leads with one line naming it. No hook does more work; no request is made; figures, alerts and thresholds are unchanged.
- Context Guardian **Spanish** (`language: es`; English stays the default and the fallback for any missing text): band, pane, Help, glossary, diagnostics, data sources, alerts and notices. The Spanish band never shows less than the English one at the same width.
- Context Guardian **configuration guide** (`/guardian setup`), read-only: each option's current value and status, a recommendation only where a value is invalid or does not work in this setup, the scope (user settings: every project) and the exact `/config` line to type. It never changes settings.
- Health check: Claude Code 2.1.317 and 2.1.318 are verified versions, each with the scope of what was verified in the report; the version that wrote a debug log is checked when the log records it (`LOGVER`); Context Guardian options in the settings files are checked against the manifest's schema (`CFG-OPTIONS`).
- Context Guardian **session timer** in the pane: elapsed (wall clock since start, `/clear` or a resume) and active (the reported lengths of completed turns, added up; not keyboard activity), `HH:MM:SS`. It redraws once a second only while the pane is shown and its view shows the timer; it continues across a module reload of the same session.
- Context Guardian **session history**, opt-in (`history_enabled`, off by default; `history_days`, 30 by default): per conversation, start, elapsed and active time, turn count, token sums, compactions and how it ended, under salted hash ids (never prompts, responses, paths or session ids), in Context Guardian's own store file. Saved at most once a minute when something changed and at the end of a conversation; never from the `turn.complete` handler. `/guardian history` shows earlier conversations of this project, what is saved, where and for how long, and **Clear history** (with a confirmation). Recovery: invalid records are dropped and counted; an unreadable history value is replaced at the next save, with a notice; a history written by a newer schema is never written over; a store Claude Code refuses suspends history until restart (at most one failed call per plugin load, no retry loop).
- Health check `CG-HISTORY`: whether Context Guardian's store file parses, its size, mode and record count (never its contents).
- Context Guardian **history export**: Copy JSON / Copy CSV in `/guardian history` (or `/guardian history export json|csv`) puts this project's saved records on the clipboard, only when asked: the stored fields with a schema version (JSON adds a definition of every field; CSV is RFC 4180). Never the salt, a path, a raw id, a prompt or a response; nothing is written to a file or sent anywhere.

### Fixed
- Changing a Context Guardian option mid-session (which makes Claude Code reload the plugin and run `session.start` again) no longer resets the observed counters or re-arms the token and compaction alerts of that session.
- Health check `CFG-OPTIONS`: options in project settings are reported as ignored (`CFG-OPTIONS-PROJECT`), because Claude Code does not read plugin options there; only the user settings are validated.

### Changed
- Context Guardian: the Turns legend says the rows are kept for this session only (it said "nothing is saved", which history makes untrue). The Strip mode has a fifth fact (the timer). The Sections picker gains History only once history is on or something is saved.
- Release check: the allowed Context Guardian engine calls gain `$.clock.every`, `$.clock.after`, `$.ui.panes`, `$.store.get`, `$.store.set`, `$.store.delete` (Phase 5) and `$.ui.copy` (Phase 6, the export); `$.store.keys`, `$.clock.sleep`, files, processes and the network are listed as never allowed.
- Context Guardian history: documented as **not lossless across windows** (each save rewrites the one history value; two windows' overlapping saves can lose an update), with the Phase 6 measurements; the earlier wording ("at the same instant") understated the window under load.
- Context Guardian `/guardian` Full mode: cards ordered by importance, with measured figures first (Context, Auto-compaction, Last turn, per-turn table, Session, Limits, Compactions) and the Composition estimate last. `/guardian <section>` moves that section to the top in Full mode as well. When the content is taller than the pane, only the turn-table legend (repeated in Help) is dropped. Sections and Strip modes are unchanged. Evidence: live zero-request captures on Claude Code 2.1.317 and 2.1.318 at 120x40, 80x40 and 30x40.
- Tests (no product change): M7-05 has an explicit 30 s test timeout and measures its 60 undelayed and 20 delayed turns in interleaved blocks (thresholds unchanged; the Phase 5 cut to 15 delayed turns is undone); M7-13 measures the redaction's CPU time instead of wall-clock time (same 1,500 ms bound; still fails on the earlier quadratic code); four Context Guardian label assertions that the test kit silently ignored now check the label.
- Strict type check is clean on the 2.1.317 and 2.1.318 declarations (four `noUncheckedIndexedAccess` errors in `pane-model.ts` fixed, no behaviour change).

## [0.1.0-rc.2] - private release candidate (not public; not tagged)

Supersedes rc.1 for the private beta; rc.1's commit is unchanged. Version fields are `0.1.0-rc.2`.

### Changed

- **Session Handoff: both skills are user-only** (`disable-model-invocation: true`). Verified on Claude Code 2.1.309 with the engine's own tool path and a scripted "model" (no model requests): the Skill tool refuses both skills with the engine's error; explicit typing, the slash menu and Context Guardian's **Prepare handoff** button still work; Context Guardian is unaffected. The skills' descriptions no longer reach the model (Skills category 2242 to 2009 estimated tokens). **Limits:** the model could still run the same script with a shell command, a handoff you start runs without a dialog in auto mode, and this is a guard against accidents, not an access control.
- **Health check** (not part of either plugin): the git fingerprint now includes the one-way hashed contents of changed and untracked files, so an edit inside an already-modified file is detected (rc.1's did not); its own git calls ignore a repository's configured `core.fsmonitor` helper. Regression tests for both.

- **Session Handoff: git never runs a repository-configured `core.fsmonitor` helper.** In rc.1 `snapshot`, `create`, `resume`, `list` and `prune` (and the health check, which reuses that code) executed the helper if the repository named one, as plain git does. Every git call of the plugin now passes `-c core.fsmonitor=false`. Regression tests run all five commands in a repository that configures a helper and check that it is never invoked (they fail on rc.1's code).

### Documentation

- Auto mode: the handoff command was observed to run with no permission dialog (isolated config, one run); runbook, READMEs, rollout and release notes no longer promise a prompt.
- Generic note for pilots on project permission rules (`Edit(...)` rules cover file-writing tools; `Write(...)` rules never match) and on what is untested (how auto mode treats `ask` rules).

## [0.1.0-rc.1] - private release candidate (not public; not tagged)

Version fields (`package.json`, both `plugin.json`, and the version stamped into handoffs) are `0.1.0-rc.1`. The candidate is for the maintainer's private beta only. It adds `scripts/health-check.mjs`, an on-demand read-only diagnostic that is not part of either plugin, and documentation; the plugins' behavior is unchanged from the 0.1.0 content below. No `LICENSE` file and no license, author or owner metadata yet: those are pending the owner's confirmation and are needed only for the public release.

## [0.1.0] - unreleased (not tagged or published)

A private release candidate, `0.1.0-rc.1`, will be validated in real projects before this version is released publicly. Nothing below is changed by that, and anything the beta finds will be added here.

First release. Both components were developed and validated in milestones M1 to M7; M8 prepares this release. Scope of validation: **macOS, Claude Code 2.1.309**. Everything else is unverified (see [COMPATIBILITY.md](docs/COMPATIBILITY.md)).

### Added

- **Session Handoff** (plugin): `/session-handoff:handoff` and `/session-handoff:resume`. A script records branch, HEAD, upstream, in-progress merge or rebase, stashes and changed files with line counts; the model writes the narrative. `resume` reports CURRENT, DRIFTED, STALE or MISMATCH before continuing. Read-only towards the repository; handoffs are private local files.
- **Context Guardian** (mod):
  - Usage band above the prompt with context fill, last-turn tokens, cache share and an auto-compaction indicator; a warning and a critical alert, one toast per crossing.
  - `/guardian` dashboard (M3) that adapts to the space available, with a section picker, per-turn table, compactions, rate limits and session cost; a help glossary and a context-composition card (M4), the latter being Claude Code's own local estimate.
  - Optional absolute-token alerts (measured context, observed fresh tokens) and a compaction-count alert (M5). Counters cover only what Context Guardian observed.
  - A manual "Prepare handoff" button that fills an empty prompt box and never submits.
- `release-check` (M1): runs the tests and plugin validation, proves the source tree was not modified, and writes a sanitized report outside the repository.

### Security and privacy

- Context Guardian makes no model calls and uses no network, files or persistence.
- Session Handoff runs only allow-listed git read commands, never records file contents, gives sensitive paths no line counts, and passes everything it writes through a redaction pass. Handoffs are stored `0600` in a `0700` directory, 20 kept per repository, nothing is sent anywhere.
- A branch or directory name that looks like a secret is stored redacted and nothing derived from it is kept (so `resume` reports it as `UNVERIFIED` instead of `CURRENT`).
- Handoff creation is atomic and ordered by creation time; `resume` skips an unreadable newer handoff and says so; if `git` cannot run, nothing is written.
- The model-facing permission default is unchanged: the handoff skills ask before running their script. Optional exact allow rules for `create` and `resume` are documented; broad Bash rules are not recommended.

### Changed during M6 and M7 (hardening before this release)

- Redaction widened to more labelled forms (cookies, signed URLs, connection strings, YAML block scalars, quoted values with spaces) and made linear-time; the M6 identity digest was removed because it could confirm a redacted name.
- Rate-limit data is validated and bounded before it is stored or drawn.
- `turn.complete` makes 6 engine calls instead of 11 (9 with every budget alert armed); the turn number comes from the history; the history row and the observed totals are written together.

### Known limitations

- **Accepted performance exception:** `turn.complete` has a median of about **17 ms** in the isolated test engine against an original 10 ms target (about 26 ms before the M7 optimisation, a 34% improvement). `session.measure` is about 10.5 ms against its 25 ms target. Measured in an emulated terminal with locally answered turns.
- **Existing duplicate-alert race:** two overlapping alert evaluations can both fire the same alert once. Reproduced in tests, not seen live; documented technical debt.
- **No token savings are demonstrated.** Startup-context estimates only: Context Guardian adds nothing; Session Handoff moves about 233 estimated tokens into Skills with an unchanged total.
- Redaction is best-effort; an unlabelled secret in free-form text can survive. Edits inside an already-dirty submodule are not detected as drift.
- Requires `node` 20+ and `git` on the session `PATH` for Session Handoff (Node 24.21 tested). Context Guardian is inactive in folders where workspace trust has not been accepted.
- Installing copies the whole folder (including tests and generated files) into Claude Code's plugin cache; uninstalling leaves that cache copy, empty settings keys and any permission rules you added.
- Not verified: Linux, Windows, other Claude Code versions, VS Code surfaces on 2.1.309, large monorepos, live worktree/submodule use. The Mods API is early access and may change without notice.

# Release process and readiness

**Passing `npm run release-check` does not mean the toolkit is ready for release.** It proves only the mechanical checks below. Release readiness also needs the real-session, coexistence, performance, privacy and documentation work in the roadmap.

## `release-check`

```bash
npm run release-check                      # in place, in the working tree
npm run release-check:snapshot             # on a temporary COPY of the working tree
npm run release-check -- --ref <commit>    # on a clean clone of a committed revision
# options: --report-dir <dir>   --keep   --root <repo>
```

It runs `npm test`, `npm run test:mod` (Claude Code's own engine test host) and `npm run validate`, then:

- compares the validator output against the allowlists below and **fails closed**: an unlisted warning, directory problem, advice line or informational line fails the run; so does any unrecognized `⚠`/`✘`/`✔`/`ℹ` line, a finding count that disagrees with the findings listed, empty or truncated output, and any deviation from the exact expected structure (four validated sections, three success results, each once, in order);
- asserts that the validator's own list of engine calls for the Context Guardian module is exactly the allowed set (no model, network, file, process or submit call; store calls only those of the opt-in history) — since vNext Phase 4 the set includes three local reads, `$.config.list` and `$.command.list` (the read-only configuration guide) and `$.session.id` (reload recognition); since vNext Phase 5 also six local calls for the session timer and the opt-in history (`$.clock.every`, `$.clock.after`, `$.ui.panes`, `$.store.get`, `$.store.set`, `$.store.delete`; `$.store.keys`, files, processes and the network stay excluded), and since vNext Phase 6 `$.ui.copy` (the history export to the clipboard, only on request); `$.config.set` and `$.command.run` stay excluded and a test pins that;
- hashes every file outside `.git` (tracked, untracked and ignored) before and after, and **fails if the source tree changed**. Files Claude Code itself generates (`plugins/*/.claude-plugin/types/`, `plugins/*/tsconfig.json`) are listed in the report rather than failed;
- records the installed `claude --version`, Node, npm, git and OS, and the commit;
- writes a sanitized JSON report.

It makes no model calls and no network requests of its own, reads nothing from `~/.claude`, and never writes inside the repository. Exit codes: `0` passed, `1` a check failed, `2` usage, preflight or report-writing error.

### Source labels (never confused)

| Label | Meaning | Valid for final acceptance |
|---|---|---|
| `working-tree-in-place` | Ran directly in the working tree, possibly with uncommitted changes | No |
| `working-tree-snapshot` | A copy of the working tree, **including uncommitted and untracked files**. Not a clean clone. | No |
| `clean-clone` | A clone of a **committed** revision (`--ref`), nothing else | Yes |

Each report carries `source.label`, `source.cleanClone`, the commit and a `dirty` flag.

### Reports: location and lifecycle

- Default directory: `$XDG_STATE_HOME/claude-dev-toolkit/release-checks/`, else `~/.local/state/claude-dev-toolkit/release-checks/`. Override with `--report-dir`. The directory must be outside the repository and outside the temporary work directory, or no report is written and the run exits 2 (the checks themselves still run and their results are printed).
- File name: `release-check_<UTC timestamp>_<source label>_<commit>.json`, mode `0600`, created with an exclusive flag so an existing report is **never overwritten**.
- The tool never deletes or rotates reports. They persist until you remove or archive them. The only thing the tool deletes is the temporary work directory it created (and only after checking it is a directory it created); `--keep` retains it.
- Reports contain versions, counts, labels and normalized finding text. Home paths, the user name, e-mail addresses and token-like strings are replaced. They contain no environment variables and no file contents.
- For a release, copy the final `clean-clone` report into a hashed evidence folder, as the pilot archives did.

### Warning allowlist

Defined in `scripts/release-check.mjs` (`ALLOWLIST`), each entry with a reason:

| Id | Category | Why it is accepted |
|---|---|---|
| `author-missing` | warning | Author or organization decision is unresolved |
| `license-missing` | directory problem | License decision pending approval of exact metadata |
| `icon-missing` | directory warning | Icon deferred; matters only for a public directory listing |
| `readme-install-line` | advice | Needs a published repository |

Informational lines (not findings) are also an explicit, narrow allowlist (`INFO_ALLOW`): the `types … declares` lines, the `./register.tsx` hooks/calls/state/command lines, the repository-root note, and the hooks-module note. A line outside it fails the run rather than passing as information.

Changing either list is a reviewed change with a stated reason. Resolving the author and license decisions should remove the corresponding entries so the warnings become failures again.

## Release tracks: private beta first

Public hosting is later. Before any public release the toolkit goes through a **private beta** of release candidate `0.1.0-rc.1` (superseded by `0.1.0-rc.2` for the pilot) in the owner's real projects, starting with Project A and at least two others. The beta plan and pilot runbooks were internal and are not published.

| | Private beta readiness (`0.1.0-rc.1`) | Public release readiness (`0.1.0`) |
|---|---|---|
| Validated functionality, install and rollback rehearsal, documentation | Ready (M1-M8 so far) | Ready, to be re-checked |
| Beta in Project A and two other projects (internal beta plan, section 5) | **Closed 2026-11-27 by owner decision** on 0.2.0-rc.3 (Project A and Project C; deviations recorded in the internal beta plan) | **Met by owner decision** |
| Health-check tool for the beta | Proposed, not implemented | Not required for release |
| Release candidate commit, version `0.1.0-rc.1`, local tag, clean clone | Pending approval | n/a |
| Clean-clone `release-check` of the exact commit | With the candidate | Of the public commit |
| `LICENSE`, `license`, `author`, marketplace owner | Not needed | **Done in 0.2.0** (MIT, Copyright (c) 2026 Tikio27; author and marketplace owner Tikio27) |
| Known limitations (performance exception, duplicate-alert race, no token-savings claim, unverified environments) | Carried into the beta unchanged | Documented in the release notes |

## Open decisions (owner approval required)

- **License:** decided and applied in 0.2.0: MIT, `Copyright (c) 2026 Tikio27` (owner confirmation 2026-11-27).
- **Author and marketplace owner identity:** decided and applied in 0.2.0: Tikio27 (https://github.com/Tikio27); no email is published.
- **Distribution:** private and local first (a local clean clone used as a marketplace); public hosting later. No public `v0.1.0` tag or release is authorized.
- **Private candidate:** `0.1.0-rc.1` (a local tag only on approval).
- **Icon:** deferred.
- **CI:** deferred. It needs a remote, and the engine tests need Claude Code installed on the runner.

## Release metadata (applied in 0.2.0; the table below is the original proposal, kept for the record)

Current state: `package.json` and both `plugin.json` files are at **0.1.0** (consistent); `marketplace.json` carries no versions; the marketplace owner is the placeholder "claude-dev-toolkit maintainers"; no manifest has `license`, `author`, `repository` or `homepage`. `claude plugin validate --profile directory` fails only on the missing license (the missing marketplace install line in each README is a warning; the READMEs now document the install commands).

| File | Field | Proposed value | Status |
|---|---|---|---|
| both `plugins/*/.claude-plugin/plugin.json` | `license` | `"MIT"` (SPDX) | **Owner to approve** |
| both `plugin.json` | `author` | `{ "name": "<OWNER-APPROVED NAME>" }` (an email or URL is optional) | **Owner to supply; not invented** |
| `.claude-plugin/marketplace.json` | `owner.name` | `"<OWNER-APPROVED NAME>"` instead of the placeholder | **Owner to supply** |
| `package.json` | `license`, `author` | same values (the package stays `private`) | Owner to approve |
| `LICENSE` (repository root) | file | MIT text with `Copyright (c) 2026 <COPYRIGHT HOLDER>` (year decided; holder pending) | **Not created until the holder is confirmed** |
| `repository`, `homepage` | fields | omit until a hosted repository exists | Depends on distribution decision |
| version | all | `0.1.0-rc.1` for the private candidate (installs and caches normally; checked in a scratch copy), `0.1.0` for the public release; no public tag authorized | Proposed |

Checked in a scratch copy with fake placeholder values: with `license` and `author` present, both plugins pass `claude plugin validate --profile directory`. (The git user name of this repository is not assumed to be the legal or display identity.)

## Release-readiness criteria

A release candidate must satisfy all of these, or list each exception explicitly with your acceptance:

1. All automated suites pass on the installed Claude Code version, which is recorded.
2. A `clean-clone` `release-check` report of the exact candidate commit passes.
3. The roadmap milestones M2-M7 have met their acceptance criteria, with archived evidence.
4. No secret value appears in any handoff, stored test corpus or manual review.
5. Zero failed, skipped or unloaded hooks in the real-session logs.
6. Measured overhead is within the recorded limits, with no extra model calls beyond Claude Code's own.
7. Documentation matches behavior, including every known limitation ([COMPATIBILITY.md](COMPATIBILITY.md)).
8. A rollback procedure ([ROLLOUT.md](ROLLOUT.md)) has been tested.
9. Compatibility is stated per version and surface, with the evidence class for each.

### Status of the criteria (M8 draft; not an acceptance)

| # | Criterion | Status |
|---|---|---|
| 1 | Automated suites pass on the installed Claude Code version | Met on 2.1.309 (re-run on the candidate commit) |
| 2 | Clean-clone `release-check` of the exact candidate commit | **Pending**: needs the candidate commit |
| 3 | Milestones M2-M7 accepted with archived evidence | Met; M7 with the performance exception. The live logs are outside the repository (summaries in RESULTS.md and M7-AUDIT.md) |
| 4 | No secret value in any handoff, corpus or manual review | Met for M6/M7 evidence; redaction remains best-effort |
| 5 | Zero failed, skipped or unloaded hooks in real-session logs | Met in the M7 and M8 runs |
| 6 | Overhead within recorded limits, no extra model calls | **Met by exception**: `turn.complete` about 17 ms against 10 ms; no extra model calls |
| 7 | Documentation matches behavior and lists every limitation | Updated in M8; re-check after owner decisions |
| 8 | Rollback procedure tested | Met (M8 rehearsal, ROLLOUT.md); updating a plugin was not rehearsed |
| 9 | Compatibility stated per version and surface | Met (COMPATIBILITY.md) |
| - | Beta in Project A and two other projects | **Closed 2026-11-27 by owner decision** (Project A and Project C on 0.2.0-rc.3; Project B had no session; deviations recorded in the internal beta plan) |
| - | Private project names in the docs | **Done in 0.2.0**: replaced by Project A, B and C; the internal beta and pilot documents are not published |
| - | Copyright holder, author, marketplace owner | **Done in 0.2.0** (Tikio27) |

## Final acceptance (reproducible)

1. Commit the candidate (with your authorization) and note the commit id.
2. `npm run release-check -- --ref <commit>` and confirm `clean-clone` and `PASS`.
3. Run the real-session checklists for the milestones, each with an approved test plan, and archive the sanitized evidence.
4. Review the privacy scans by hand.
5. Fill in the readiness criteria above and record your explicit acceptance.

## Roadmap and acceptance criteria

| Milestone | Scope | Acceptance | Status |
|---|---|---|---|
| M1 | Reproducible release validation (`release-check`) | Reports pass and fail closed | Accepted (6ac4851) |
| M2 | Compatibility and coexistence in real sessions | Evidence archived per tier | Accepted |
| M3 | Dashboard (Phase 2) | Responsive modes validated live | Accepted (e62349b) |
| M4 | Help (Phase 3) and context composition (Phase 4) | No paths or tool names in any rendered tree; no new model calls | Accepted (ffcb523) |
| M5 | Absolute-token and compaction-count alerts | Percent alerts unchanged; observed-only counters | Accepted (4f40336) |
| M6 | Session Handoff completion: interactive and cross-model resume, large-repository, detached-HEAD and worktree cases, secrets-leak regression | Pilot Stage 2 W1-W6 pass with zero secret values in the handoffs | Accepted and merged (f47ab25); see RESULTS.md |
| M7 | Reliability, performance and privacy audit: hook timings over 50+ turns (medians <= 25 ms for `session.measure`, <= 10 ms for `turn.complete`), fault-injection re-run, A/B token comparison, repository-wide scan for network, file and timer use, data-retention review | Thresholds met; zero extra model calls beyond Claude Code's own | **Accepted with one explicit exception** (5fe70b1, d176cda): `turn.complete` about 17 ms against the 10 ms target, recorded as accepted by exception, not as a pass; `session.measure` met. See M7-AUDIT.md section 12 |
| M8 | Release candidate: freeze, release-readiness report, reproducible acceptance, CI (deferred to here) | Explicit acceptance; only then may a Project A integration be proposed, as a separate decision | In progress: install and rollback rehearsed, documentation and release notes drafted, metadata proposed; owner decisions pending |

**Carried into M7 from M6** (none of these is closed by M6):
- *Privacy:* redaction is keyword- and format-based, so unlabelled secrets in free-form text can survive (M7 widened the labelled forms; the unsupported list is in the Session Handoff README). The M6 identity digest was removed in M7 (Option C): a branch or path that redaction altered is now reported `UNVERIFIED` (`DRIFTED`), never `CURRENT`. A repository-wide data-retention review is still due.
- *Security:* live `tool.check` interception was not independently demonstrated (only `tool.call` denial was, in V1); tools the API runs server-side are outside the local hook boundary; the test guard cannot exist if its module fails to load.
- *Reliability:* further changes inside an already-dirty submodule may not be detected; complex repositories (monorepos over 100k files, worktrees, submodules, LFS) and Windows were not validated live.
- *Performance and cost:* offline timings used a warm file cache; the roughly 500-output-token expectation for a handoff or resume was not conclusively measured (W6 inconclusive); Sonnet 4.5 cost about 26 times the largest Haiku session, not the 5 times assumed.
- *History:* the S2 unauthorized read-only commands and the remediation that followed (exclusive tool policy, validated in V1) are recorded in RESULTS.md and must stay in the audit trail.

Scope boundaries: M6 covers Session Handoff only. Timings, the A/B comparison, the repository-wide scan and the retention review belong to M7. M8 freezes and verifies; it does not change behaviour.

## Rolling back M1

M1 adds files and edits docs only. Until committed, remove the files it added (`scripts/release-check.mjs`, `test/`, `docs/COMPATIBILITY.md`, `docs/RELEASE.md`) and revert only the M1 edits to `package.json`, `README.md`, `docs/ROLLOUT.md` and `docs/CONTEXT-GUARDIAN.md`, after checking each against `git diff`. After a commit, `git revert` that commit. Existing reports under the state directory are not removed by either.

# Context Guardian: design and API verification

## Versions verified

| Item | Value |
|---|---|
| Installed Claude Code | 2.1.306. Used for `claude plugin validate`, `claude plugin test`, and the milestone 2 sessions in RESULTS.md |
| Claude Code 2.1.309 | Automated checks only (tests and `claude plugin validate` passed on 2026-10-23); no live session yet. See [COMPATIBILITY.md](COMPATIBILITY.md) |
| VS Code pilot | 2.1.308, the extension's bundled binary: native panel (Run 6a) and integrated terminal with an isolated configuration (Run 6b, see RESULTS.md) |
| API declarations read | `claude-code.d.ts`, written by the running 2.1.304 session (marked EARLY ACCESS: "may change between releases without notice"); later the 2.1.308 declarations, which match 2.1.307's apart from their header |
| Type check | `tsc` 5.6.3 (run with `npx` from a scratch folder, not added to the project), strict, against those declarations and again against 2.1.308's: 0 errors |
| Docs | code.claude.com plugin manifest reference (`userConfig` schema) and the bundled Mods reference |

## Where every figure comes from

| Shown | Source | Real or estimated |
|---|---|---|
| Context fill `%`, `tokens/window` | `session.measure` event and `$.session.usage()`, field `context` (the status line's `used_percentage`, `total_input_tokens`, `context_window_size`) | **Real**: the last API response's input (uncached, cache write and cache read) against the model's window. If the engine gives tokens and window but no percent, the mod divides them. With no figure it shows `CTX —` |
| Last turn `in` / `out` | `turn.complete`, field `usage` (input, output, cache read, cache write, summed over the turn's requests) | **Real**. `in` is all input tokens across the turn's requests, so a multi-step turn counts its cached prefix once per request. That measures what the turn processed, not the context size. Absent on an interrupted turn or an API error, and then shown as `—` |
| Cache share | Same `usage`: cache read ÷ all input | **Real**, per turn. Shown only when both cache counts are reported |
| Rate-limit windows | `session.measure` `rateLimits` | **Real** when the API reports them, which in practice means subscription accounts. Otherwise the pane says "not reported" |
| Session cost | `session.measure` `cost.usd` | **Claude Code's own estimate**, labelled as such |
| Compactions | `session.compact` result `tokensBefore` / `tokensAfter` | **Real** when the engine recorded them. These are Claude Code's **conversation** counts, not the full request context. In the VS Code pilot, a manual compaction showed conversation 42k → 9.9k, while the next request still sent 41,925 tokens: system prompt, tools and context re-added by plugin session-start hooks. |

**Not shown, because the API doesn't expose them:**
- prompt-cache expiry or time-to-live (only model-switch hooks carry `prompt_cache_warm`);
- remaining quota beyond the reported rate-limit percentages;
- token savings, which have no measured counterfactual;
- "time since last reply", which would need a timer, and the mod runs none.

**Auto-compact threshold** (added after the evaluation in EVAL-AUTOCOMPACT.md): `autoCompactThreshold`, `isAutoCompactEnabled`, `rawMaxTokens` and `autocompactSource` come from `$.session.usage({ breakdown: 'summary' })`, which is computed locally with no request sent.
- **When it's read:** after the first response, then again only when the model window changes, after a compaction, or when the pane is opened. A failed read is remembered, not retried every turn.
- **Stale results:** each read is tied to the window it was started for. Its result is dropped if the window changed meanwhile or a newer read has started. A threshold is never applied to a different window; until a valid one exists, alerts use the window.
- **Failed reads:** a failed or empty read keeps the last valid reading for the same window, and a later successful read replaces it. After `/compact`, the reading is marked stale and re-read; the last valid one stays in use meanwhile.
- **What's exact and what's approximate:** the threshold is configuration and is shown as exact. The distance to it (real context tokens ÷ threshold) is shown with `≈`.
- **What's rejected:** a missing, non-positive or non-numeric threshold, or one above its compaction window or the model window, counts as unavailable.
- **Alerts:** with `alert_basis: auto-compact` (the default), the existing 60/80 thresholds measure against the auto-compact threshold when it is valid, otherwise against the model window. A fired alert remembers which measure fired it, and re-arms only when that same measure drops 5 points below the threshold. Switching measures never re-arms, and a different model window starts fresh. If the firing measure can no longer be observed, the alert stays quiet until `/clear`, a window change, or the measure returns: a missed re-arm is preferred over a duplicate.

**Still deferred:** the `full` category breakdown, which calls the token-count API.

## Dashboard pane (M3)

The `/guardian` pane is built by `hooks/pane-model.ts` (pure: a function of the same figures the band uses) and drawn by `renderPane` in `hooks/ui.tsx`. It reuses the text helpers in `core.ts`; no threshold, alert or compaction logic changed, and it adds no engine call, timer, file or persistence (the chosen section is an enum in `$.state`).

| Mode | Chosen when (pane body columns x rows) | Shows |
|---|---|---|
| Full | at least 40 columns and 22 rows | header, actions, Context, Auto-compaction, Last turn, per-turn table and legend, Session, Limits, Compactions, Composition (estimate). A section named in `/guardian <section>` comes first. When the content is taller than the pane, the turn-table legend (also in Help) is dropped; no data line is |
| Sections | at least 30 columns and 10 rows, but not Full | header, actions, section picker, one section fitted to the rows (optional lines are dropped first; essential lines never are) |
| Strip | under 30 columns or under 10 rows | header, actions, four facts |

- **Why this shape:** on Claude Code 2.1.309 the pane was docked at the right (about 48 columns) in 120- and 160-column terminals and a framed box above the prompt at 80 columns and below (placement at 100 columns was not tested). The box has about 11 content rows in a 40-row terminal and fewer in a 24-row one, and a docked pane in a 24-row terminal also has too few rows for Full mode. The earlier pane put `[ Prepare handoff ]` last, where the box clipped it. The header and the action row now come first. **vNext (live, 2.1.317 and 2.1.318, zero-request harness):** the docked pane at 120×40 has about 36 rows. Full content needs about 55, and the pane scrolls as one body (about 20 Up/Down presses to reach the turn table, with the header and actions scrolling away). The cards were therefore reordered so measured figures lead, and the requested section moves to the top.
- **Row budget:** the pane uses `scroll.bodyRows` (the rows its body window really has), not the terminal height. Prose lines wrap and are counted in rows; header, bars and table rows are fitted to the width.
- **Bars:** text bars (`█`/`░`, `#`/`-` in the minimal layout), clamped to 0-100, at least one filled cell for any positive value (a 1.00M window makes 2% nearly invisible), `▸`/`>` marks above 100%. Numbers are always printed next to a bar, and status is a word as well as a colour.
- **Staleness:** immediately after a compaction the context figure still describes the last response; the Context card says so until the next measurement, and the Auto-compaction card says its threshold is re-read then.
- **Keyboard:** the pane is opened with `focus` and `closeOnEscape` (requests, not grants: a draft in the prompt refuses focus and the pane then opens as before). The picker and Prepare handoff are ordinary buttons.
- **Rollback:** `pane_layout: classic`.

## Help, glossary and composition (M4)

`hooks/composition.ts` (pure parse) and `hooks/glossary.ts` (static text) feed the existing pane model; `register.tsx` only stores the parsed rows.

- **Data source:** the `Composition (estimate)` card reads `categories` from the **same single local `summary` breakdown** that `refreshAutoCompact` already reads for the threshold (`$.session.usage({ breakdown: 'summary' })`: local, no request, no model call). Nothing is read on pane open. Only each category's label (sanitized, 24 characters), token count and `kind` (used, free, buffer, deferred) are kept; the memory-file, MCP-tool, agent and skill lists in the same object are never read.
- **Measured versus estimated:**

| Figure | Class | Source |
|---|---|---|
| Context %, tokens, window | measured | last API response |
| Cache read / write, in / out | measured | last API response |
| Rate-limit percentages and reset times | measured | reported by Claude Code (subscriptions only) |
| Hit %, session totals, AC proximity | calculated | from measured values and the threshold |
| Composition categories, `in use ≈`, free and buffer | estimated | Claude Code's local breakdown |
| Session cost | estimated | Claude Code's own figure; not a bill |

- **No exact attribution:** the card shows both `in use ≈Xk (estimate)` and `measured Yk (last response)`, notes when they differ by more than 15%, says that a composition read before the latest compaction is refreshed after the next response, and never claims to attribute tokens exactly. A composition read for another window size is not shown.
- **Navigation:** `[ Help ]` / `[ Back ]` buttons (Full and Strip), `Composition` and `Help` entries in the Sections picker (short labels `Mix`, `Hlp` when narrow), and `/guardian composition|help`. The Help view scrolls with the pane; its header and action row stay first.
- **Tests:** `test/m4.test.mjs` (parsing, privacy, glossary coverage of every printed abbreviation, views at several sizes) and three engine-host tests. Composition with real category data from a live session has not been observed (no model request was authorised for M4).
- **Rollback:** `pane_layout: classic` restores the earlier pane, which has neither card.

## Metric provenance and diagnostics (vNext Phase 3)

`hooks/provenance.ts` and `hooks/diagnostics.ts` are pure (no engine calls, no clock, no storage). The pane model calls them while it renders; `register.tsx` passes only the option warnings it already computed for the start-up notice. No hook gained work, so `turn.complete`, `session.measure` and `turn.start` are unchanged (re-measured on 2.1.317 and 2.1.318, see the vNext evidence below).

- **Classes.** `METRICS` fixes each figure's base class: OBSERVED (context %, model window, auto-compact threshold, the turn's reported token components, turn time, rate limits, compactions), DERIVED (trend, the turn's `in` total, cache hit, totals of kept turns, observed fresh tokens, compaction count), ESTIMATED (distance to auto-compaction, session cost, Composition). At render time a figure whose input is missing is UNAVAILABLE, with the reason; a context percent Claude Code did not report but that is calculated from tokens over window is DERIVED. Zero compactions is an observation, not a gap.
- **Freshness is event-based and claims only what the timestamps prove.** A figure with a timestamp is *current* when taken at or after the latest turn's completion minus its reported duration (a turn's measurements arrive before it completes; the completion time is read after the rest of the hook chain, so that point is never earlier than the real start), *behind* when taken no later than the previous turn's completion, *unknown* in between (a hook delay, a read between turns followed by a turn without a duration, a start-up reading with no earlier turn kept), *pre-compaction* when taken before the latest compaction, *stale* for the threshold marked for a re-read, *other-window* when read for another model window (then it does not apply, and Composition is UNAVAILABLE). No wall clock decides it, so an open pane never shows an "N seconds ago" that silently goes out of date; the time of day is added only for plausible wall-clock readings.
- **Diagnostics** are rules over the same state, each with a fix: ignored options (`warn`), turns completed with usage but no context reported (`warn`), threshold unavailable while `alert_basis` is `auto-compact` (`warn`; `info` with `window`), auto-compaction off, threshold stale or for another window, figures from before a compaction or not refreshed in the latest turn, turns without usage (the fresh-token total is then a lower bound) or without an id (a repeat could be counted twice, so it is not a bound; the Session card no longer says "at least" then), Composition far from the measured context (the pane's 15%) or for another window, the band hidden, Prepare handoff off.
- **Host behaviour found while testing:** options with a fixed list of values (`band_layout`, `pane_layout`, `alert_basis`) never reach the mod invalid; Claude Code replaces the value with the default and reports it itself (2.1.317 and 2.1.318 plugin test host). The Health Check (`CFG-OPTIONS`) names such values from the settings files.
- **Tests:** `test/provenance.test.mjs` (registry, unavailable telemetry, stale data, freshness, diagnostics, the six-part glossary checked against the code's defaults, Help and Full-mode layout) and four engine-host tests in `test/guardian.test.tsx`.

## Configuration guide, localization and reloads (vNext Phase 4)

**What Claude Code does with plugin options (verified in zero-request sessions on 2.1.317 and 2.1.318, isolated configuration only):**
- `$.config.set` and the `/config` menu write the **user** settings file (`pluginConfigs["<plugin>"].options`); there is no per-project or per-session write. Plugin options in project settings are **not read** (the engine logs "project settings are not read", and a project value had no effect).
- Claude Code validates a value against the manifest before writing: an out-of-range number or a value outside a choice list is refused with a message; an unknown key is an error. A managed value is reported `isLocked`.
- `$.config.list` reports each option with its default filled in, so "not set" and "set to the default" cannot be told apart.
- `/config <row key>=<value>` sets one row as the menu does; `<row key>=` with nothing after it sets an empty text (quotes would be stored literally).
- When an option changes, Claude Code **reloads the module** ("options changed — reloaded") and runs `session.start` again, with no flag saying so. The engine-held atoms survive it (verified for the turn history and the observed counters).

**Decisions.** Because every write changes the settings of every project, the guide is read-only (approved Option C): `hooks/onboarding.ts` (pure) turns the rows and the session's command names into per-option reviews and the `/config` lines; `/guardian setup` makes the two local reads (`$.config.list`, `$.command.list`); `$.config.set` is never called (the engine tests treat `config.set` as a forbidden operation) and no command is run. On `session.start` the observed counters are kept only for the same session, decided in this order: (1) the session id (`$.session.id()`, remembered in engine memory with the counters) equals the one they were started under; a different id is a new session and resets them; (2) without an id, they began at or after the session's own start (`$.session.usage().startedAt`); a later start resets them; (3) with neither signal readable, existing counters are kept. Rule 3 rests on the lifecycle observed on 2.1.317/2.1.318: a new process starts with no counters, and a new conversation in the same process goes through `session.end` (`clear`, `resume`), which resets them. `/clear` also clears the guide's read. The observed counters themselves are never persisted (the opt-in history of Phase 5 saves a per-conversation summary of them).

**Localization.** `hooks/messages-en.ts` holds every visible string by key (functions for interpolated ones); `hooks/messages-es.ts` is a typed partial copy; `hooks/i18n.ts` merges a language over English key by key (`messagesFor`), so a missing key falls back to English. The glossary has a Spanish twin (`glossary-es.ts`, same entries and classes). Text functions in `core.ts`, `view-model.ts`, `budget.ts`, `diagnostics.ts` and `provenance.ts` take the messages as an optional last argument that defaults to English, so the English output and the golden fixtures are unchanged; business logic never checks the language. Values stored in state (auto-compaction reasons, option warnings) stay English and are translated where shown (`reasonText`, `localizeWarning`). Band parity: the Spanish band items that decide what fits are never wider than the English ones (`Relevo`, `Detalle`, `e/s 6.5k/40`, status codes kept as codes), and Hide has a narrow form (`×`) used only when the word does not fit; a test checks, for every width from 16 to 100 columns, both layouts of hotkeys, all band layouts and states, that the Spanish band shows every item the English one shows.

## Session timer and history (vNext Phase 5)

### 5A: what the host provides (verified before any state was persisted)

A harness-only probe plugin (never in this repository) in zero-request sessions, isolated configuration, on 2.1.317 and 2.1.318 (identical declarations and identical behaviour):

| Question | Observed |
|---|---|
| Where `$.store` lives | one JSON object file per plugin and source, `<Claude Code configuration folder>/plugins/store/<plugin>_<source>-<hash>.json` (`inline` for `--plugin-dir`), mode 600 |
| Its scope | the user configuration: **shared by every project and session** (a second project saw the same keys); not per session, not per project |
| New process, `/clear`, resume, hot reload | kept |
| Write cost | 2-7 ms for a small value, 7 ms for 200 KB, 14-27 ms for 1-3 MB; 3-8 ms inside `session.end` (whose bound is 1.5 s) |
| Atomicity | every `set` replaces the file (new inode): the host writes a new file and renames it |
| Quota | one value over 4,194,304 characters is refused with a clear error |
| A truncated or non-object file | **every** `get`, `keys`, `set` and `delete` rejects ("store file … is malformed"); the host never repairs it |
| Two processes writing different keys at once | both keys kept (the host merges by key); the same key read-modify-written by two processes can lose one update |
| The debug log | each `set` logs the key name, never the value |
| `$.clock.every(1000)` | fires once a second; local, no request; cancelled by a hot reload |
| A closed or hidden pane | not drawn (`$.ui.panes()` reports `isShown: false` behind another tab, costs 0-3 ms), but a running timer keeps firing until stopped |
| A hot reload | `session.start` runs again with the same session id; `$.state` is kept; module variables and timers are not; an open pane stays open and is not redrawn until something it reads changes |
| `/clear` and an in-process resume | the conversation goes on under a **new session id with a fresh `$.state`**, no `session.start` is raised, and timers started by the earlier conversation no longer fire (found in the live check; the plugin test host keeps state across `session.end`) |
| `usage().startedAt` | for a resumed session it is that session's first launch, so it is not used as the timer's start |

None of this blocked the design. The consequences: the history keys its records itself (opaque ids per project and session); a corrupt store file fails closed with a diagnostic and no retry loop; writes are deferred and never made in `turn.complete`; the pane clock runs only while the pane is shown and stops itself; each conversation after `/clear` or a resume adopts its own start time, session id and save timer on its first turn.

### Timer semantics

- **Elapsed** (wall clock): engine time minus the start of this conversation's observed counters, the moment Context Guardian started in this Claude Code process, a `/clear` or a resume. It runs while the computer sleeps. If the system clock moves back by more than 2 s (against the conversation's start or against the latest time seen: `turn.complete` records it in its existing update, and the pane's 1 s tick records it in its own small state value `clockSeen` between turns), elapsed is not shown for the rest of the conversation, even after the clock catches up, and a diagnostic says why; active is unaffected. A saved elapsed never shrinks (the latest time seen counts). A forward jump cannot be told from real time and is counted. **Limit:** a step back that is undone while the pane is not shown and no turn completes cannot be seen (nothing observes the clock then); a saved elapsed still never shrinks. A resumed conversation starts again at 00:00:00 (its earlier time is not recovered).
- **Active (turns)**: the sum of the wall-clock lengths Claude Code reports for completed main-thread turns (`turn.complete` `durationMs`, the figure behind its "Baked for 1m 4s" line), each turn counted once by its turn id, in the same state update that already counts its tokens (no extra engine call). A length that is missing, negative or over 24 h is not added and is counted as "without a reported length". **It is not keyboard or human activity**: a turn includes tool runs and any wait inside it (a permission prompt, for example), and a running turn is added when it completes. A turn that began before Context Guardian did is counted whole, so active can exceed elapsed (named as an info diagnostic).
- **Display**: `elapsed HH:MM:SS · active HH:MM:SS` (hours not capped) in the Session card (Full mode; Sections mode under Limits, where a small box may give it up first) and the History view, and `time … · active …` as the fifth Strip fact. The band is unchanged.
- **Redraw**: a draw that shows the timer starts a 1 s tick (`$.clock.every`); each tick checks `$.ui.panes()` and stops itself when the pane is hidden or closed (`ui.close` also stops it); Help, the configuration guide and sections without the timer do not tick. Each tick reads the time and the counters and writes one small state value `clockSeen` = `{ since, at, back }` (the conversation, the latest time seen, whether the clock was seen moving back), which redraws only the pane; the draw reads the time once. The tick and `turn.complete` compare each new reading with the latest time from both (the tick's is mirrored in module memory, so `turn.complete` makes no extra call). Before the first prompt after `/clear` the tick uses the start kept in memory. After a hot reload `session.start` restarts the tick when the pane is still shown.
- **Lifecycle**: kept across a reload of the same session (the Phase 4 same-session rule decides); restarted by `/clear`, a resume and a new session. After `/clear` or a resume the conversation's first prompt or `/guardian` command writes its start (the `/clear` time, kept in module memory) and its session id into the new session's state and starts its save timer; until then the pane shows the start from memory. **Limit:** a module reload after `/clear` and before any prompt or `/guardian` command loses that start, and the timer then counts from the reload.

### History: schema, retention, persistence

**Off by default** (`history_enabled: false`). With it off, `$.store` is never called, except one read when the person opens `/guardian history` (to show what an earlier session saved) and the delete of Clear history.

- **One store key**, `history`: `{ v: 1, salt, records }`. The salt is 32 random hex characters made at the first save (`crypto.getRandomValues` where the host has it).
- **One record per conversation**: `id` (the first 16 hex of SHA-256 over salt + session id, then the conversation's start in base 36), `project` (16 hex of SHA-256 over salt + the session's working directory), `startedAt`, `savedAt`, `elapsedMs`, `activeMs`, `turns`, `input`, `cacheWrite`, `output`, `cacheRead`, `compactions`, and `end` (`clear`, `resume`, `exit`, `other`) once it ended. **Never** a prompt, response, file name, path, tool name, model name, credential or the raw session id; the hash is computed in the module (pure TypeScript SHA-256, checked against Node's).
- **Retention**: records saved more than `history_days` ago (1-365, default 30) are deleted at the next save; then the oldest beyond 200; then the oldest until the JSON is at most 256 KiB (200 records of the largest kind fit). The current conversation is never removed by age; a record dated in the future (clock changed) is kept until the count or size limit removes it.
- **Persistence**: a 60 s interval saves the current conversation **only when a counter changed** since the last save of this module (one store read, one write); `session.end` saves it once more with how it ended. Nothing in `turn.complete`. The record is replaced in place by its id, so a reload, a restarted interval or a repeated save never duplicates it, and the counters come from the reload-safe observed counters. Within one window every store operation (the deferred save, the end-of-conversation save, Clear history) runs through one queue, and Clear history invalidates a save that already read the store, so a deleted record is never written back by this window. Each save re-reads the store first, but the history is **not lossless across windows**: two windows with history on can overwrite each other's update when their saves overlap (measured in Phase 6, see *Cross-window concurrency*). A later save of that window (when its counters change, or at its end) may restore its own record, but this is not guaranteed: an interval save is skipped while the counters are unchanged. Saves are never made from the `turn.complete` handler; the interval does not wait for a running turn, so a save may happen while the next turn is in progress, with the counters of the turns completed so far.
- **Recovery**: an absent value is empty; bad records (a missing field, a negative count, a time outside 2000 to the last date JavaScript can show) are dropped one by one and counted (`repaired`); a value that is not a readable v1 history is said to be replaced at the next save, then replaced (`malformed`; the message changes once a save has replaced it); a value written by a later schema (`v > 1`) is never written over (`newer`); a store that rejects (malformed file) stops all history work until Claude Code restarts (`unreadable`, a warn diagnostic with the fix: move the file away). That latch is kept in its own state value (`historyBroken`), whatever the option, so an option change (a module reload) or turning history off and on does not try the store again; after `/clear` the new conversation's state gets it at adoption. **Limit:** a module reload after `/clear` (or a resume) and before the next prompt or `/guardian` command finds neither the module memory nor the state value (the host offers no other scope that survives both, apart from the broken store itself), so that load makes one more store call; it fails the same way and latches again. The guarantee is therefore *no retry loop: at most one failed store call per module load*, not zero. With the option off, `/guardian history` still says when the store cannot be read or was written by a newer version. A clock that moved back is also recognised against the conversation's start at the first turn, and a later save never shortens a saved elapsed. Health Check `CG-HISTORY` reports the file's size, mode and record count, and names a malformed file (MEDIUM), never its contents.
- **Privacy controls**: the option (off by default; it applies to every project, like every plugin option); `/guardian history` (also `hist`, `historial`, `time`) shows what is saved, where and for how long, and the totals of earlier conversations of this project only (other projects are counted, never listed); **Clear history** asks first (`Delete all` / `Keep`; `/guardian history clear` opens the question), deletes the one key, and marks the conversation in its own state value (`historyCleared`), so it is not saved again even if history is turned off and on in it; the next conversation starts a new salt. With the option off, `/guardian history` shows what an earlier session saved, read-only. The summary applies retention to what it shows (nothing is written by showing it), so "last N days" never lists an expired record. Nothing is migrated or collected from existing files.
- **UI**: the Sections picker is the one before Phase 5 while history is off and nothing is saved (so its full labels at 76 columns are unchanged); a History entry joins it once history is on or something is saved. Full mode adds a History card at the end only while history is on. The legend line no longer says "nothing is saved": it says the turn rows are kept for this session only, which stays true with history on.

### Engine calls added (release-check allowlist)

`$.clock.every`, `$.clock.after`, `$.ui.panes`, `$.store.get`, `$.store.set`, `$.store.delete`, each documented above and tested in the plugin test host and live before it was listed. `$.store.keys`, `$.clock.sleep`, files, processes and the network stay excluded, and `$.config.set` and `$.command.run` stay prohibited.

## History export and cross-window concurrency (vNext Phase 6)

### Export

**Only when the person asks:** **Copy JSON** / **Copy CSV** in the History view, or `/guardian history export [json|csv]` (also `exportar`; JSON when no format is named). Nothing is exported by a timer, a turn or a save.

- **What:** the saved records of **this project only** (other projects are counted in `other_project_records`, never listed, as in the History view), after the same validation (`parseHistory`: an invalid record is skipped and counted) and the same retention (`prune` with `history_days`) the History view applies; read once from the store through the same queue as the saves and Clear history (that one read also refreshes the History view, so the command reads the store once), so the store-failure latch is checked first and a running save finishes before the read. With history off the export still reads what an earlier session saved (one read, as opening the view does). The store is never written by an export.
- **Never exported:** the salt, a raw session id, a raw project directory or any path, a model name, a prompt, a response. The record and project ids are the stored salted SHA-256 prefixes, unchanged (the salt is not exported and changes after Clear history, so ids from different salts do not match).
- **Not exported, with the reason shown:** nothing of this project saved (`Nothing to export`), a newer schema (`v > 1`, left untouched), a malformed history, an unreadable store (one failed call at most; then the latch), a clipboard that does not take it (`no-surface`, `no-clipboard`, `refused` or a failed call).
- **Destination:** the clipboard of the surface the button was pressed on (the command: the session's first surface), through `$.ui.copy`, which Claude Code writes itself: in a terminal its clipboard tool (`pbcopy`, `wl-copy`, `xclip`, PowerShell or tmux's buffer) and the terminal's OSC 52 sequence. No file is written, nothing is sent over the network, and no host permission prompt is involved. Any other installed plugin that hooks `ui.copy` sees the copied text, as for every copy. The debug log records the number of characters only (verified). The transcript and the session state get the outcome (status, format, record count, size), never the exported text: a command's output is a transcript row the model may read, so the data is never put there.
- **Size:** the store's 256 KiB bound applies first; the largest possible export is under 600,000 characters (unit test). Live, on 2.1.317 and 2.1.318: 20, 100,000 and 600,000 characters reached both the clipboard tool and OSC 52; 3,000,000 reached the clipboard tool, with OSC 52 skipped as over its bound.
- **UI:** the buttons come before Clear history and are hidden while Clear history asks. Full mode always shows them; in Sections and Strip mode they are shown only when they need no extra row of buttons (no box grows), otherwise the view names the command (a full Sections box may drop that hint; Help names it too).

**JSON** (`format: "context-guardian-history"`): `export_version` (1), `history_schema` (1), `exported_at`, `scope` (`this project`), `retention_days`, `record_count`, `skipped_invalid`, `other_project_records`, `fields` (a definition per field, below) and `records`. **CSV**: RFC 4180 (a header row, CRLF line ends, a cell quoted when it holds a comma, a quote, CR or LF, quotes doubled); the first column, `history_schema`, carries the schema version on every row; a text cell a spreadsheet would read as a formula (`=`, `+`, `-`, `@`, tab or CR first) gets a leading apostrophe (of the exported values only a date after year 9999 starts that way, as an ISO extended year `+010000-…`; drop the apostrophe to read it back; numbers are never altered).

| Field | Definition |
|---|---|
| `record_id` | Opaque id of the conversation: a salted SHA-256 prefix of the session id, a hyphen, and the start time in base 36. Not the session id. |
| `project_id` | Opaque id of the project: a salted SHA-256 prefix of its directory. Not the path. |
| `started_at` | When Context Guardian started counting this conversation (its start, a `/clear` or a resume), ISO 8601 UTC. |
| `saved_at` | When the record was last saved, ISO 8601 UTC. |
| `elapsed_ms` | Wall-clock time from `started_at` to the latest time seen, ms. |
| `active_ms` | Sum of the turn lengths Claude Code reported for completed turns, ms. Not keyboard or human activity. |
| `turns` | Completed main-conversation turns counted. |
| `input_tokens`, `cache_write_tokens`, `output_tokens`, `cache_read_tokens` | Sums of the reported token counts. |
| `compactions` | Compactions observed in the conversation. |
| `end` | `clear`, `resume`, `exit` or `other`; empty when it had not ended at its last save. |

### Cross-window concurrency (investigated; no lossless fix within the verified API)

Measured live in Phase 6 with a harness-only probe (two Claude Code 2.1.318 processes, isolated configuration, zero model requests):

| Pattern | Result |
|---|---|
| One shared key, read-modify-write, 150 appends per process, no pause | 151, 167 of 300 entries kept (one window's reads saw **none** of the other's writes during a 1.3 s run) |
| The same, 10 ms between appends | 257 of 300 kept |
| One key per process, 300-400 writes each, at the same time | every key kept, 3 runs of 3 |
| A single write by one process, polled by another | seen after 5-26 ms (5 samples) |
| Read / write time | median 1 ms / 3 ms |

So with the history's one-key design two windows **can** lose an update when their saves overlap. These runs show that it happens and that one window may not see the other's writes for over a second under contention; they do not measure how often it happens at the real rate (at most one save a minute per window, only when a counter changed, plus the end of a conversation), and they do not bound the window: the 5-26 ms is the visibility of single writes in five samples, not a limit. The host offers no compare-and-set, lock or atomic append (`$.store` is `get`, `set`, `delete`, `keys`; `$.state`'s `ifVersion` is per session). Writes of **different keys** were never lost, so a lossless design would keep one key per conversation; listing them needs `$.store.keys` (excluded from the allowlist) or a shared index key (with the same race), and the history schema would change to v2 with a migration of the v1 value. That is a storage redesign beyond Phase 6 and is proposed for a decision, not implemented. A bounded re-read-and-merge retry after each save, or spreading the windows' save times, could make collisions less likely, but neither repairs an overwrite once it happened, neither guarantees anything, and the retry would also work against another window's Clear history; neither is implemented. **History stays opt-in and is documented as not lossless across windows** (README, glossary, this page).

### Engine call added (release-check allowlist)

`$.ui.copy`, documented above and tested in the plugin test host and live on 2.1.317 and 2.1.318 before it was listed. `$.fs.write` (which would let the plugin write any path without a prompt), `$.store.keys`, processes and the network stay excluded.

## Token and compaction-count alerts (M5)

`hooks/budget.ts` is pure (no engine call, timer, file or network); `register.tsx` feeds it from the hooks it already had (`turn.complete`, `session.compact`, `session.measure`) plus one `turn.start` observer. It adds no `$.session.usage` read and no model call. The percent alerts (`core.ts`, `alertAtom`) are not read or changed: a parity test runs the same scenario with every M5 option off, at the defaults and all armed, and requires identical percent toasts and band text.

| Option | Default | Metric | Class | Re-arms |
|---|---|---|---|---|
| `alert_context_tokens` | 0 (off) | last measured context (`ctx.tokens`) | measured | below 90% of N |
| `alert_session_tokens` | 0 (off) | observed fresh tokens: input + cache write + output, summed over main-thread turns | calculated from measured | never (a reset starts it again) |
| `alert_compactions` | 3 | observed compactions | counted | never (a reset starts it again) |

Values are whole numbers: `0` or 1,000 to 1,000,000,000 for the token options, `0` or 1 to 99 for compactions; anything else falls back to the default with a start-up warning.

- **Observed, not complete:** counters start when Context Guardian loads (and again at `/clear`, a resume or a session start). They are process-lifetime observations, not a record of the whole conversation. A resumed conversation does not recover earlier totals. Nothing is inferred: a compaction is counted only when the existing `session.compact` handler accepted it (not a subagent, not `precompute`, not skipped), never from a drop in context or from `before`/`after` figures, so the default compaction alert cannot fire from unavailable history.
- **Cache:** cache reads are kept in their own counter and never added to fresh tokens or any alert (they re-count the same prompt every turn). A cache write that expired and was rewritten counts again, so fresh tokens are neither unique tokens nor a bill; no cost is derived from them. The turn's `usage` is the engine's documented sum of that turn's requests. Subagent turns are excluded.
- **Turn de-duplication:** each main-thread turn is keyed by its documented `turnId`. A repeated id is ignored. The last 200 ids are kept; **an id evicted from that window and seen again would be counted again** (a window limit, not expected in practice). A turn without a usable id is counted and flagged ("without an id (could not be de-duplicated)"); no id is invented. Turn ids survive a reset, and a main-thread turn heard starting before a reset is remembered as stale, so completing afterwards does not contaminate the new counters. **A stale turn this module never heard start cannot be identified** (turn events carry no session id) and would be counted in the new session.
- **Compaction de-duplication (heuristic):** two events with the same trigger and identical numeric before/after figures less than 2 s apart (by the engine clock) count once. The API gives compactions no id, so this is a heuristic: two genuine compactions with identical figures within 2 s would be undercounted (a compaction takes far longer), and a duplicate arriving later, or an event without both figures, is counted.
- **State machine:** the context alert fires on `ctx.tokens >= N`, stays reached until the context falls below 90% of N, then can fire again; the cumulative alerts fire once and are cleared only by a reset. Unknown data leaves a flag unchanged. Several crossings in one evaluation give one toast. A conversation that is already above N when Context Guardian starts alerts once.
- **UI:** the band changes only by offering the existing Handoff button while the context-token alert is reached. The pane adds one line each to the Context, Compactions and Session cards (Strip: one `alert reached: ...` fact only when something is reached); the compaction line is hidden until a compaction has been observed.
- **Privacy:** state holds numbers, booleans, timestamps and turn ids only.

## Compact band (v2 Phase 1)

- **One row, always.** `hooks/view-model.ts` counts every cell the band draws: the text, the 1-cell gap between items, each Button's `[ ` and ` ]` (4 cells), and a hotkey allowance. The allowance is 0 on the terminal, where a real render on 2.1.308 showed that non-plain Buttons don't print their hotkey, and 3 cells elsewhere until measured.
- **Strict priority:** items are added in this order and adding stops at the first that doesn't fit: CTX → AC → status → Handoff → Details → cache → in/out → tokens/window → OK → Hide. `hooks/ui.tsx` renders the result with no wrapping, and each Text truncates at its end as a last resort.
- **Abbreviations:** CTX is the model context window fill. AC is the approximate proximity to auto-compaction, always marked `≈` (`~` in `minimal`).
- **Status without colour:** `▲WARN` / `✖CRIT` (`WARN` / `CRIT` in `minimal`), plus `OK` when there's room.
- **Opening Details and Handoff:** click the button, or Tab to it and press Enter. Typing `/guardian` in the prompt also opens the pane. The buttons declare letter hotkeys (`h` for Handoff, `d` for Details). Only letters are used, because a bare digit in an empty prompt can reach band buttons. Hotkeys act only while the band has keyboard focus, never while typing in the prompt.
  - **VS Code native panel** (Claude Code 2.1.308, pilot Run 6a-A): click, Tab + Enter and `/guardian` are verified. **Pressing `d` did nothing, even with Details keyboard-focused.**
  - **Terminal** (VS Code integrated terminal, Claude Code 2.1.308, pilot Run 6b S1, confirmed by log): press **Ctrl+X, release it, then press Tab**. This is Claude Code's default `ctrl+x tab` binding for `abovePrompt:focus` (binding confirmed by code). The band takes the focus, and `d` then opens Details. If Ctrl is still held when Tab is pressed, the key becomes Ctrl+Tab, which VS Code keeps for itself, and the `d` lands in the prompt (observed; the VS Code side is an inference from its default shortcuts). `h` is wired the same way. The Run 6b Handoff presses were logged, but the log doesn't show whether they came from the key or a click.
  - The engine test kit cannot send focused key events, so automated tests do not cover hotkeys on any surface.
- **Prepare handoff** stays available in the `/guardian` pane at every level. In the band it appears at WARN or CRIT, when it fits.

## Design

```
session.start ──► register /guardian, read $.session.usage() once (free), apply thresholds
session.measure ─► context, rate limits, cost  → state; threshold check → at most one toast per crossing
turn.complete ───► main-thread turns only (subagent turns skipped) → per-turn row (capped)
session.compact ─► compaction marker (main thread; precompute and skipped compactions ignored)
session.end ─────► history on: save the ending conversation once; reason "clear"/"resume": counters start again
clock (Phase 5) ─► 1 s pane tick only while the pane is shown and shows the timer; 60 s deferred history save only while history is on
ui.render ───────► AbovePrompt band (one line) · Pane "context-guardian" (on request)
button press ────► $.prompt.read(); empty box → $.prompt.fill(handoff command); else toast
```

- **Code layout:** `hooks/core.ts` holds pure logic: thresholds, hysteresis, formatting, the band model. `hooks/register.tsx` is thin wiring. `types/index.d.ts` is the `$.state` contract.
- **State:** `$.state`, which lives for the session (after `/clear`, for the new conversation). `$.store` only for the opt-in history (one key, see "Session timer and history"). No files.
- **Errors:** every observer hook wraps its own work and always passes the event on, so a fault in the mod never changes what the engine does.

## Safety properties, and how they are checked

| Property | Evidence |
|---|---|
| No automatic compaction, submit, session end, or handoff | `claude plugin validate` lists every call the module makes. The list has no `session.compact`, `prompt.submit`, or `session.send` |
| Prompt filled only on a button press, only into an empty box | Engine tests: no fill after a threshold crossing, a draft is never overwritten, and a missing prompt box ends in a toast fallback |
| No model calls, network, files or processes; `$.store` only for the opt-in history | Validator call list and the release-check allowlist, a static source scan that pins the three store calls to the one history key (unit test), engine tests that spy on those operations through a whole session (with history off, any store call fails the test), and a real-session A/B showing no model the mod alone used |
| No persistent record of prompts or responses | State holds numbers and timestamps only; the contract has no text fields. `turn.complete`'s `answer` is never read. A saved history record holds counts, durations, timestamps and two salted hash prefixes only (tests check that no path, session id, answer text or model name reaches the store) |
| Config can't inject commands | `handoff_command` must be one line starting with `/`; anything else disables the button with a warning |

## Limitations

- **Early-access API:** the Mods API may change between releases. The declarations came from 2.1.304. Everything was validated and tested on 2.1.306, type-checked again against 2.1.308, and piloted live on 2.1.308. Re-run `npm run validate` and `npm run test:mod` after Claude Code updates.
- **Compaction window, effective window and threshold (Claude Code 2.1.308, resolved in pilot Run 6b):** these are three different figures, and they are consistent with each other. The constants below were read from the 2.1.308 binary; other versions may differ, so re-check them after updates.
  - **Configured compaction window:** `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, capped at the model window. Values below 100,000 are raised to 100,000, and values above 1,000,000 are lowered to 1,000,000 (confirmed by code). A configured `80000` therefore becomes 100,000.
  - **Effective window:** the configured window minus the smaller of the model's maximum output and 20,000. For 100,000 that's **80,000** (confirmed by code). This is the `effectiveWindow=80000` in Claude Code's `autocompact:` debug lines, logged on every turn in Run 6b.
  - **Auto-compaction threshold:** the effective window minus 13,000, which is **67,000** (confirmed by code). `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` can only lower it. This is the value `$.session.usage()` reports, and it's the threshold Context Guardian uses: every alert in Run 6b named the 67k threshold (confirmed by log), and so did `/guardian` (visual).
  - **Claude Code's own indicator** turns to `warn` at the threshold minus 20,000 (47,000 here), measured on its own estimate of the conversation size (confirmed by code). The estimate is redacted in the log. In S1 it logged `ok` at 30,269 tokens, `warn` at 46,618 and `ok` again at 46,659; that fits an estimate near 47,000 (inference).
  - **The earlier 2.1.306 observation:** a configured `80000` was reported as a 100k window with a 67k threshold, while another log line said `effectiveWindow=80000`. The same calculation explains it: that 80,000 was the effective window of the raised 100k window, not the configured value. This is an inference for 2.1.306, since only the 2.1.308 code was inspected.
- **VS Code native panel (pilot Run 6a, Claude Code 2.1.308):**
  - **Verified:** the band renders on one row at narrow and wide panel widths, before and after the first response; Details and Handoff work by click and by Tab + Enter, and `/guardian` works from the prompt.
  - **Observed, not explained:** `band_layout: minimal` passed as a per-session `--settings` through a pilot-only process wrapper (`claudeCode.claudeProcessWrapper`) did not take effect in the native panel; the band kept the `auto` style. In the same session Claude Code did not log its usual "no pluginConfigs … every option is its default" line for Context Guardian, so it received some options. The same wrapper, binary and settings in an interactive CLI session drew the `minimal` band. The cause is **not determined**. One hypothesis, not verified, is that the panel's SDK startup settings take precedence over command-line `--settings`. Setting `band_layout` through `/config` or user `pluginConfigs` in the native panel has not been tested.
  - **Not visually verified in the native panel:** `minimal` layout and the CRIT state. Both are covered by engine tests on the VS Code surface. Both were also verified live in the VS Code **integrated terminal** in Run 6b: CRIT in S2, `minimal` in S3 (OK state only).
- **Label in `/guardian` (corrected in commit `1c669da`):** the pane now labels the configured compaction window (`rawMaxTokens`, 100k in the verified 2.1.308 pilot configuration) as "compaction window" (`hooks/core.ts`, `autoCompactLine`). Before that commit it said "effective window", which is Claude Code's term for the smaller figure above (80k in that configuration). Only the label changed; the value and the 67k threshold are as before.
- **Large windows:** with a 1M-token window and no compaction window configured, Claude Code's threshold is 967k (EVAL-AUTOCOMPACT.md), so the 60%/80% alerts are reached only in very long sessions. A smaller `CLAUDE_CODE_AUTO_COMPACT_WINDOW` brings them closer: with 100,000, WARN is at 40,200 tokens and CRIT at 53,600.
- **CTX and alerts use different bases:** CTX in the band is the fill of the model window, as in the status line. AC, and by default (`alert_basis: auto-compact`) the alerts too, measure against the auto-compaction threshold, so an alert comes before auto-compaction whenever a valid threshold has been read. Until then (before the first response, while every read so far has failed, or when the only threshold read was for another window) the alerts fall back to the model window. With `alert_basis: window`, or during that fallback, auto-compaction can trigger before an 80% alert when the compaction window is smaller than the model window.
- **Headless sessions** (`claude -p`, SDK) draw nothing. The mod still observes, and toasts go nowhere.
- **Hung hook:** a hook stuck in a busy loop costs roughly 6–8 s once, then Claude Code unloads the mod for the rest of the session. A failing or non-compiling mod costs nothing (see RESULTS.md).
- **Surfaces:** live sessions on macOS cover the terminal CLI (milestone 2, Claude Code 2.1.306), the VS Code native panel (Run 6a) and the VS Code integrated terminal (Run 6b), both on 2.1.308. Desktop rendering is covered only by the test kit. Windows is untested.
- **UI driver:** the live interface check reads the terminal's raw output. Ink redraws only changed cells, so the driver matches loosely; it is no substitute for a person looking at the screen.

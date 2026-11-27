# context-guardian

A Claude Code mod that shows how full the context window is and what each turn cost in tokens, using only figures Claude Code itself reports.

```
CTX 4% AC ≈62% ▲WARN in 42k out 62 · cache 85% · 42k/1.00M [ Handoff ] [ Details ] [ Hide ]   (wide)
CTX 4% AC ≈62% ▲WARN [ Handoff ] [ Details ]                                                  (narrow)
```

**Version 0.2.1.** MIT licensed. Built on Claude Code's early-access Mods API.

## Install

In Claude Code:

```text
/plugin install context-guardian --marketplace Tikio27/claude-dev-toolkit
```

Or from a shell:

```bash
claude plugin marketplace add Tikio27/claude-dev-toolkit
claude plugin install context-guardian@claude-dev-toolkit
```

The shell commands were checked on Claude Code 2.1.332; the one-step `/plugin install … --marketplace` form is the one Claude Code's validator recommends and was not run.

## Requirements and validated scope

- **Verified:** Claude Code **2.1.309** on **macOS**, terminal CLI (in an emulated terminal), small synthetic repositories, Haiku 5.5. Earlier pilots covered 2.1.306 and 2.1.308, including the VS Code surfaces; those were not repeated on 2.1.309. **vNext:** Claude Code **2.1.317** and **2.1.318** on macOS: tests, plugin validation, zero-request live sessions in an emulated terminal, a real-model check (Haiku 5.5), and install and uninstall from a local marketplace (isolated configuration). In VS Code (integrated terminal and native panel) only a user-reported visual check, with no version recorded.
- **Not verified:** Linux, Windows, other Claude Code versions, the VS Code integrated terminal and native panel on any specific version since 2.1.308, the desktop app, updating from anything but a local-folder marketplace (that update was rehearsed on 2.1.317 and 2.1.318), a hosted (git or remote) marketplace. Do not assume they work. The Mods API may change between Claude Code releases without notice. Evidence per version and surface: [COMPATIBILITY.md](../../docs/COMPATIBILITY.md).
- No other software is needed (no Node, no Git).

## Workspace trust

Claude Code loads a mod's hooks only after you accept the workspace trust prompt for the folder. In an untrusted folder Context Guardian is **silently inactive**: no band and no `/guardian`. Accept the prompt and restart the session.

## What you get

- **Band above the prompt:** context fill and tokens against the model's window, plus the last turn's total input and output tokens and cache share. The `CTX` label's colour follows the model window and the configured thresholds: grey means no figure yet, green is below the warning percentage, yellow is at or above it, and red is at or above the critical percentage (60% and 80% by default). The `minimal` layout draws no colour. The handoff button and alerts follow the alert basis (see `alert_basis`).
- **Auto-compact indicator:** a separate `AC ≈49%` segment (`AC ~49%` in the `minimal` layout) showing how close the context is to Claude Code's auto-compaction threshold. The threshold comes from Claude Code's local `/context` breakdown, which sends no request. The distance to it is approximate (`≈`), because Claude Code decides on its own count. It shows `AC off` when compaction is disabled, and nothing when no valid threshold is reported. `/guardian` shows the threshold itself and the compaction window it applies to.
- **One alert per threshold crossing:** a toast at warning and another at critical. It doesn't repeat while the fill stays above the line, and re-arms only after the fill drops 5 points below it, for example after `/compact`.
- **Pane** (`/guardian`, or the band's **Details** button), per session:
  - a trend sparkline of context fill;
  - a per-turn table of input, output, cache read, cache write, cache share and duration;
  - compactions with their before and after size;
  - rate-limit windows, when the API reported them;
  - session cost, as Claude Code estimates it.
- **Dashboard (`/guardian`, M3):** the pane adapts to the room it gets. Wherever it is placed, the **status header** (status word, context %, tokens, auto-compaction proximity) and the **action row** (`[ Prepare handoff ]`, plus `[ Show band ]` when the band is hidden) are its first rows, so clipping at the bottom can never hide them.
  - **Full** (a docked panel, or a tall box): header, actions, then the cards **Context**, **Auto-compaction**, **Last turn**, the per-turn table, **Session**, **Limits**, **Compactions** and **Composition (estimate)**, with text usage bars. Measured figures come first and the long estimate last. `/guardian tokens`, `limits`, `compaction` or `composition` moves that section to the top. The docked pane scrolls as one body (Up/Down), so its header and Prepare handoff scroll away with it.
  - **Sections** (a framed box above the prompt, about 11 rows): header, actions, a section picker (**Overview**, **Tokens**, **Composition**, **Limits**, **Compaction**, **Help**, and **History** once history is on or something is saved) and one section at a time, fitted to the rows available.
  - **Strip** (very small): header, actions and five one-line facts (the fifth is the session timer).
  - **Composition (M4):** what fills the context window by category (system prompt, tools, memory, messages, free space), as Claude Code's own *local estimate*. It comes from the same single local read already used for the auto-compaction threshold: no extra request, no model call, nothing saved. Each line says whether a figure is *measured* (reported by the API) or *estimated*, and the card states that it is not an exact attribution of tokens; the Messages row follows the last measured response. Before the first response, or if the read fails, the card says `not read yet` / `not available`. Memory-file paths and tool names that the same read contains are never stored or shown.
  - **Help (M4, extended in vNext):** three parts, in this order.
    - **Diagnostics:** what is missing, out of date or misconfigured, each with what to do: `!` is worth acting on (an option that was ignored, turns completed with no context reported, no auto-compact threshold while alerts are meant to use it), `·` explains an expected state (figures from before a compaction, the band hidden, interrupted turns without usage).
    - **Data sources:** one line per figure with its class: **OBSERVED** (Claude Code reported it), **DERIVED** (calculated here from observed figures), **ESTIMATED** (≈, the cost, Composition) or **UNAVAILABLE** (shown as —, never guessed). Each line names its source and, where it has a timestamp, its freshness: *current* (provably taken after the latest turn started), *not refreshed in the latest turn*, *from before the latest compaction*, *marked for a re-read*, *for another model window* or *unknown* (the timestamps kept cannot prove either way; nothing is guessed). The Composition estimate is re-read by the `/guardian` command, not by the band's Details button. Rate limits and the cost carry no timestamp, so their freshness is not tracked.
    - **Terms:** a glossary of every abbreviation on screen, each with source, calculation, how to read it, limits and an example.

    **Configuration guide (vNext, read-only):** `/guardian setup` (also `guide`, `settings`) shows every Context Guardian option with its current value and status (default, your choice, change recommended, managed/locked), and a recommendation only where the current value is invalid or does not work in this setup (a warn/critical pair in the wrong order, a handoff command that is rejected or does not exist in the session, alerts set to the auto-compact threshold while auto-compaction is off). For each recommendation it prints the exact `/config <key>=<value>` line to type. It never changes anything: Claude Code keeps plugin options in your **user** settings, so a change affects every project that uses that Claude Code user configuration, and project settings are not read for plugin options. Claude Code reports options with their defaults filled in, so an option set to its default looks the same as one never set. `[ Close ]` returns to the dashboard.

    **Language (vNext):** option `language`, `en` (default) or `es`. Everything Context Guardian shows (band, pane, Help, glossary, diagnostics, alerts and notices) follows it; a missing translation falls back to English. Set it in `/config`; like every option it is kept in your user settings, and Claude Code reloads the plugin at once. Category names in Composition are Claude Code's own and stay as reported. In Spanish the status codes `OK`, `▲WARN`, `✖CRIT`, `CTX`, `AC` and `AC off` stay as codes, and the band never shows less than the English band at the same width.

    **Session timer (vNext):** the Session card (and the History view) shows `elapsed HH:MM:SS · active HH:MM:SS`. *Elapsed* is wall-clock time since Context Guardian started, `/clear` or a resume. *Active* adds up the length Claude Code reports for each completed turn (the "Baked for 1m 4s" figure): time Claude Code spent on your turns, including tools and waits inside them. **It is not keyboard or human activity.** The pane updates it once a second only while it is shown; Help and the guide do not tick. If the system clock moves back, elapsed is not shown.

    **History (vNext, off by default):** with `history_enabled` on, Context Guardian saves one record per conversation: start time, elapsed and active time, turn count, token sums, compactions and how it ended. **Never prompts, responses, file names, paths or credentials**; the project and the session are stored as salted hashes. **Where:** Context Guardian's own store file in your Claude Code configuration folder (`plugins/store/context-guardian_…json`), shared by every project. **Kept** `history_days` days (default 30), at most 200 conversations. Saved about once a minute when something changed and at the end of a conversation, never from the turn-completion hook itself. `/guardian history` (also `hist`, `historial`, `time`) shows the earlier conversations of this project (other projects are counted, never listed), says what is saved, where and for how long, and offers **Clear history**, which asks first (`/guardian history clear` opens that question). With history off nothing is written; opening `/guardian history` reads the store once, so anything an earlier session saved can be seen, exported and cleared. **Lifecycle (observed on Claude Code 2.1.317 and 2.1.318):** the store file is persistent local storage. **Disabling** Context Guardian, **uninstalling** it and **removing the marketplace** leave it and its records in place, and a **reinstall** shows them again. Uninstalling **does remove Context Guardian's options**, so after a reinstall `history_enabled` is back to its default (off): the earlier records can be seen, exported and cleared, but nothing new is saved until you turn history on again. **Clear history** is the supported way to delete them, so use it before uninstalling if you want them gone; after an uninstall they stay in that file until you reinstall and clear them or delete the file yourself. A `--plugin-dir` session keeps a separate store file (`context-guardian_inline-…`). Claude Code's own session data in the same configuration folder (transcripts under `projects/`, the prompt history) is not Context Guardian's: it is kept with or without the plugin, and Context Guardian never reads, changes or deletes it.

    **Not lossless across windows.** Each save rewrites the whole history from what that window just read. Two Claude Code windows with history on can overwrite each other's update when their saves overlap (shown in a stress test, where one window's reads did not see the other's writes for over a second; how often it happens at the normal rate of one save a minute was not measured). A later save of that window may restore its own record, but this is not guaranteed. If you need every conversation recorded, keep history on in one window at a time.

    **Export (vNext):** in `/guardian history`, **Copy JSON** and **Copy CSV** (or `/guardian history export json|csv`, also `exportar`) put this project's saved records on the clipboard of the screen you pressed it on, only when you ask: the same fields that are stored (opaque record and project ids, ISO 8601 UTC times, durations in ms, token sums, compactions, how it ended) plus a schema version; JSON also carries a definition of every field. Never the salt, a path, a raw session id, a prompt or a response. Retention and validation apply as in the History view. Nothing is written to a file and nothing is sent anywhere; the transcript only gets the outcome (how many records, which format). **Destination:** the clipboard, written by Claude Code itself (in a terminal, the system clipboard tool such as `pbcopy` and the terminal's OSC 52 clipboard); no permission prompt is involved. Any other plugin that watches copies (`ui.copy`) can see the copied text, as with any copy. In a small pane the buttons give way and the command still works.

    **Changing an option mid-session** reloads the plugin; the observed counters, turn ids and fired alerts of the session are kept (a new session, `/clear` and resume start them again).

    Open it with the `[ Help ]` button (`[ Back ]` returns), the `Help` entry in the section picker, or `/guardian help` (also `glossary`, `terms`, `?`, `diagnostics`, `sources`, `status`). It scrolls; the header and actions stay first. When something needs action, Full mode (and Sections' Overview, if there is room) leads with one line naming it and pointing at Help. Diagnostics only explain: they never change a figure, a threshold or an alert, and nothing extra is read.
  - `/guardian tokens` (or `overview`, `composition`, `limits`, `compaction`, `help`; aliases such as `session`, `mix`) opens a section directly. The pane asks for keyboard focus and **closes with Escape**. After `/compact` the context figure is labelled "as of the last response, before the compaction" until the next response arrives.
  - `pane_layout: classic` restores the earlier single-list pane.
- **Token and compaction alerts (M5):** three optional alerts, separate from the percent WARN/CRIT thresholds (which are unchanged). Each fires one toast per crossing; `0` turns it off.
  - `alert_context_tokens` (default 0, off): the *measured* context reaches N tokens. Re-arms after the context falls about 10% below N (for example after `/compact`). While reached, the band also offers the existing **Handoff** button (it still only fills an empty prompt; you press Enter).
  - `alert_session_tokens` (default 0, off): *observed fresh tokens* reach N. Fresh = input + cache write + output as the API reported per turn: a calculated sum, **not billing and not unique tokens**. Cache reads are shown separately and never counted. Fires once.
  - `alert_compactions` (default 3): *observed compactions* reach N, manual and automatic. Fires once.
  - **Observed means observed:** the counters cover only what Context Guardian saw since it started in this process or since the last `/clear` or resume. Earlier history is unknown and never inferred, so a resumed conversation starts at zero. The pane shows these lines in the Context, Compactions and Session cards.
- **Keyboard and mouse:** click a band button, or Tab to it and press Enter; `/guardian` opens the pane from the prompt. Letter keys work only while the band has the keyboard focus. What pilot testing on Claude Code 2.1.308 showed (other versions and terminals not tested):
  - **VS Code integrated terminal:** press Ctrl+X, release Ctrl, then press Tab to move the focus to the band; `d` then opens Details. `h` is Handoff's key, but wasn't confirmed in the same test. Holding Ctrl while pressing Tab didn't work there.
  - **VS Code native panel:** letter keys did nothing, even with a button focused. Click or use Tab + Enter instead.
- **Handoff buttons:** the band's **Handoff** button (shown at warning or critical, when it fits) and the pane's **Prepare handoff** button both put `/session-handoff:handoff` in the prompt box. They only do this when you press them and the box is empty, and never submit it: you still press Enter. Works with the separate `session-handoff` plugin, but doesn't require it.

Nothing is automatic beyond the toast. The mod never compacts, submits, ends a session, calls a model, reads or writes files, or uses the network. Its only persistent write is the opt-in history above, through Claude Code's own plugin store. The per-turn table and the counters are held for the current session only, and `/clear` resets it.

## Configuration

Settings appear in `/config`, or under `pluginConfigs` in settings:

| Option | Default | Meaning |
|---|---|---|
| `warn_percent` | 60 | Warning threshold, 1–99 |
| `critical_percent` | 80 | Critical threshold. Must be above the warning one; otherwise both fall back to 60/80 and a toast says so |
| `show_band` | true | Show the band above the prompt |
| `history_turns` | 50 | Per-turn rows kept in memory, 1–500 |
| `handoff_command` | `/session-handoff:handoff` | What the button puts in the prompt. An empty value hides the button |
| `band_layout` | `auto` | `auto` fits the band to the available width; `compact` always shows only the essentials (CTX, AC, status, Handoff, Details); `minimal` is plain ASCII text without colour, the stable fallback |
| `pane_layout` | `auto` | `auto` is the dashboard above; `classic` is the earlier single-list pane (no picker; no focus or Escape request) |
| `alert_basis` | `auto-compact` | What the thresholds measure: Claude Code's auto-compact threshold when it reports a valid one (otherwise the model window), or always `window` |
| `alert_context_tokens` | 0 (off) | One alert when the *measured* context reaches this many tokens (1,000 or more, or 0) |
| `alert_session_tokens` | 0 (off) | One alert when the *observed fresh tokens* (input + cache write + output, cache reads excluded) reach this many. A calculated sum, not billing |
| `alert_compactions` | 3 | One alert when this many compactions have been observed since Context Guardian started or was reset; 0 turns it off |
| `history_enabled` | false | Keep a local history of per-conversation figures (see History above). Applies to every project |
| `history_days` | 30 | Days a saved conversation is kept, 1–365 (at most 200 conversations in all) |

Every option has a default, so nothing has to be set; the installer's "options not yet set" message can be ignored.

## Known limitations

- **Performance (accepted exception):** in the isolated test engine the `turn.complete` hook has a median of about 17 ms against an original target of 10 ms (about 26 ms before the M7 optimisation), and `session.measure` about 10.5 ms against 25 ms. Measured with locally answered turns in an emulated terminal; real-model sessions were not measured.
- **Duplicate alert race (known technical debt):** the alert checks read, evaluate and write their flags without comparing, so two overlapping evaluations can both fire the same alert once. Reproduced in tests, not seen live.
- **If a history write fails** the observed totals still count the turn and the per-turn table may lack its row; the alert is evaluated on the next turn.
- **No token savings are demonstrated.** By the engine's own local estimate Context Guardian adds nothing to the startup context; nothing here measures what it saves.
- The Mods API is early access; key handling differs between surfaces (see the keyboard notes above).

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| No band, `/guardian` unknown | Folder not trusted (accept the prompt, restart), `show_band` off, or plugin not enabled (`claude plugin list`) |
| `/guardian` works, band missing | Another plugin drawing above the prompt may hide it; only one such band is drawn and load order decides. Put Context Guardian first |
| Figures show `—` | Claude Code has not reported them yet (before the first response); nothing is estimated |
| `AC` segment absent or `AC off` | Claude Code reports auto-compaction as unavailable or disabled for this model |
| Config warning toast | An option was invalid and its default was used; the toast names it |

See the [toolkit README](../../README.md) for installation and the [design notes](../../docs/CONTEXT-GUARDIAN.md) for which figures are real and which are estimates.

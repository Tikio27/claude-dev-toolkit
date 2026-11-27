# Evaluation: showing the effective auto-compaction threshold in Context Guardian

Status: **implemented** in commit `4926819`. The implemented `alert_basis` defaults to `auto-compact`, not `window` as proposed below. Current behaviour is described in [CONTEXT-GUARDIAN.md](CONTEXT-GUARDIAN.md). The rest of this document is the original evaluation, kept as written.

## Source

`$.session.usage({ breakdown: 'summary' })` returns `context.breakdown`. The API documents that `summary` "estimates locally and sends none", meaning no token-count or model requests. Among its fields:

| Field | Meaning (API docs) | Nature |
|---|---|---|
| `autoCompactThreshold` | "The token count at which auto-compaction runs; absent when it is off" | The engine's configured trigger, not an estimate |
| `isAutoCompactEnabled` | Whether auto-compaction is on | Configuration |
| `rawMaxTokens` | The window the threshold is measured against: the model's limit, or a smaller compaction window | Configuration |
| `autocompactSource` | Who set that window: `env` (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`), `settings`, `clientdata`, `experiment`, `model-default`, `unknown-model`, `auto` | Configuration |
| `totalTokens` / `percentage` | Category totals | **Local estimate** |

## Probe results

These came from a throwaway mod in the scratchpad, run with the VS Code extension's bundled `claude` 2.1.306 in headless mode.

| Run | Model window | `autoCompactThreshold` | `rawMaxTokens` | Source | Real fill (status line) | Estimated fill vs compaction window | Call time |
|---|---|---|---|---|---|---|---|
| Default | 1,000,000 | **967,000** | 1,000,000 | `model-default` | 3% | 4% | 494 ms (first call) |
| `CLAUDE_CODE_AUTO_COMPACT_WINDOW=100000` | 1,000,000 | **67,000** | 100,000 | `env` | 3% | **37%** | 39 ms |

- **No extra model calls:** the same models appeared as without the probe (`claude-opus-5-5` plus Claude Code's own `claude-haiku-5-5`), and total input matched the baseline.
- **It responds to real configuration:** the threshold moved from 967k to 67k with the environment variable, and the source changed accordingly.
- **It closes a real blind spot:** with a smaller compaction window, today's band says `ctx 3%` while auto-compaction is roughly halfway to triggering. That case is already listed as a limitation.

## Proposed design (if approved)

- **When to read:** read the breakdown once at `session.start`, then again only when an event shows the relevant figures changed: `session.measure` with a different `context.window` (model switch), or after `session.compact`. No polling, no timers, no per-turn calls. A cold call costs about 0.5 s of local work, off the render path; later calls take about 40 ms.
- **Display rule:**
  - Show only `autoCompactThreshold` and `autocompactSource`, both engine configuration. Example: `auto-compact at 967k (model default)`.
  - The distance to it uses the **real** `context.tokens` from the status-line figures, shown with `≈` and labelled "approx." The engine decides compaction on its own count, which can differ slightly.
  - Never show the category-estimate totals as if they were measurements.
- **When off or missing:** if auto-compaction is off, show `auto-compact off`. If the field is absent or the call fails, show nothing. Never fall back to a guessed default.
- **Thresholds:** optionally a setting `alert_basis: window | autocompact`, default `window` (today's behaviour). With `autocompact`, the 60%/80% alerts measure against the compaction threshold instead of the full window.
- **Tests:** engine tests for a present, absent, disabled and changing threshold, and for no call per turn (a spy counts `session.usage` calls with `breakdown`). A static check that `breakdown: 'full'` never appears.

## Risks

- The field belongs to the early-access API and the `/context` machinery. Re-verify after updates (pilot Stage 5).
- The first call costs about 0.5 s of local CPU per session start. It runs in the hooks worker, not on the terminal's render path; the pilot should confirm no visible lag.
- `rawMaxTokens` and the threshold describe the engine's compaction window, which may be smaller than the model window shown today. The band would need to show both clearly, for example `ctx 3% of 1.00M · auto-compact ≈ 49% of the way (67k, env)`.

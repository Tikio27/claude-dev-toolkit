// Plain-language glossary for the /guardian help view (M4; six-part entries since vNext Phase 3). Data only.
//
// `terms` lists every abbreviation or symbol the band and the pane print for that concept, so a test can check that nothing shown on
// screen is left unexplained. Each entry says what the figure is (text), where it comes from (source), how it is worked out
// (calculation), how to read it (reading), what it cannot tell you (limits) and an example. `classes` are the provenance classes of
// the figures it explains (see provenance.ts): OBSERVED, DERIVED, ESTIMATED; anything missing is UNAVAILABLE and shown as —.
// The wording follows the code; a test checks the figures quoted here against the defaults.
import type { Provenance } from './provenance.ts'
import type { Lang } from './i18n.ts'
import { GLOSSARY_ES } from './glossary-es.ts'

export type GlossaryEntry = {
  title: string; terms: readonly string[]; classes: readonly Provenance[]
  /** Definition. */
  text: string
  source: string; calculation: string; reading: string; limits: string; example: string
}

export const HELP_INTRO = 'Measured figures are OBSERVED (Claude Code reported them); DERIVED ones are calculated from them; ESTIMATED ones (≈, cost, Composition) are approximate; UNAVAILABLE ones are shown as — and never guessed. Up/Down scrolls, Esc closes.'

/** The labels the Help view prints before each part, in order. */
export const GLOSSARY_PARTS: ReadonlyArray<['source' | 'calculation' | 'reading' | 'limits' | 'example', string]> = [
  ['source', 'Source'], ['calculation', 'Calculation'], ['reading', 'Reading it'], ['limits', 'Limits'], ['example', 'Example'],
]

export const GLOSSARY: readonly GlossaryEntry[] = [
  { title: 'Context % (CTX)', terms: ['CTX', 'k', 'M', 'tokens'], classes: ['OBSERVED', 'DERIVED'],
    text: 'How full the model\'s context window is. k is thousand, M is million.',
    source: 'session.measure, or Claude Code\'s local usage read at session start (no request): the input tokens of the last API response and the model window, as Claude Code reports them.',
    calculation: 'Claude Code\'s own percent when it reports one (OBSERVED); otherwise tokens over window (DERIVED).',
    reading: 'Higher means less room before auto-compaction or the window limit. The colour and the word (OK, ▲WARN, ✖CRIT) follow the thresholds.',
    limits: 'It keeps its old value after /compact until the next response; Data sources then says "from before the latest compaction".',
    example: 'CTX 42% · 84k of 200k: the last response used 84,000 of 200,000 tokens.' },
  { title: 'Auto-compaction (AC ≈)', terms: ['AC', '≈'], classes: ['OBSERVED', 'ESTIMATED'],
    text: 'Claude Code compacts the conversation by itself when the context reaches a threshold. AC ≈N% is how far the context is toward it.',
    source: 'The threshold and where it was set come from Claude Code\'s local /context breakdown (summary form: no request is sent), read after the first response, after a model switch or a compaction, and by the /guardian command once a response has reported the context (the band\'s Details button opens the pane without a read).',
    calculation: 'Context tokens over the threshold, rounded.',
    reading: 'At ≈100% Claude Code is about to compact. With alert_basis "auto-compact" (the default) the alerts use this distance.',
    limits: 'The threshold is configuration (OBSERVED); the distance is approximate (≈, ESTIMATED) because Claude Code decides on its own count. A threshold read for another window is never applied.',
    example: 'AC ≈88%: 850k tokens of a 967k threshold.' },
  { title: 'Compactions', terms: ['compaction'], classes: ['OBSERVED'],
    text: 'Manual (/compact) or automatic compactions of the conversation, with its size before and after.',
    source: 'session.compact, after Claude Code finished the compaction.',
    calculation: 'None: before and after are Claude Code\'s own counts.',
    reading: '"conversation X → Y" shows how much the compaction removed.',
    limits: 'X and Y are the conversation as Claude Code counts it, not the full request: the system prompt, tools and plugin context are added again afterwards.',
    example: '1 compaction · last manual: conversation 170k → 30k.' },
  { title: 'Thresholds and status', terms: ['OK', 'WARN', 'CRIT', 'warn', 'critical'], classes: ['DERIVED'],
    text: 'OK, ▲WARN and ✖CRIT are words as well as colours: below warn, at or above warn, at or above critical.',
    source: 'Your warn_percent and critical_percent options (default 60% and 80%).',
    calculation: 'One alert when the measure first reaches warn and one at critical. They measure against the auto-compact threshold when it is known, otherwise the model window (option alert_basis). An alert re-arms only when the same measure that fired it falls below its threshold minus 5 points; switching between the two measures never re-arms it, and while that measure cannot be read the alert stays quiet. A new model window starts fresh.',
    reading: '▲WARN: plan a handoff. ✖CRIT: hand off or /compact soon.',
    limits: 'Nothing runs automatically: an alert is a notice, and Prepare handoff only fills an empty prompt.',
    example: 'At 62% of the threshold: ▲WARN and one notice; the next notice comes at 80%.' },
  { title: 'Tokens and cache', terms: ['in', 'out', 'cache', 'c.read', 'c.write', 'hit'], classes: ['OBSERVED', 'DERIVED'],
    text: 'in is all input tokens of the turn; out is the output; c.read was served from the prompt cache, c.write was stored for later.',
    source: 'turn.complete: the usage the API reported for the turn: uncached input, out, c.read and c.write are OBSERVED.',
    calculation: 'in = uncached input + cache write + cache read (DERIVED). hit = c.read over in (DERIVED). Session totals add up the turns kept in the table (DERIVED).',
    reading: 'A high hit means most input came from the cache, which is cheaper and faster.',
    limits: 'A turn that reported no usage (often an interrupted one) shows — and adds nothing to the totals. When the cache figures are not reported, in counts the uncached input only and hit is —.',
    example: 'in 17.5k · out 4 · c.read 10k · c.write 7.5k: hit 57%.' },
  { title: 'Turn time', terms: ['time', 'interrupted', 'int.'], classes: ['OBSERVED'],
    text: 'How long the turn took, and whether it was interrupted.',
    source: 'turn.complete: the duration and the interrupted flag Claude Code reports.',
    calculation: 'None; shown in seconds.',
    reading: '"interrupted" (int. when narrow) means the turn was stopped before it finished, for example with Esc.',
    limits: 'Claude Code\'s measure for the whole turn; it is not split into model and tool time.',
    example: '12s interrupted.' },
  { title: 'Trend', terms: ['trend'], classes: ['DERIVED'],
    text: 'A small chart of the context % over this session, one mark per measurement.',
    source: 'Each context % this session (session.measure).',
    calculation: 'Each mark is the percent in eighths: ▁ is low, █ is full.',
    reading: 'A steep rise means large tool output or long answers.',
    limits: 'Session only; up to 200 measurements are kept and the newest that fit are drawn.',
    example: '▁▂▂▃▅ : the context grew from about 10% to 60%.' },
  { title: 'Rate limits', terms: ['rate limit', '5-hour', '7-day'], classes: ['OBSERVED'],
    text: 'The 5-hour and 7-day usage windows Claude Code reports, with the reset time.',
    source: 'session.measure or the start-up usage read, when Claude Code reports them (subscription accounts).',
    calculation: 'None; the reset time is shown in UTC.',
    reading: 'Near 100% you may be slowed or stopped until the reset.',
    limits: 'Shown only when reported; their freshness is not tracked (they carry no timestamp of their own).',
    example: '5-hour rate limit 48% used, resets 2026-10-23 22:40 UTC.' },
  { title: 'Composition (estimate)', terms: ['Composition'], classes: ['ESTIMATED'],
    text: 'Categories of what fills the window: system prompt, tools, memory, messages, free space and so on.',
    source: 'Claude Code\'s local /context breakdown (summary form: no request is sent), read with the auto-compact threshold and by the /guardian command once a response has reported the context.',
    calculation: 'Claude Code counts the categories locally; Context Guardian keeps only label, tokens and kind, and lists the largest first.',
    reading: 'Shows which part to trim: large tool or MCP rows, long memory files, many messages.',
    limits: 'An estimate: its total can differ from the measured context, and it is not an exact attribution of tokens. Memory file paths and tool names are never read or shown.',
    example: 'in use ≈120k (estimate) · measured 118k (last response).' },
  { title: 'Measured vs estimated', terms: ['—', 'measured', 'estimate', 'OBSERVED', 'DERIVED', 'ESTIMATED', 'UNAVAILABLE'], classes: ['OBSERVED', 'DERIVED', 'ESTIMATED', 'UNAVAILABLE'],
    text: 'Every figure belongs to one class, listed figure by figure under Data sources at the top of Help.',
    source: 'OBSERVED: reported by Claude Code (context, tokens, cache, durations, rate limits, compactions). DERIVED: calculated here. ESTIMATED: ≈ figures, the cost and Composition.',
    calculation: 'DERIVED figures use only OBSERVED ones: hit rate, totals, counts, the trend.',
    reading: 'Trust OBSERVED first; read ESTIMATED as a guide.',
    limits: 'UNAVAILABLE figures are shown as — or "not reported", never guessed. Freshness is judged by events (the start of the latest turn, the latest compaction), not by how old a figure is, and only what the kept timestamps prove is claimed; otherwise it is shown as unknown.',
    example: 'Context % · OBSERVED · session.measure or the start-up usage read (last API response) · current.' },
  { title: 'Token alerts', terms: ['fresh', 'observed', 'alert'], classes: ['OBSERVED', 'DERIVED'],
    text: 'Optional alerts on absolute sizes, separate from the percent alerts. Both are off by default; each fires once.',
    source: 'The measured context (session.measure) and the usage of each turn (turn.complete).',
    calculation: 'Context alert: the measured context reaches N tokens; it re-arms after falling about 10% below. Session alert: observed fresh tokens reach N, where fresh = input + cache write + output per turn (DERIVED).',
    reading: 'Use them for a hard size limit that does not depend on the window.',
    limits: 'Fresh tokens are a calculated sum, not billing and not unique tokens. Cache reads are shown apart and never counted. Turns without usage add nothing, so when every turn has an id the sum is a lower bound (ids are remembered for the last 200 turns; an older one seen again would count twice); a turn without an id cannot be de-duplicated, so a repeat could be counted twice and no bound holds.',
    example: 'alert_session_tokens 2000000: one notice when the observed fresh tokens pass 2M.' },
  { title: 'Compaction count', terms: ['observed'], classes: ['DERIVED'],
    text: 'Compactions Context Guardian saw since it started or was reset (/clear, resume), manual and automatic.',
    source: 'session.compact events this session.',
    calculation: 'Counted per event. An event that repeats the previous compaction (same trigger, same before and after counts, less than 2 s later) counts once; events without both counts are always counted.',
    reading: 'Several compactions in one session suggest a handoff to a fresh session.',
    limits: 'Earlier history is unknown and is never inferred. The alert (default 3) fires once; 0 turns it off.',
    example: 'observed: 2 (1 manual, 1 auto) · alert at 3: not reached.' },
  { title: 'Session cost', terms: ['cost'], classes: ['ESTIMATED'],
    text: 'What this session cost so far, as Claude Code estimates it.',
    source: 'session.measure or the start-up usage read, when Claude Code reports it.',
    calculation: 'None; shown in US dollars.',
    reading: 'A rough guide to how heavy the session is.',
    limits: 'It is not a bill; its freshness is not tracked.',
    example: 'session cost $0.42 (Claude Code\'s estimate).' },
  { title: 'Diagnostics (! and ·)', terms: ['diagnostics', 'issue', '!'], classes: ['DERIVED'],
    text: 'Plain notes on figures that are missing, out of date or misconfigured, each with what to do.',
    source: 'The same state the pane shows; nothing extra is read and no request is sent.',
    calculation: 'Rules over that state: for example, turns completed but no context reported, or an option that was ignored.',
    reading: '! is something you may want to act on; · explains an expected state that resolves by itself.',
    limits: 'Diagnostics explain; they never change a figure, a threshold or an alert. For installation or log problems, run the Toolkit Health Check (scripts/health-check.mjs).',
    example: '! option ignored: warn_percent must be between 1 and 99; using 60.' },
  { title: 'Elapsed and active time', terms: ['elapsed', 'active', 'HH:MM:SS'], classes: ['DERIVED'],
    text: 'How long this conversation has run (elapsed) and how long Claude Code spent on its turns (active).',
    source: 'Elapsed: the engine clock, from when Context Guardian started, /clear or a resume. Active: the wall-clock length Claude Code reports for each completed main-thread turn (turn.complete), the figure behind its "Baked for 1m 4s" line.',
    calculation: 'Elapsed = now minus that start. Active = the lengths of the counted turns, added up; each turn once (by its turn id); subagent turns are inside their main turn and not added again.',
    reading: 'HH:MM:SS, hours not capped. In the pane it updates once a second while the pane is shown; active grows when a turn completes.',
    limits: 'Active is not keyboard or human activity: a turn includes tool runs and any wait inside it, and a running turn counts only when it completes. Elapsed runs while the computer sleeps; if the system clock moves back it is not shown. A resumed conversation starts again at 00:00:00.',
    example: 'elapsed 01:12:40 · active 00:18:05 (turns): 1 h 12 min since start, of which Claude Code worked about 18 minutes.' },
  { title: 'History', terms: ['History', 'Hst', 'history_enabled'], classes: ['DERIVED'],
    text: 'Optional and off by default: the same session figures for earlier conversations of this project, saved locally.',
    source: "Context Guardian's own store file in your Claude Code configuration folder (plugins/store), written only while history_enabled is on.",
    calculation: 'One record per conversation (elapsed, active, turns, token sums, compactions, start and end), saved about once a minute when something changed and when the conversation ends; totals add up the records of this project.',
    reading: 'Earlier conversations of this project only; other projects are counted, never listed. Copy JSON and Copy CSV (or /guardian history export json|csv) put this project\'s saved records on the clipboard, only when asked: the same fields, never the salt, a path or a raw id; JSON includes the field definitions. Other plugins that watch copies can see the copied text.',
    limits: 'No prompts, responses, file names, paths or credentials are saved; the project and the session are opaque hashes. Records older than history_days (default 30) are deleted; at most 200 are kept. Not lossless across windows: each save rewrites the whole history from what its window just read, so two Claude Code windows with history on can overwrite each other\'s update when their saves overlap (seen in a stress test; how often at the normal rate of one save a minute is not known). A later save of that window may restore its own record, but this is not guaranteed. Clear history deletes everything after a confirmation.',
    example: '12 earlier conversations (last 30 days) · elapsed 09:40:12 · active 02:05:33.' },
  { title: 'Prepare handoff', terms: ['handoff', 'Handoff'], classes: [],
    text: 'Puts the handoff command in an empty prompt.',
    source: 'Your handoff_command option (default /session-handoff:handoff).',
    calculation: 'None.',
    reading: 'Press it, read the command, then press Enter yourself.',
    limits: 'It never sends the command. A draft in the prompt is never overwritten.',
    example: 'The prompt shows /session-handoff:handoff, waiting for Enter.' },
]

/** The glossary in a language (English for any language without its own). */
export function glossaryFor(lang: Lang): readonly GlossaryEntry[] {
  return lang === 'es' ? GLOSSARY_ES : GLOSSARY
}

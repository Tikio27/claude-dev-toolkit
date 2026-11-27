// Metric provenance (vNext Phase 3). Pure: no engine calls, no I/O, no clock.
//
// Every figure Context Guardian shows belongs to one class:
//   OBSERVED     reported by Claude Code as is (the API response's usage, the context figures, rate limits, compaction events)
//   DERIVED      calculated here from observed figures (cache hit, totals, counts, the trend)
//   ESTIMATED    an estimate, from Claude Code or approximate by nature (cost, Composition, the distance to auto-compaction)
//   UNAVAILABLE  not reported (yet): shown as — or "not reported", never guessed
// The base class of a metric is fixed in METRICS; at run time a metric whose input is missing is UNAVAILABLE instead, and a figure
// that Claude Code reports partly may move to DERIVED (a context percent calculated from tokens over window).
//
// Freshness is event-based, not wall-clock, so a line never goes out of date while the pane stays open without re-rendering:
//   current         provably taken after the latest turn started, or before any turn
//   behind          provably taken before the latest turn started (no later than the previous turn's completion)
//   unknown         the timestamps kept cannot prove either; nothing is guessed
//   pre-compaction  taken before the latest compaction; Claude Code reports new figures with the next response
//   stale           marked for a re-read (the auto-compact threshold after a compaction)
//   other-window    read for another model window (after a model switch); it does not apply
// Turn-based figures name their turn instead. Rate limits and the cost carry no timestamp of their own: their freshness is not tracked.
import type { GuardianContext, GuardianTurn, GuardianAutoCompact, GuardianRateLimit, GuardianCompaction, GuardianComposition, GuardianBudget, GuardianHistory } from '../types/index.d.ts'
import { elapsedOf } from './timer.ts'
import { percentOf, compactProximity, cacheHitPercent } from './core.ts'
import { EN } from './messages-en.ts'
import type { Messages } from './messages-en.ts'
import { reasonText } from './i18n.ts'

export type Provenance = 'OBSERVED' | 'DERIVED' | 'ESTIMATED' | 'UNAVAILABLE'
export const PROVENANCE_CLASSES: readonly Provenance[] = ['OBSERVED', 'DERIVED', 'ESTIMATED', 'UNAVAILABLE']
export type Freshness = 'current' | 'behind' | 'unknown' | 'pre-compaction' | 'stale' | 'other-window'

export type MetricId =
  | 'context' | 'window' | 'trend' | 'acThreshold' | 'acDistance' | 'turnTokens' | 'turnInput' | 'cacheHit' | 'turnTime'
  | 'keptTotals' | 'freshTokens' | 'cost' | 'rateLimits' | 'compactions' | 'compactionCount' | 'composition'
  | 'elapsed' | 'active' | 'history'

/** `glossary` is the title of the glossary entry that explains the metric (a test checks that it exists). */
export type MetricDef = { id: MetricId; label: string; base: Exclude<Provenance, 'UNAVAILABLE'>; source: string; glossary: string }

export const METRICS: readonly MetricDef[] = [
  { id: 'context', label: 'Context %', base: 'OBSERVED', source: 'session.measure or the start-up usage read (last API response)', glossary: 'Context % (CTX)' },
  { id: 'window', label: 'Model window', base: 'OBSERVED', source: 'session.measure or the start-up usage read', glossary: 'Context % (CTX)' },
  { id: 'trend', label: 'Trend', base: 'DERIVED', source: 'context % of each measurement this session', glossary: 'Trend' },
  { id: 'acThreshold', label: 'Auto-compact threshold', base: 'OBSERVED', source: 'local /context breakdown (no request)', glossary: 'Auto-compaction (AC ≈)' },
  { id: 'acDistance', label: 'Distance to auto-compaction', base: 'ESTIMATED', source: 'context tokens over the threshold', glossary: 'Auto-compaction (AC ≈)' },
  { id: 'turnTokens', label: 'Turn tokens', base: 'OBSERVED', source: 'turn.complete usage (uncached input, output, cache read, cache write)', glossary: 'Tokens and cache' },
  { id: 'turnInput', label: 'Turn input (in)', base: 'DERIVED', source: 'uncached input + cache write + cache read', glossary: 'Tokens and cache' },
  { id: 'cacheHit', label: 'Cache hit', base: 'DERIVED', source: 'cache read over all input of the turn', glossary: 'Tokens and cache' },
  { id: 'turnTime', label: 'Turn time', base: 'OBSERVED', source: 'turn.complete duration', glossary: 'Turn time' },
  { id: 'keptTotals', label: 'Totals of kept turns', base: 'DERIVED', source: 'sum over the turn table', glossary: 'Tokens and cache' },
  { id: 'freshTokens', label: 'Observed fresh tokens', base: 'DERIVED', source: 'input + cache write + output per turn', glossary: 'Token alerts' },
  { id: 'cost', label: 'Session cost', base: 'ESTIMATED', source: "session.measure or the start-up usage read (Claude Code's estimate)", glossary: 'Session cost' },
  { id: 'rateLimits', label: 'Rate limits', base: 'OBSERVED', source: 'session.measure or the start-up usage read', glossary: 'Rate limits' },
  { id: 'compactions', label: 'Compactions', base: 'OBSERVED', source: 'session.compact', glossary: 'Compactions' },
  { id: 'compactionCount', label: 'Compaction count', base: 'DERIVED', source: 'compactions seen since start or reset', glossary: 'Compaction count' },
  { id: 'composition', label: 'Composition', base: 'ESTIMATED', source: 'local /context breakdown (no request)', glossary: 'Composition (estimate)' },
  // Phase 5: the session timer (both DERIVED: from the engine clock, and from the reported turn lengths) and the saved history.
  { id: 'elapsed', label: 'Elapsed', base: 'DERIVED', source: 'engine clock minus the start of the observed counters', glossary: 'Elapsed and active time' },
  { id: 'active', label: 'Active (turns)', base: 'DERIVED', source: 'turn.complete durationMs of counted main-thread turns, added up', glossary: 'Elapsed and active time' },
  { id: 'history', label: 'History', base: 'DERIVED', source: "Context Guardian's store (figures saved from earlier conversations)", glossary: 'History' },
]

export type MetricStatus = {
  id: MetricId; label: string; provenance: Provenance; source: string
  /** Event-based freshness, when the metric has a timestamp to judge it by. */
  freshness?: Freshness
  /** When the figure was taken (engine clock, ms), when known. */
  at?: number
  /** Short plain-language detail: why it is unavailable, which turn, a lower bound... */
  note?: string
}

export type ProvenanceInput = {
  ctx: GuardianContext | null; turns: readonly GuardianTurn[]; series: ReadonlyArray<number | null>; ac: GuardianAutoCompact | null
  composition: GuardianComposition | null; compactions: readonly GuardianCompaction[]; limits: readonly GuardianRateLimit[]; cost: number | null
  budget?: GuardianBudget | null
  /** Phase 5: the engine time of this draw (undefined when it could not be read) and what is known about the saved history. */
  now?: number
  history?: GuardianHistory | null
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Freshness of a figure taken at `at` (engine ms), claiming only what the kept timestamps prove. A turn's measurements arrive before it completes,
 *  so a figure is current when it was taken after the latest turn STARTED. The turn's completion time is read after the rest of the hook chain,
 *  so completion minus the reported duration is never earlier than the real start: at or after it is provably current, and at or after the
 *  completion itself is too. At or before the previous turn's completion is provably behind. Anything in between (a hook delay, a read
 *  between turns followed by a turn without a duration, a start-up reading with no earlier turn kept) is unknown. */
export function freshnessOf(at: number, turns: readonly GuardianTurn[], compactions: readonly GuardianCompaction[]): Freshness {
  const lastCompact = compactions[compactions.length - 1]
  if (lastCompact !== undefined && at <= lastCompact.at) return 'pre-compaction'
  const last = turns[turns.length - 1]
  if (last === undefined) return 'current'                                 // before any turn: nothing newer can exist
  if (at >= last.at) return 'current'
  if (isNum(last.durationMs) && last.durationMs >= 0 && at >= last.at - last.durationMs) return 'current'
  const prev = turns.length >= 2 ? turns[turns.length - 2] : undefined
  if (prev !== undefined && at <= prev.at) return 'behind'
  return 'unknown'
}

export function metricStatuses(i: ProvenanceInput, m: Messages = EN): MetricStatus[] {
  const out: MetricStatus[] = []
  const mm = m as Record<string, unknown>
  const put = (id: MetricId, provenance: Provenance, extra: Partial<MetricStatus> = {}) => {
    out.push({ id, label: mm[`metric.${id}.label`] as string, provenance, source: mm[`metric.${id}.source`] as string, ...extra })
  }
  const missing = (id: MetricId, note: string) => put(id, 'UNAVAILABLE', { note })
  const { ctx, turns, ac } = i
  const last = turns[turns.length - 1]
  const ctxFresh = ctx ? freshnessOf(ctx.at, turns, i.compactions) : undefined

  // context %: Claude Code's own percent is observed; tokens over window, when it gave no percent, is derived.
  const pct = percentOf(ctx)
  if (!ctx || pct === undefined) missing('context', ctx ? m['note.percentNotReported'] : m['note.noMeasurementYet'])
  else put('context', isNum(ctx.percent) && ctx.percent >= 0 ? 'OBSERVED' : 'DERIVED', { at: ctx.at, ...(ctxFresh ? { freshness: ctxFresh } : {}), ...(isNum(ctx.percent) && ctx.percent >= 0 ? {} : { note: m['note.fromTokens'] }) })
  if (ctx && isNum(ctx.window)) put('window', 'OBSERVED', { at: ctx.at, ...(ctxFresh ? { freshness: ctxFresh } : {}) })
  else missing('window', m['note.notReportedYet'])
  if (i.series.some(isNum)) put('trend', 'DERIVED', { note: m['note.measurements'](i.series.filter(isNum).length) })
  else missing('trend', m['note.noMeasurements'])

  // auto-compaction: the threshold is configuration Claude Code reports; the distance is approximate by nature.
  const otherWindow = !!(ac && isNum(ac.forWindow) && ctx && isNum(ctx.window) && ac.forWindow !== ctx.window)
  if (!ac) missing('acThreshold', m['note.acNotRead'])
  else if (ac.state === 'unavailable') missing('acThreshold', reasonText(ac.reason, m))
  else put('acThreshold', 'OBSERVED', {
    ...(ac.state === 'off' ? { note: m['note.acOff'] } : {}),
    ...(otherWindow ? { freshness: 'other-window' as const } : ac.state === 'on' && ac.stale ? { freshness: 'stale' as const } : {}),
  })
  const prox = compactProximity(ctx, ac)
  if (prox !== undefined) put('acDistance', 'ESTIMATED', { ...(ctx ? { at: ctx.at } : {}), ...(ctxFresh ? { freshness: ctxFresh } : {}) })
  else missing('acDistance', ac?.state === 'off' ? m['note.acOff'] : otherWindow ? m['note.otherWindowThreshold'] : m['note.needsTokensAndThreshold'])

  // the latest turn
  if (!last) { for (const id of ['turnTokens', 'turnInput', 'cacheHit', 'turnTime'] as const) missing(id, m['note.noTurn']) }
  else {
    const t = m['note.turn'](last.n)
    const u = last.usage
    const noCache = u ? [u.cacheRead === undefined ? m['note.cacheRead'] : '', u.cacheWrite === undefined ? m['note.cacheWrite'] : ''].filter(Boolean) : []
    if (u) {
      put('turnTokens', 'OBSERVED', { at: last.at, note: noCache.length ? m['note.notReportedParts'](t, noCache.join(m['note.and'])) : t })
      put('turnInput', 'DERIVED', { at: last.at, note: noCache.length ? m['note.countsReported'](t, noCache.join(m['note.and'])) : t })
    } else {
      missing('turnTokens', m['note.noUsage'](t, last.aborted))
      missing('turnInput', m['note.noUsage'](t, false))
    }
    if (cacheHitPercent(last.usage) !== undefined) put('cacheHit', 'DERIVED', { at: last.at, note: t })
    else missing('cacheHit', last.usage ? m['note.noCacheFigures'](t) : m['note.noUsage'](t, false))
    if (isNum(last.durationMs)) put('turnTime', 'OBSERVED', { at: last.at, note: t })
    else missing('turnTime', m['note.noDuration'](t))
  }
  if (turns.length) put('keptTotals', 'DERIVED', { note: m['note.kept'](turns.length, turns.some((x) => !x.usage)) })
  else missing('keptTotals', m['note.noTurn'])
  const bd = i.budget ?? null
  if (bd && bd.turns > 0) {
    // Turns without usage add nothing (the sum can only be low); turns without an id cannot be de-duplicated (a repeat would count twice).
    const notes = [bd.missing > 0 ? m['note.freshMissing'](bd.missing) : '', bd.noId > 0 ? m['note.freshNoId'](bd.noId) : ''].filter(Boolean)
    put('freshTokens', 'DERIVED', { note: notes.length ? `${notes.join(m['note.sep'])}${m['note.sep']}${bd.noId > 0 ? m['note.freshNoBound'] : m['note.freshLower']}` : m['note.freshOver'](bd.turns) })
  } else missing('freshTokens', m['note.noTurnObserved'])

  // session-level figures without a timestamp of their own
  if (isNum(i.cost)) put('cost', 'ESTIMATED', { note: m['note.costEstimate'] })
  else missing('cost', m['note.notReported'])
  if (i.limits.length) put('rateLimits', 'OBSERVED', { note: m['note.windows'](i.limits.length) })
  else missing('rateLimits', m['note.limitsNotReported'])

  // compactions: zero is an observation, not a gap
  const lc = i.compactions[i.compactions.length - 1]
  put('compactions', 'OBSERVED', lc ? { at: lc.at, note: m['note.compactionsKept'](i.compactions.length) } : { note: m['note.noCompactions'] })
  const bc = bd?.compactions
  put('compactionCount', 'DERIVED', { note: bc && bc.total > 0 ? m['note.countSince'](bc.total) : m['note.countNone'] })

  // composition: an estimate for one window, read with the threshold and by /guardian
  const comp = i.composition
  if (!comp) missing('composition', ac?.state === 'unavailable' ? m['note.compUnavailable'](reasonText(ac.reason, m)) : m['note.notReadYet'])
  else if (isNum(comp.forWindow) && ctx && isNum(ctx.window) && comp.forWindow !== ctx.window) put('composition', 'UNAVAILABLE', { at: comp.at, freshness: 'other-window', note: m['note.compOtherWindow'] })
  else put('composition', 'ESTIMATED', { at: comp.at, freshness: freshnessOf(comp.at, turns, i.compactions) })

  // Phase 5: the timer and the history
  const el = bd ? elapsedOf(bd.since, i.now, bd) : undefined
  if (el && 'ms' in el) put('elapsed', 'DERIVED', { note: m['note.timeSince'] })
  else missing('elapsed', el?.unavailable === 'clock-back' ? m['note.clockBack'] : m['note.noTurnObserved'])
  if (bd && bd.turns > 0) put('active', 'DERIVED', { note: [m['note.activeOver'](bd.turns), (bd.untimed ?? 0) > 0 ? m['note.activeUntimed'](bd.untimed ?? 0) : ''].filter(Boolean).join(m['note.sep']) })
  else missing('active', m['note.noTurnObserved'])
  const h = i.history
  if (!h || h.status === 'off') missing('history', m['note.historyOff'])
  else if (h.status === 'unreadable') missing('history', m['note.historyUnreadable'])
  else if (h.status === 'newer') missing('history', m['note.historyNewer'])
  else if (h.summary) put('history', 'DERIVED', { note: m['note.historyCount'](h.summary.count) })
  else missing('history', m['hist.notRead'])
  return out
}

const FRESHNESS: readonly Freshness[] = ['current', 'behind', 'unknown', 'pre-compaction', 'stale', 'other-window']
/** English freshness words (kept for existing callers); statusLine takes them from the messages. */
export const FRESHNESS_TEXT: Readonly<Record<Freshness, string>> = Object.fromEntries(FRESHNESS.map((f) => [f, EN[`fresh.${f}`]])) as Record<Freshness, string>

/** "14:02:11 UTC" for an engine timestamp; undefined for anything that is not a plausible epoch time (a test clock, for one). */
export function clockTime(at: number | undefined): string | undefined {
  if (!isNum(at) || at < 946_684_800_000) return undefined          // before 2000: not a wall-clock reading
  return `${new Date(at).toISOString().slice(11, 19)} UTC`
}

/** One line per metric for the Help view: "Context % · OBSERVED · session.measure or the start-up usage read (last API response) · current · 14:02:11 UTC". */
export function statusLine(s: MetricStatus, plain = false, m: Messages = EN): string {
  const sep = plain ? ' | ' : ' · '
  const when = clockTime(s.at)
  return [s.label, m[`prov.${s.provenance}`], s.source, s.freshness ? m[`fresh.${s.freshness}`] : undefined, s.note, when].filter((x): x is string => !!x).join(sep)
}

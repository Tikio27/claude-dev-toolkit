// Automated diagnostics (vNext Phase 3). Pure: no engine calls, no I/O.
//
// From the state Context Guardian already holds, say what is missing, out of date or misconfigured, and what to do about it.
// Nothing here changes a figure, a threshold or an alert; it only explains. `warn` is something the person may want to act on;
// `info` explains a state that is expected (for example right after a compaction) and resolves by itself.
import type { GuardianConfig, GuardianContext, GuardianTurn, GuardianAutoCompact, GuardianComposition, GuardianCompaction, GuardianBudget, GuardianHistory } from '../types/index.d.ts'
import { activeOf, elapsedOf, CLOCK_SLACK_MS } from './timer.ts'
import { percentOf, sourceLabel } from './core.ts'
import { compositionTotals } from './composition.ts'
import { freshnessOf } from './provenance.ts'
import { EN } from './messages-en.ts'
import type { Messages } from './messages-en.ts'
import { localizeWarning, reasonText } from './i18n.ts'

export type DiagnosticLevel = 'warn' | 'info'
export type Diagnostic = { id: string; level: DiagnosticLevel; text: string; fix: string }

export type DiagnosticsInput = {
  ctx: GuardianContext | null; turns: readonly GuardianTurn[]; ac: GuardianAutoCompact | null; composition: GuardianComposition | null
  compactions: readonly GuardianCompaction[]; budget?: GuardianBudget | null; cfg: GuardianConfig; hidden: boolean
  /** Option warnings normalizeConfig/normalizeBudget raised at load (the start-up notice). Options with a fixed list of values never get here
   *  invalid: Claude Code replaces them with the default and reports it itself (observed on 2.1.317/2.1.318 in the plugin test host). */
  configWarnings?: readonly string[]
  /** Phase 5: the engine time of this draw (the timer checks are skipped without it) and what is known about the saved history. */
  now?: number
  history?: GuardianHistory | null
}

/** The share by which the Composition estimate may differ from the measured context before it is called out (the pane uses the same 15%). */
export const ESTIMATE_GAP = 0.15

export function diagnose(i: DiagnosticsInput, m: Messages = EN): Diagnostic[] {
  const d: Diagnostic[] = []
  const { ctx, turns, ac, cfg } = i
  const last = turns[turns.length - 1]
  const lastCompact = i.compactions[i.compactions.length - 1]
  const add = (id: string, level: DiagnosticLevel, text: string, fix: string) => d.push({ id, level, text, fix })

  const cw = (i.configWarnings ?? []).map((w) => localizeWarning(w, m))
  if (cw.length) add('config', 'warn', m['diag.config'](cw.length, cw.join('; ')), m['diag.config.fix'])

  // context figures
  if (percentOf(ctx) === undefined) {
    if (turns.some((t) => t.usage)) add('no-context', 'warn', m['diag.noContext'](turns.length), m['diag.noContext.fix'])
  } else if (ctx) {
    const f = freshnessOf(ctx.at, turns, i.compactions)
    if (f === 'unknown') add('context-freshness-unknown', 'info', m['diag.unknown'], m['diag.unknown.fix'])
    else if (f === 'pre-compaction') add('context-pre-compaction', 'info', m['diag.preCompaction'], m['diag.preCompaction.fix'])
    else if (f === 'behind') add('context-behind', 'info', m['diag.behind'](String(last?.n ?? '?'), !!last && !last.usage), m['diag.behind.fix'])
  }

  // auto-compaction threshold
  if (ac?.state === 'unavailable') {
    const reason = reasonText(ac.reason, m)
    if (cfg.alertBasis === 'auto-compact') add('ac-unavailable', 'warn', m['diag.acUnavailableWarn'](reason), m['diag.acUnavailableWarn.fix'])
    else add('ac-unavailable', 'info', m['diag.acUnavailableInfo'](reason), m['diag.acUnavailableInfo.fix'])
  } else if (ac?.state === 'off') {
    add('ac-off', 'info', m['diag.acOff'](sourceLabel(ac.source, m)), m['diag.acOff.fix'])
  } else if (ac?.state === 'on' && ac.stale) {
    add('ac-stale', 'info', m['diag.acStale'], m['diag.acStale.fix'])
  }
  if (ac && ac.state !== 'unavailable' && ac.forWindow !== undefined && ctx?.window !== undefined && ac.forWindow !== ctx.window) {
    add('ac-other-window', 'info', m['diag.acOtherWindow'], m['diag.acOtherWindow.fix'])
  }

  // turn usage
  const bd = i.budget ?? null
  if (bd && bd.missing > 0) add('usage-missing', 'info', m['diag.usageMissing'](bd.missing, bd.noId === 0), m['diag.usageMissing.fix'])
  if (bd && bd.noId > 0) add('turn-no-id', 'info', m['diag.noId'](bd.noId), m['diag.noId.fix'])

  // the composition estimate
  const comp = i.composition
  if (comp && comp.forWindow !== undefined && ctx?.window !== undefined && comp.forWindow !== ctx.window) {
    add('composition-other-window', 'info', m['diag.compOtherWindow'], m['diag.compOtherWindow.fix'])
  } else if (comp && ctx && typeof ctx.tokens === 'number' && ctx.tokens > 0) {
    const used = compositionTotals(comp).used
    const gap = Math.abs(used - ctx.tokens) / ctx.tokens
    if (gap > ESTIMATE_GAP) add('estimate-gap', 'info', m['diag.estimateGap'](Math.round(gap * 100)), m['diag.estimateGap.fix'])
  }
  if (comp && lastCompact !== undefined && comp.at <= lastCompact.at) add('composition-pre-compaction', 'info', m['diag.compPreCompaction'], m['diag.compPreCompaction.fix'])

  // Phase 5: the timer (only when this draw read the time) and the saved history
  if (bd && i.now !== undefined) {
    const el = elapsedOf(bd.since, i.now, bd)
    if ('unavailable' in el && el.unavailable === 'clock-back') add('clock-back', 'warn', m['diag.clockBack'], m['diag.clockBack.fix'])
    else if ('ms' in el && activeOf(bd) > el.ms + CLOCK_SLACK_MS) add('active-exceeds', 'info', m['diag.activeExceeds'], m['diag.activeExceeds.fix'])
  }
  const h = i.history
  if (h?.status === 'unreadable') add('history-unreadable', 'warn', m['diag.historyUnreadable'], m['diag.historyUnreadable.fix'])
  else if (h?.status === 'newer') add('history-newer', 'info', m['diag.historyNewer'], m['diag.historyNewer.fix'])
  else if (h?.status === 'malformed') add('history-malformed', 'info', h.replaced ? m['diag.historyMalformed'] : m['diag.historyMalformedPending'], m['diag.historyMalformed.fix'])
  else if (h?.status === 'repaired' && (h.dropped ?? 0) > 0) add('history-repaired', 'info', m['diag.historyRepaired'](h.dropped ?? 0), m['diag.historyRepaired.fix'])

  // controls
  if (i.hidden && cfg.showBand) add('band-hidden', 'info', m['diag.bandHidden'], m['diag.bandHidden.fix'])
  if (cfg.handoffCommand === '') add('handoff-off', 'info', m['diag.handoffOff'], m['diag.handoffOff.fix'])
  return d
}

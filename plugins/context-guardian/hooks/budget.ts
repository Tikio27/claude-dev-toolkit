// Absolute-token and compaction-count alerts (M5). Pure: no engine calls, no timers, no files, no network.
//
// Everything counted here is OBSERVED: what Context Guardian saw in this process since it started, or since the last reset
// (/clear, resume). It is not a complete history of the conversation, and a resumed conversation starts again at zero.
// Nothing is inferred: no count comes from context drops, before/after sizes or a usage read.
//
// Independent of the percent WARN/CRIT alerts (core.ts evaluateAlert), which this file neither imports nor changes.
//  - Context tokens: the last MEASURED context size (ctx.tokens). Re-arms below RE_ARM of its threshold.
//  - Session tokens: observed fresh tokens = input + cache write + output, as reported per turn (a calculated sum, not a
//    billing figure and not unique tokens: a cache write that expired and was rewritten counts again). Cache reads are kept
//    apart and never counted.
//  - Compactions: observed compactions. Cumulative alerts fire once; /clear and resume reset them.
import type { GuardianBudget, GuardianBudgetAlerts, GuardianBudgetConfig, GuardianUsage } from '../types/index.d.ts'
import { formatTokens } from './core.ts'
import { usableDuration } from './timer.ts'
import { EN } from './messages-en.ts'
import type { Messages } from './messages-en.ts'

export const BUDGET_DEFAULTS: GuardianBudgetConfig = { contextTokens: 0, sessionTokens: 0, compactions: 3 }
export const NO_BUDGET_ALERTS: GuardianBudgetAlerts = { context: false, session: false, compactions: false }
export const MIN_TOKEN_ALERT = 1_000
export const MAX_TOKEN_ALERT = 1_000_000_000
export const MAX_COMPACTION_ALERT = 99
/** The context alert re-arms once the context falls below this share of its threshold (e.g. after /compact). */
export const RE_ARM = 0.9
/** Recent turn ids kept for de-duplication. An id evicted from this window and seen again would be counted again. */
export const ID_WINDOW = 200
/** Turns heard starting and not yet completed. */
export const STARTED_WINDOW = 50
/**
 * Two events with the same trigger and the same numeric before/after, closer together than this, are one compaction.
 * A heuristic: the API gives compactions no id. Two genuine compactions with identical figures within 2 s would be
 * undercounted (a compaction takes far longer); a duplicate arriving later, or one without both figures, is counted.
 */
export const COMPACTION_DEDUPE_MS = 2000

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const SAFE = Number.MAX_SAFE_INTEGER
const add = (a: number, b: number): number => Math.min(SAFE, a + b)

/** 0 = off. Whole numbers only; anything else falls back to the default with a warning. */
export function normalizeBudget(raw: Record<string, unknown> | undefined | null): { config: GuardianBudgetConfig; warnings: string[] } {
  const o = raw ?? {}
  const warnings: string[] = []
  const pick = (key: string, d: number, name: string, min: number, max: number): number => {
    const v = o[key]
    if (v === undefined || v === null || v === '') return d
    const n = typeof v === 'string' ? Number(v) : v
    if (isNum(n) && Number.isInteger(n) && (n === 0 || (n >= min && n <= max))) return n
    warnings.push(`${name} must be 0 (off) or a whole number from ${min} to ${max}; using ${d}`)
    return d
  }
  return {
    config: {
      contextTokens: pick('alert_context_tokens', BUDGET_DEFAULTS.contextTokens, 'alert_context_tokens', MIN_TOKEN_ALERT, MAX_TOKEN_ALERT),
      sessionTokens: pick('alert_session_tokens', BUDGET_DEFAULTS.sessionTokens, 'alert_session_tokens', MIN_TOKEN_ALERT, MAX_TOKEN_ALERT),
      compactions: pick('alert_compactions', BUDGET_DEFAULTS.compactions, 'alert_compactions', 1, MAX_COMPACTION_ALERT),
    },
    warnings,
  }
}

export function emptyBudget(since: number, keepIds: readonly string[] = []): GuardianBudget {
  return { since, turns: 0, missing: 0, noId: 0, input: 0, cacheWrite: 0, output: 0, cacheRead: 0, ids: keepIds.slice(-ID_WINDOW), started: [], compactions: { total: 0, manual: 0, auto: 0, other: 0 } }
}

/** Fresh tokens observed: input + cache write + output. Cache reads are never part of it. */
export function freshTokens(b: GuardianBudget): number {
  return add(add(b.input, b.cacheWrite), b.output)
}

/**
 * Start over (/clear, resume, session start). Totals, compaction counts and `since` restart; the turn ids are kept
 * (ids are unique, so a repeat can only be a duplicate or a stale event) together with the turns that had started
 * but not finished, so a turn of the ending conversation that completes later is not counted in the new one.
 * A stale turn this module never heard start cannot be identified and would be counted.
 */
export function resetBudget(b: GuardianBudget | null, since: number): GuardianBudget {
  return emptyBudget(since, b ? [...b.ids, ...b.started] : [])
}

const validId = (id: unknown): id is string => typeof id === 'string' && id !== ''

/** A main-thread turn started: remembered until it completes (bounded). */
export function noteTurnStart(b: GuardianBudget, turnId: unknown): GuardianBudget {
  if (!validId(turnId) || b.started.includes(turnId) || b.ids.includes(turnId)) return b
  return { ...b, started: [...b.started, turnId].slice(-STARTED_WINDOW) }
}

/**
 * Count one main-thread turn once. A repeated turn id is ignored; a missing id is counted and flagged (`noId`).
 * Phase 5B: its reported wall-clock length (`durationMs`) is added to Active (turns) in the same step, so it is de-duplicated with the
 * turn; a missing or implausible length (see usableDuration) adds nothing and is counted in `untimed`. Without `timing` (callers and
 * tests from before Phase 5) nothing about time changes.
 */
export function addTurn(b: GuardianBudget, turnId: unknown, usage: GuardianUsage | undefined, timing?: { durationMs: unknown }): { budget: GuardianBudget; counted: boolean } {
  const known = validId(turnId) && b.ids.includes(turnId)
  if (known) return { budget: b.started.includes(turnId as string) ? { ...b, started: b.started.filter((s) => s !== turnId) } : b, counted: false }
  const next: GuardianBudget = { ...b, turns: add(b.turns, 1) }
  if (timing) {
    const d = usableDuration(timing.durationMs)
    if (d === undefined) next.untimed = add(b.untimed ?? 0, 1)
    else next.activeMs = add(b.activeMs ?? 0, d)
  }
  if (validId(turnId)) { next.ids = [...b.ids, turnId].slice(-ID_WINDOW); next.started = b.started.filter((s) => s !== turnId) } else next.noId = add(b.noId, 1)
  const ok = (n: number | undefined) => n === undefined || (isNum(n) && n >= 0)
  if (!usage || !isNum(usage.input) || !isNum(usage.output) || usage.input < 0 || usage.output < 0 || !ok(usage.cacheRead) || !ok(usage.cacheWrite)) {
    next.missing = add(b.missing, 1)
    return { budget: next, counted: true }
  }
  next.input = add(b.input, usage.input); next.output = add(b.output, usage.output)
  next.cacheWrite = add(b.cacheWrite, usage.cacheWrite ?? 0); next.cacheRead = add(b.cacheRead, usage.cacheRead ?? 0)
  return { budget: next, counted: true }
}

export type CompactionEvent = { at: number; trigger: string; before?: number; after?: number }

/** Count one compaction the existing handler accepted, unless it repeats the previous one (see COMPACTION_DEDUPE_MS). */
export function addCompaction(b: GuardianBudget, c: CompactionEvent): { budget: GuardianBudget; counted: boolean } {
  const l = b.lastCompaction
  if (l && l.trigger === c.trigger && isNum(l.before) && isNum(l.after) && l.before === c.before && l.after === c.after && c.at - l.at >= 0 && c.at - l.at < COMPACTION_DEDUPE_MS) return { budget: b, counted: false }
  const t = { ...b.compactions, total: add(b.compactions.total, 1) }
  if (c.trigger === 'manual') t.manual = add(t.manual, 1)
  else if (c.trigger === 'auto') t.auto = add(t.auto, 1)
  else t.other = add(t.other, 1)
  return { budget: { ...b, compactions: t, lastCompaction: { at: c.at, trigger: c.trigger, ...(isNum(c.before) ? { before: c.before } : {}), ...(isNum(c.after) ? { after: c.after } : {}) } }, counted: true }
}

export type BudgetKind = 'context' | 'session' | 'compactions'

/**
 * One evaluation. Unknown data leaves a flag unchanged. The context alert re-arms below RE_ARM of its threshold;
 * the cumulative ones never re-arm (a reset starts them again). A mechanism set to 0 never fires.
 */
export function evaluateBudget(cfg: GuardianBudgetConfig, flags: GuardianBudgetAlerts, b: GuardianBudget | null, contextTokens: number | undefined): { flags: GuardianBudgetAlerts; fired: BudgetKind[] } {
  const next = { ...flags }
  const fired: BudgetKind[] = []
  if (cfg.contextTokens > 0 && isNum(contextTokens)) {
    if (next.context && contextTokens < cfg.contextTokens * RE_ARM) next.context = false
    if (!next.context && contextTokens >= cfg.contextTokens) { next.context = true; fired.push('context') }
  }
  if (cfg.sessionTokens > 0 && b && !next.session && freshTokens(b) >= cfg.sessionTokens) { next.session = true; fired.push('session') }
  if (cfg.compactions > 0 && b && !next.compactions && b.compactions.total >= cfg.compactions) { next.compactions = true; fired.push('compactions') }
  return { flags: next, fired }
}

/**
 * Whether `evaluateBudget` could change a flag or fire for this configuration and budget, whatever the flags hold. When it cannot, the
 * flags need not be read (M7 optimization): the context mechanism is always evaluated when armed (it also re-arms); the cumulative ones
 * can only fire once their counter has reached the threshold, and a flag is never cleared by them.
 */
export function budgetMayChange(cfg: GuardianBudgetConfig, b: GuardianBudget | null): boolean {
  if (cfg.contextTokens > 0) return true
  if (cfg.sessionTokens > 0 && b && freshTokens(b) >= cfg.sessionTokens) return true
  if (cfg.compactions > 0 && b && b.compactions.total >= cfg.compactions) return true
  return false
}

/** One toast for everything that fired in this evaluation. Neutral wording: observed, never billing. */
export function budgetToastText(fired: readonly BudgetKind[], cfg: GuardianBudgetConfig, b: GuardianBudget | null, contextTokens: number | undefined, handoffCommand: string, m: Messages = EN): string {
  const parts: string[] = []
  if (fired.includes('context')) parts.push(m['budget.context'](formatTokens(contextTokens), formatTokens(cfg.contextTokens)))
  if (fired.includes('session')) parts.push(m['budget.session'](b ? formatTokens(freshTokens(b)) : '—', formatTokens(cfg.sessionTokens)))
  if (fired.includes('compactions')) parts.push(m['budget.compactions'](b?.compactions.total ?? 0, cfg.compactions))
  const hint = fired.includes('context') || fired.includes('compactions') ? m['budget.hint'](handoffCommand) : ''
  return m['budget.toast'](parts.join('; '), hint)
}

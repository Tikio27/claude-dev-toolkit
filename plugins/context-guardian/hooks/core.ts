// Pure logic for Context Guardian: no engine calls, no I/O. Everything here is
// a function of the figures Claude Code reports, so it is unit-tested with
// node:test and reused unchanged by the hooks module.
import type { GuardianConfig, GuardianContext, GuardianTurn, GuardianAlert, GuardianUsage, GuardianAutoCompact } from '../types/index.d.ts'
import { EN } from './messages-en.ts'
import type { Messages } from './messages-en.ts'
// Text functions take the messages last (English by default), so every existing caller and the golden fixtures see the same output.
const reasonOf = (reason: string, m: Messages): string => { const v = (m as Record<string, unknown>)[`reason.${reason}`]; return typeof v === 'string' ? v : reason }

export type Level = 'unknown' | 'ok' | 'warn' | 'critical'

export const DEFAULTS: GuardianConfig = {
  warnPercent: 60,
  criticalPercent: 80,
  showBand: true,
  historyTurns: 50,
  handoffCommand: '/session-handoff:handoff',
  alertBasis: 'auto-compact',
}

// Re-arm an alert only after the fill drops this many points below its
// threshold (e.g. after /compact), so it never flaps around the line.
export const HYSTERESIS = 5

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

// userConfig values arrive already validated by type; this guards ranges and
// the warn < critical relation, falling back to defaults with a warning.
export function normalizeConfig(raw: Record<string, unknown> | undefined | null): { config: GuardianConfig; warnings: string[] } {
  const o = raw ?? {}
  const warnings: string[] = []
  const pct = (v: unknown, d: number, name: string): number => {
    if (v === undefined || v === null || v === '') return d
    const n = typeof v === 'string' ? Number(v) : v
    if (isNum(n) && n >= 1 && n <= 99) return n
    warnings.push(`${name} must be between 1 and 99; using ${d}`)
    return d
  }
  let warnPercent = pct(o.warn_percent, DEFAULTS.warnPercent, 'warn_percent')
  let criticalPercent = pct(o.critical_percent, DEFAULTS.criticalPercent, 'critical_percent')
  if (warnPercent >= criticalPercent) {
    warnings.push(`warn_percent (${warnPercent}) must be below critical_percent (${criticalPercent}); using ${DEFAULTS.warnPercent}/${DEFAULTS.criticalPercent}`)
    warnPercent = DEFAULTS.warnPercent
    criticalPercent = DEFAULTS.criticalPercent
  }
  const showBand = typeof o.show_band === 'boolean' ? o.show_band : DEFAULTS.showBand
  let historyTurns = DEFAULTS.historyTurns
  if (o.history_turns !== undefined) {
    const n = Number(o.history_turns)
    if (Number.isInteger(n) && n >= 1 && n <= 500) historyTurns = n
    else warnings.push(`history_turns must be an integer from 1 to 500; using ${DEFAULTS.historyTurns}`)
  }
  let handoffCommand = DEFAULTS.handoffCommand
  if (typeof o.handoff_command === 'string') {
    const c = o.handoff_command.trim()
    if (c === '') handoffCommand = ''
    else if (/^\/[^\s]+( [^\n\r]*)?$/.test(c) && c.length <= 200) handoffCommand = c
    else { warnings.push('handoff_command must be a single-line slash command; handoff button disabled'); handoffCommand = '' }
  }
  let alertBasis = DEFAULTS.alertBasis
  if (o.alert_basis !== undefined) {
    if (o.alert_basis === 'auto-compact' || o.alert_basis === 'window') alertBasis = o.alert_basis
    else warnings.push(`alert_basis must be "auto-compact" or "window"; using ${DEFAULTS.alertBasis}`)
  }
  return { config: { warnPercent, criticalPercent, showBand, historyTurns, handoffCommand, alertBasis }, warnings }
}

// The fill as Claude Code reports it. `percent` is the engine's own figure;
// tokens/window is used only when the engine gave both but no percent.
export function percentOf(ctx: GuardianContext | null | undefined): number | undefined {
  if (!ctx) return undefined
  if (isNum(ctx.percent) && ctx.percent >= 0) return ctx.percent
  if (isNum(ctx.tokens) && isNum(ctx.window) && ctx.window > 0 && ctx.tokens >= 0) return Math.round((ctx.tokens / ctx.window) * 100)
  return undefined
}

export function levelFor(pct: number | undefined, cfg: GuardianConfig): Level {
  if (pct === undefined) return 'unknown'
  if (pct >= cfg.criticalPercent) return 'critical'
  if (pct >= cfg.warnPercent) return 'warn'
  return 'ok'
}

export const NO_ALERTS: GuardianAlert = { warned: false, critical: false }

// Alerts: one per upward crossing. A fired alert remembers WHICH measure fired
// it (`key`: the window, or one threshold reading for one window) and re-arms
// only when that same measure drops HYSTERESIS points below the threshold.
// Switching between measures never re-arms. A different model window is a new
// scale and starts fresh. If the firing measure can no longer be observed, the
// alert stays quiet (until /clear, a window change or the measure returns):
// a missed re-arm is preferred over a duplicate alert.
export type AlertMeasures = { all: Record<string, number>; current?: string }

const windowOfKey = (key: string): string => key.slice(key.indexOf('@') + 1).split(':')[0] ?? ''

export function evaluateAlert(memo: GuardianAlert, m: AlertMeasures, cfg: GuardianConfig): { memo: GuardianAlert; alert?: 'warn' | 'critical' } {
  const pct = m.current !== undefined ? m.all[m.current] : undefined
  if (m.current === undefined || pct === undefined) return { memo }
  let { warned, critical } = memo
  let key = memo.key
  if (key !== undefined && windowOfKey(key) !== windowOfKey(m.current)) { warned = false; critical = false; key = undefined }
  const armed = key !== undefined ? m.all[key] : undefined
  if (armed !== undefined) {
    if (critical && armed < cfg.criticalPercent - HYSTERESIS) critical = false
    if (warned && armed < cfg.warnPercent - HYSTERESIS) warned = false
  }
  if (pct >= cfg.criticalPercent && !critical) return { memo: { warned: true, critical: true, key: m.current }, alert: 'critical' }
  if (pct >= cfg.warnPercent && !warned) return { memo: { warned: true, critical, key: m.current }, alert: 'warn' }
  return { memo: warned || critical ? { warned, critical, ...(key !== undefined ? { key } : {}) } : { warned: false, critical: false } }
}

// The four counts are taken only when the API reported them as numbers.
export function toUsage(u: Record<string, unknown> | null | undefined): GuardianUsage | undefined {
  if (!u) return undefined
  const input = u.input_tokens, output = u.output_tokens
  if (!isNum(input) || !isNum(output)) return undefined
  const usage: GuardianUsage = { input, output }
  if (isNum(u.cache_read_input_tokens)) usage.cacheRead = u.cache_read_input_tokens
  if (isNum(u.cache_creation_input_tokens)) usage.cacheWrite = u.cache_creation_input_tokens
  if (typeof u.model === 'string' && u.model) usage.model = u.model
  return usage
}

// All input the turn's requests were answered over: uncached + cache-written + cache-read.
export function totalInput(u: GuardianUsage): number {
  return u.input + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0)
}

// Share of input served from the prompt cache; undefined when cache figures are absent.
export function cacheHitPercent(u: GuardianUsage | undefined): number | undefined {
  if (!u || u.cacheRead === undefined || u.cacheWrite === undefined) return undefined
  const total = totalInput(u)
  return total > 0 ? Math.round((u.cacheRead / total) * 100) : undefined
}

export function formatTokens(n: number | undefined): string {
  if (!isNum(n)) return '—'
  if (n < 1000) return String(Math.round(n))
  if (n < 10_000) return `${(n / 1000).toFixed(1)}k`
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`
}

const BARS = '▁▂▃▄▅▆▇█'
export function sparkline(values: ReadonlyArray<number | null | undefined>): string {
  return values.map((v) => {
    if (!isNum(v)) return '·'
    const i = Math.min(BARS.length - 1, Math.max(0, Math.floor((v / 100) * BARS.length)))
    return BARS[i]
  }).join('')
}

// "2026-10-22T02:20:00.000Z" -> "2026-10-22 02:20 UTC"; anything unparseable is shown as given.
export function formatReset(iso: string | undefined): string | undefined {
  if (!iso) return undefined
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export function limitLabel(kind: string, m: Messages = EN): string {
  const v = (m as Record<string, unknown>)[`limit.${kind}`]
  return typeof v === 'string' ? v : kind.replace(/_/g, ' ')
}

/** The number of the next turn row: one more than the newest row's, 1 for an empty history. The history keeps at least one row (history_turns >= 1), so this equals a separate counter that is reset together with it. */
export function nextTurnNumber(list: ReadonlyArray<{ n: number }>): number {
  const last = list.length ? list[list.length - 1]!.n : 0
  return (typeof last === 'number' && Number.isFinite(last) && last >= 0 ? last : 0) + 1
}

export function appendCapped<T>(list: readonly T[], item: T, cap: number): T[] {
  const next = [...list, item]
  return next.length > cap ? next.slice(next.length - cap) : next
}

// ---- Auto-compaction threshold -------------------------------------------
// Read from Claude Code's local /context breakdown (`breakdown: 'summary'`,
// which sends no request). The threshold is the engine's configured trigger;
// how close the session is to it is an approximation, because the engine
// decides compaction on its own count. Anything implausible is rejected.
export function parseAutoCompact(b: unknown, forWindow?: number): GuardianAutoCompact {
  const at = isNum(forWindow) ? { forWindow } : {}
  if (!b || typeof b !== 'object') return { state: 'unavailable', reason: 'no breakdown reported', ...at }
  const r = b as Record<string, unknown>
  const source = typeof r.autocompactSource === 'string' && r.autocompactSource ? { source: r.autocompactSource } : {}
  if (r.isAutoCompactEnabled === false) return { state: 'off', ...source, ...at }
  if (r.isAutoCompactEnabled !== true) return { state: 'unavailable', reason: 'auto-compaction status not reported', ...at }
  const t = r.autoCompactThreshold, raw = r.rawMaxTokens
  if (!isNum(t) || t <= 0) return { state: 'unavailable', reason: 'no threshold reported', ...at }
  if (isNum(raw) && raw > 0 && t > raw) return { state: 'unavailable', reason: 'threshold above its compaction window', ...at }
  if (isNum(forWindow) && forWindow > 0 && t > forWindow) return { state: 'unavailable', reason: 'threshold above the model window', ...at }
  return { state: 'on', threshold: t, ...(isNum(raw) && raw > 0 ? { compactWindow: raw } : {}), ...source, ...at }
}

// Real context tokens over the configured threshold, as a whole percentage.
export function compactProximity(ctx: GuardianContext | null | undefined, ac: GuardianAutoCompact | null | undefined): number | undefined {
  if (!ctx || !ac || ac.state !== 'on' || !isNum(ctx.tokens) || ctx.tokens < 0) return undefined
  // A threshold read for another window (e.g. before a model switch) never applies.
  if (isNum(ac.forWindow) && isNum(ctx.window) && ac.forWindow !== ctx.window) return undefined
  return Math.round((ctx.tokens / ac.threshold) * 100)
}

const SOURCES: ReadonlySet<string> = new Set(['env', 'settings', 'clientdata', 'experiment', 'model-default', 'unknown-model', 'auto'])
export function sourceLabel(src: string | undefined, m: Messages = EN): string {
  if (!src) return m['source.none']
  return SOURCES.has(src) ? ((m as Record<string, unknown>)[`source.${src}`] as string) : src
}

export type Basis = 'auto-compact' | 'window'

// The one percentage alerts use, so the two measures never alert twice.
export function effectivePercent(ctx: GuardianContext | null, ac: GuardianAutoCompact | null, cfg: GuardianConfig): { pct: number | undefined; basis: Basis; prox: number | undefined } {
  const prox = compactProximity(ctx, ac)
  if (cfg.alertBasis === 'auto-compact' && prox !== undefined) return { pct: prox, basis: 'auto-compact', prox }
  return { pct: percentOf(ctx), basis: 'window', prox }
}

// Every measure observable now, keyed by identity, and the one alerts use.
export function alertMeasures(ctx: GuardianContext | null, ac: GuardianAutoCompact | null, cfg: GuardianConfig): AlertMeasures {
  const all: Record<string, number> = {}
  const w = ctx && isNum(ctx.window) ? String(ctx.window) : '?'
  const wp = percentOf(ctx)
  const windowKey = `window@${w}`
  if (wp !== undefined) all[windowKey] = wp
  const eff = effectivePercent(ctx, ac, cfg)
  let acKey: string | undefined
  if (eff.prox !== undefined && ac?.state === 'on') { acKey = `auto-compact@${w}:${ac.threshold}`; all[acKey] = eff.prox }
  const current = eff.basis === 'auto-compact' ? acKey : wp !== undefined ? windowKey : undefined
  return { all, ...(current !== undefined ? { current } : {}) }
}

export type BandModel = {
  level: Level; ctxLevel: Level; basis: Basis; label: string; detail: string; showHandoff: boolean
  compact?: { text: string; level: Level }
}

// What the one-line band shows. Missing figures are omitted, never guessed.
export function bandModel(ctx: GuardianContext | null, last: GuardianTurn | undefined, cfg: GuardianConfig, ac: GuardianAutoCompact | null = null, m: Messages = EN): BandModel {
  const pct = percentOf(ctx)
  const ctxLevel = levelFor(pct, cfg)
  const eff = effectivePercent(ctx, ac, cfg)
  const level = levelFor(eff.pct, cfg)
  const label = pct === undefined ? m['core.ctxNone'] : m['core.ctxPct'](pct)
  const parts: string[] = []
  if (ctx && isNum(ctx.tokens) && isNum(ctx.window)) parts.push(`${formatTokens(ctx.tokens)}/${formatTokens(ctx.window)}`)
  else if (pct === undefined) parts.push(m['core.waiting'])
  if (last?.usage) {
    parts.push(m['core.lastTurn'](formatTokens(totalInput(last.usage)), formatTokens(last.usage.output)))
    const hit = cacheHitPercent(last.usage)
    if (hit !== undefined) parts.push(m['core.cache'](hit))
  }
  if (level === 'critical') parts.push(m['core.handoffRecommended'])
  let compact: BandModel['compact']
  // Coloured only when it drives the alerts; otherwise shown dim.
  if (eff.prox !== undefined) compact = { text: m['core.acApprox'](eff.prox), level: cfg.alertBasis === 'auto-compact' ? levelFor(eff.prox, cfg) : 'unknown' }
  else if (ac?.state === 'off') compact = { text: m['core.acOff'], level: 'unknown' }
  return { level, ctxLevel, basis: eff.basis, label, detail: parts.join(' · '), showHandoff: cfg.handoffCommand !== '' && (level === 'warn' || level === 'critical'), ...(compact ? { compact } : {}) }
}

export function alertText(kind: 'warn' | 'critical', ctx: GuardianContext | null, cfg: GuardianConfig, ac: GuardianAutoCompact | null = null, m: Messages = EN): string {
  const how = cfg.handoffCommand ? m['core.howWithCmd'](cfg.handoffCommand) : m['core.howNoCmd']
  const eff = effectivePercent(ctx, ac, cfg)
  const tail = kind === 'critical' ? m['core.alertCritTail'](how) : m['core.alertWarnTail'](how)
  if (eff.basis === 'auto-compact' && ac?.state === 'on') { // narrows `ac` for the threshold below
    return `${m['core.alertAcHead'](eff.pct, formatTokens(ctx?.tokens), formatTokens(ac.threshold))}. ${tail}`
  }
  const pct = percentOf(ctx)
  const size = ctx && isNum(ctx.tokens) && isNum(ctx.window) ? m['core.alertSize'](formatTokens(ctx.tokens), formatTokens(ctx.window)) : ''
  return `${m['core.alertCtx'](pct, size)} ${tail}`
}

// The pane's auto-compaction line: exact configuration, approximate distance.
export function autoCompactLine(ctx: GuardianContext | null, ac: GuardianAutoCompact | null, m: Messages = EN): string {
  if (!ac) return m['core.acLineNotRead']
  if (ac.state === 'off') return m['core.acLineOff'](sourceLabel(ac.source, m))
  if (ac.state === 'unavailable') return m['core.acLineUnavailable'](reasonOf(ac.reason, m))
  const prox = compactProximity(ctx, ac)
  // The window is the compaction window Claude Code reports (rawMaxTokens).
  // Claude Code's own "effective window" is smaller (an output reserve is
  // subtracted); the source names where the configuration came from.
  const set = ac.source ? m['core.acLineSet'](sourceLabel(ac.source, m)) : ''
  const win = ac.compactWindow !== undefined ? m['core.acLineWindow'](formatTokens(ac.compactWindow), set) : set
  return m['core.acLine'](formatTokens(ac.threshold), win, prox !== undefined ? m['core.acLineNow'](prox) : '')
}

// Compaction history line. before/after are Claude Code's conversation counts,
// not necessarily the full request context (system prompt, tools and context
// that plugins add again after compaction are not part of them).
export const COMPACTION_NOTE = EN['core.compactionNote']
export function compactionLine(list: ReadonlyArray<{ trigger: string; before?: number; after?: number }>, m: Messages = EN): string | undefined {
  const last = list[list.length - 1]
  if (!last) return undefined
  const counts = last.before !== undefined ? m['core.compactionCounts'](formatTokens(last.before), formatTokens(last.after)) : ''
  return m['core.compactionLine'](list.length, last.trigger, counts)
}

// One row of the pane's per-turn table, in fixed-width columns.
export function tableHeader(m: Messages = EN): string {
  return `${m['table.n'].padStart(3)} ${m['table.in'].padStart(6)} ${m['table.out'].padStart(6)} ${m['table.read'].padStart(7)} ${m['table.write'].padStart(7)} ${m['table.hit'].padStart(4)} ${m['table.time'].padStart(6)}`
}
export const TABLE_HEADER = tableHeader(EN)
export function turnRow(t: GuardianTurn, m: Messages = EN): string {
  const u = t.usage
  const hit = cacheHitPercent(u)
  const secs = isNum(t.durationMs) ? `${(t.durationMs / 1000).toFixed(t.durationMs < 10_000 ? 1 : 0)}s` : '—'
  return `${String(t.n).padStart(3)} ${formatTokens(u ? totalInput(u) : undefined).padStart(6)} ${formatTokens(u?.output).padStart(6)} ${formatTokens(u?.cacheRead).padStart(7)} ${formatTokens(u?.cacheWrite).padStart(7)} ${(hit === undefined ? '—' : `${hit}%`).padStart(4)} ${secs.padStart(6)}${t.aborted ? m['core.interrupted'] : ''}`
}

// View model for the compact band (Phase 1 of Context Guardian v2).
//
// Pure: no engine calls. It decides WHICH items the band shows for a given
// width, accounting for every rendered cell: item text, the gap between items
// and each Button's chrome. Items are added in priority order and dropped
// when they would not fit, so the band stays on one row. Display order is
// fixed (texts first, then buttons) whatever was dropped.
//
// It only reads values core.ts already computes; it changes no threshold,
// alert or compaction logic.
import type { GuardianConfig, GuardianContext, GuardianTurn, GuardianAutoCompact } from '../types/index.d.ts'
import { EN } from './messages-en.ts'
import type { Messages } from './messages-en.ts'
import { percentOf, levelFor, effectivePercent, cacheHitPercent, totalInput, formatTokens } from './core.ts'
import type { Level } from './core.ts'

export type BandLayout = 'auto' | 'compact' | 'minimal'
export const BAND_LAYOUTS: readonly BandLayout[] = ['auto', 'compact', 'minimal']

/** The `band_layout` option; anything else (or unset) is `auto`. */
export function bandLayoutOf(options: Record<string, unknown> | null | undefined): BandLayout {
  const v = options?.band_layout
  return typeof v === 'string' && (BAND_LAYOUTS as readonly string[]).includes(v) ? (v as BandLayout) : 'auto'
}

export type BandTextId = 'ctx' | 'ac' | 'status' | 'info'
export type BandButtonId = 'handoff' | 'details' | 'hide'
export type BandText = { kind: 'text'; id: BandTextId; text: string; level: Level; bold: boolean; dim: boolean }
export type BandButton = { kind: 'button'; id: BandButtonId; label: string; hotkey?: string }
export type BandItem = BandText | BandButton
export type BandView = {
  layout: BandLayout
  /** Cells available (the band's bodyColumns). */
  columns: number
  /** Cells the chosen items occupy, gaps and button chrome included. */
  width: number
  /** True only when even the first item is wider than the band (Text truncates). */
  overflow: boolean
  /** Plain mode: ASCII only, no colour, no bold (band_layout: minimal). */
  plain: boolean
  items: BandItem[]
}

// ---- Width accounting -------------------------------------------------------
/** Cells between two adjacent items (the Box `gap`). */
export const BAND_GAP = 1
/** Cells a Button adds around its label: "[ " + label + " ]". */
export const BUTTON_CHROME = 4
/** Cells a hotkey may add before a Button's label ("h: "): the conservative
 *  allowance for surfaces whose rendering has not been measured. */
export const HOTKEY_PREFIX = 3
/** Measured on the terminal (Claude Code 2.1.308, real render): a non-plain
 *  Button draws "[ label ]" and does not print its hotkey. */
export const TERMINAL_HOTKEY_CELLS = 0
/** Hotkey allowance for a surface: measured for the terminal, conservative elsewhere. */
export function hotkeyCellsFor(surface: string | undefined): number {
  return surface === 'terminal' ? TERMINAL_HOTKEY_CELLS : HOTKEY_PREFIX
}
/** Columns assumed when the surface reports none. */
export const DEFAULT_COLUMNS = 80

// East Asian Wide/Fullwidth blocks and emoji take two cells; combining marks
// and zero-width joiners take none. Everything the band itself draws is one
// cell; this guards text that could come from configuration or the engine.
const WIDE: ReadonlyArray<[number, number]> = [
  [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf],
  [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x3fffd],
]
const ZERO: ReadonlyArray<[number, number]> = [[0x0300, 0x036f], [0x200b, 0x200f], [0xfe00, 0xfe0f]]
const inRanges = (cp: number, ranges: ReadonlyArray<[number, number]>): boolean => ranges.some(([a, b]) => cp >= a && cp <= b)

export function cellWidth(s: string): number {
  let w = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp < 0x20 || inRanges(cp, ZERO)) continue
    w += inRanges(cp, WIDE) ? 2 : 1
  }
  return w
}

export function itemWidth(it: BandItem, hotkeyCells: number = HOTKEY_PREFIX): number {
  if (it.kind === 'text') return cellWidth(it.text)
  return cellWidth(it.label) + BUTTON_CHROME + (it.hotkey ? hotkeyCells : 0)
}

export function rowWidth(items: readonly BandItem[], hotkeyCells: number = HOTKEY_PREFIX): number {
  if (items.length === 0) return 0
  return items.reduce((n, it) => n + itemWidth(it, hotkeyCells), 0) + BAND_GAP * (items.length - 1)
}

// ---- Glyphs -----------------------------------------------------------------
type Glyphs = { approx: string; none: string; sep: string; warn: string; crit: string }
const UNICODE: Glyphs = { approx: '≈', none: '—', sep: ' · ', warn: '▲WARN', crit: '✖CRIT' }
const ASCII: Glyphs = { approx: '~', none: '-', sep: ' | ', warn: 'WARN', crit: 'CRIT' }

// ---- Band model ---------------------------------------------------------------
export type BandInput = {
  ctx: GuardianContext | null
  last: GuardianTurn | undefined
  ac: GuardianAutoCompact | null
  cfg: GuardianConfig
  columns: number | undefined
  layout: BandLayout
  /** Cells a Button's hotkey adds on this surface (see hotkeyCellsFor); conservative by default. */
  hotkeyCells?: number
  /** M5: the absolute context-token alert is reached: the Handoff button is offered as at WARN/CRIT (it still only fills an empty prompt). */
  handoffNudge?: boolean
  /** Phase 4B: the language's messages; English when absent. Hotkeys stay the same letters in every language. */
  m?: Messages
}

// Candidates, in strict PRIORITY order. Info parts extend one dim Text and
// are shown in their natural reading order, whatever order they were added.
/** `alt`: a narrower form of the same item, tried when the item does not fit (Phase 4B: a language's longer word never costs a control). */
type Candidate = { kind: 'item'; item: BandItem; alt?: BandItem } | { kind: 'info'; part: string; order: number }

const DISPLAY_ORDER: Record<BandTextId | BandButtonId, number> = { ctx: 0, ac: 1, status: 2, info: 3, handoff: 4, details: 5, hide: 6 }

/** Priority, highest first: CTX, AC, status, Handoff, Details, cache, in/out, tokens/window, OK, Hide. */
export const BAND_PRIORITY = ['ctx', 'ac', 'status', 'handoff', 'details', 'cache', 'turn', 'tokens', 'ok', 'hide'] as const

function assemble(items: readonly BandItem[], parts: ReadonlyArray<{ part: string; order: number }>, g: Glyphs, plain: boolean): BandItem[] {
  const out = [...items]
  if (parts.length) {
    const textParts = [...parts].sort((a, b) => a.order - b.order).map((p) => p.part)
    out.push({ kind: 'text', id: 'info', text: textParts.join(g.sep), level: 'unknown', bold: false, dim: !plain })
  }
  return out.sort((a, b) => DISPLAY_ORDER[a.id] - DISPLAY_ORDER[b.id])
}

export function bandView(input: BandInput): BandView {
  const { ctx, last, ac, cfg, layout } = input
  const hk = Number.isFinite(input.hotkeyCells) && (input.hotkeyCells as number) >= 0 ? (input.hotkeyCells as number) : HOTKEY_PREFIX
  const columns = Number.isFinite(input.columns) && (input.columns as number) > 0 ? Math.floor(input.columns as number) : DEFAULT_COLUMNS
  const plain = layout === 'minimal'
  const m = input.m ?? EN
  const g = { ...(plain ? ASCII : UNICODE), warn: plain ? m['status.warnPlain'] : m['status.warn'], crit: plain ? m['status.critPlain'] : m['status.crit'] }
  const text = (id: BandTextId, t: string, level: Level, bold = false, dim = false): Candidate =>
    ({ kind: 'item', item: { kind: 'text', id, text: t, level, bold: plain ? false : bold, dim: plain ? false : dim } })
  const button = (id: BandButtonId, label: string, hotkey?: string): Candidate =>
    ({ kind: 'item', item: { kind: 'button', id, label, ...(hotkey ? { hotkey } : {}) } })

  // Figures: the same functions the alerting uses (core.ts), nothing new.
  const pct = percentOf(ctx)
  const eff = effectivePercent(ctx, ac, cfg)
  const level = levelFor(eff.pct, cfg)
  const ctxLevel = levelFor(pct, cfg)
  const hasData = pct !== undefined
  const extras = layout !== 'compact'

  const cands: Candidate[] = []
  cands.push(text('ctx', hasData ? m['band.ctx'](pct) : m['band.ctxNone'](g.none), ctxLevel, true))
  // Auto-compaction proximity is an ESTIMATE: always marked with ≈ (or ~).
  if (eff.prox !== undefined) cands.push(text('ac', m['band.ac'](g.approx, eff.prox), cfg.alertBasis === 'auto-compact' ? levelFor(eff.prox, cfg) : 'unknown'))
  else if (ac?.state === 'off') cands.push(text('ac', m['band.acOff'], 'unknown', false, true))
  if (level === 'critical') cands.push(text('status', g.crit, level, true))
  else if (level === 'warn') cands.push(text('status', g.warn, level, true))
  if (cfg.handoffCommand !== '' && (level === 'warn' || level === 'critical' || input.handoffNudge === true)) cands.push(button('handoff', m['band.handoff'], 'h'))
  cands.push(button('details', m['band.details'], 'd'))
  if (extras) {
    if (!hasData) cands.push({ kind: 'info', part: m['band.waiting'], order: 0 })
    const hit = last?.usage ? cacheHitPercent(last.usage) : undefined
    if (hit !== undefined) cands.push({ kind: 'info', part: m['band.cache'](hit), order: 2 })
    if (last?.usage) cands.push({ kind: 'info', part: m['band.inOut'](formatTokens(totalInput(last.usage)), formatTokens(last.usage.output)), order: 1 })
    if (ctx && Number.isFinite(ctx.tokens) && Number.isFinite(ctx.window)) cands.push({ kind: 'info', part: `${formatTokens(ctx.tokens)}/${formatTokens(ctx.window)}`, order: 3 })
    if (hasData && level === 'ok') cands.push(text('status', m['status.ok'], 'ok'))
    const hide = button('hide', m['band.hide'])
    cands.push(m['band.hideShort'] !== m['band.hide'] && hide.kind === 'item' ? { ...hide, alt: { kind: 'button', id: 'hide', label: m['band.hideShort'] } } : hide)
  }

  // Strict priority: add candidates in order and stop at the first that does
  // not fit, so a lower-priority item never appears when a higher one was
  // dropped. The first item (CTX) is always kept.
  const items: BandItem[] = []
  const parts: Array<{ part: string; order: number }> = []
  let overflow = false
  for (const c of cands) {
    const trialItems = c.kind === 'item' ? [...items, c.item] : items
    const trialParts = c.kind === 'info' ? [...parts, { part: c.part, order: c.order }] : parts
    const width = rowWidth(assemble(trialItems, trialParts, g, plain), hk)
    if (items.length === 0 && c.kind === 'item') { overflow = width > columns; items.push(c.item); continue }
    if (width > columns) {
      if (c.kind === 'item' && c.alt && rowWidth(assemble([...items, c.alt], parts, g, plain), hk) <= columns) { items.push(c.alt); continue }
      break
    }
    if (c.kind === 'item') items.push(c.item); else parts.push({ part: c.part, order: c.order })
  }
  const shown = assemble(items, parts, g, plain)
  return { layout, columns, width: rowWidth(shown, hk), overflow, plain, items: shown }
}

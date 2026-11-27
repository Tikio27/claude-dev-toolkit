// View model for the /guardian pane (M3 dashboard).
//
// Pure: no engine calls. It decides WHICH lines the pane shows for a given
// size and state, in three modes:
//   full      room for everything: header, actions, all cards, the turn table
//   sections  a framed box with limited rows: header, actions, a section picker,
//             and ONE section at a time, fitted to the rows available
//   strip     very small: header, actions, four one-line facts
// The header and the action row (Prepare handoff) are always the first rows, so
// clipping at the bottom can never hide them. Every figure comes from helpers
// in core.ts; no threshold, alert or compaction logic lives here.
import type { GuardianConfig, GuardianContext, GuardianTurn, GuardianAutoCompact, GuardianRateLimit, GuardianCompaction, GuardianComposition, GuardianBudget, GuardianBudgetAlerts, GuardianBudgetConfig, GuardianHistory, GuardianHistoryExport } from '../types/index.d.ts'
import { timerView, formatClock } from './timer.ts'
import { DEFAULT_RETENTION_DAYS } from './history.ts'
import { freshTokens } from './budget.ts'
import {
  percentOf, levelFor, bandModel, compactProximity, autoCompactLine, compactionLine, sparkline, formatTokens, formatReset,
  limitLabel, totalInput, cacheHitPercent, tableHeader, turnRow, sourceLabel,
} from './core.ts'
import type { Level } from './core.ts'
import { cellWidth, BUTTON_CHROME } from './view-model.ts'
import { compositionTotals, usedRows } from './composition.ts'
import { GLOSSARY_PARTS, glossaryFor } from './glossary.ts'
import { messagesFor, reasonText } from './i18n.ts'
import type { Lang, Messages } from './i18n.ts'
import { setupPlan, configCommands } from './onboarding.ts'
import type { OptionRow, OptionValue } from './onboarding.ts'
import { metricStatuses, statusLine } from './provenance.ts'
import { diagnose, ESTIMATE_GAP } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'

export type PaneLayout = 'auto' | 'classic'
/** The `pane_layout` option: `classic` keeps the pre-dashboard pane; anything else (or unset) is `auto`. */
export function paneLayoutOf(options: Record<string, unknown> | null | undefined): PaneLayout {
  return options?.pane_layout === 'classic' ? 'classic' : 'auto'
}

export type PaneMode = 'full' | 'sections' | 'strip'
/** `setup` (Phase 4A, the read-only configuration guide) is reached with /guardian setup only; it is not in the Sections picker. */
export type PaneSection = 'overview' | 'tokens' | 'composition' | 'limits' | 'compaction' | 'help' | 'setup' | 'history'
/** Phase 5C: `history` (the session timer, the saved history and Clear history) sits before Help in the picker. */
export const PANE_SECTIONS: readonly PaneSection[] = ['overview', 'tokens', 'composition', 'limits', 'compaction', 'history', 'help']
const ALL_SECTIONS: readonly PaneSection[] = [...PANE_SECTIONS, 'setup']
const SECTION_ALIASES: Readonly<Record<string, PaneSection>> = {
  overview: 'overview', context: 'overview', ctx: 'overview', tokens: 'tokens', turns: 'tokens', turn: 'tokens',
  limits: 'limits', limit: 'limits', session: 'limits', cost: 'limits', compaction: 'compaction', compactions: 'compaction', compact: 'compaction',
  composition: 'composition', mix: 'composition', fills: 'composition', what: 'composition', categories: 'composition', estimate: 'composition',
  help: 'help', glossary: 'help', terms: 'help', '?': 'help',
  setup: 'setup', guide: 'setup', onboarding: 'setup', settings: 'setup', config: 'setup', recommendations: 'setup', configurar: 'setup', guia: 'setup', ayuda: 'help', resumen: 'overview',     // Phase 4
  diagnostics: 'help', diagnose: 'help', diag: 'help', sources: 'help', provenance: 'help', status: 'help',     // Phase 3: Help leads with Diagnostics and Data sources
  history: 'history', hist: 'history', historial: 'history', time: 'history', timer: 'history', tiempo: 'history', elapsed: 'history',     // Phase 5
}
/** `/guardian <section>`: a section name or alias, case-insensitive; anything else is ignored. */
export function parseSection(arg: unknown): PaneSection | undefined {
  const k = typeof arg === 'string' ? arg.trim().toLowerCase() : ''
  return Object.prototype.hasOwnProperty.call(SECTION_ALIASES, k) ? SECTION_ALIASES[k] : undefined
}

export const FULL_MIN_ROWS = 22
export const FULL_MIN_COLS = 40
export const SECTIONS_MIN_ROWS = 10
export const STRIP_BELOW_COLS = 30
export const DEFAULT_PANE_COLUMNS = 60
export const DEFAULT_PANE_ROWS = 30
export function paneMode(cols: number, rows: number): PaneMode {
  if (cols < STRIP_BELOW_COLS || rows < SECTIONS_MIN_ROWS) return 'strip'
  return rows >= FULL_MIN_ROWS && cols >= FULL_MIN_COLS ? 'full' : 'sections'
}

/** Text bar of `width` cells: clamped to 0-100%, at least one filled cell for any positive value, a marker in the last cell above 100%.
 *  Undefined when it would be too small to read (the caller then shows the number alone). */
export function bar(value: number | undefined, max: number, width: number, plain: boolean): string | undefined {
  if (value === undefined || !Number.isFinite(value) || !(max > 0) || width < 6) return undefined
  const f = Math.max(0, value) / max
  let filled = Math.round(Math.min(1, f) * width)
  if (f > 0 && filled === 0) filled = 1
  const on = plain ? '#' : '█', off = plain ? '-' : '░'
  const s = on.repeat(filled) + off.repeat(width - filled)
  return f > 1 ? s.slice(0, -1) + (plain ? '>' : '▸') : s
}

/** `note`: a purely explanatory line whose content is also in Help; Full mode may drop it when the pane overflows (data lines are never notes). */
export type PaneLine = { kind: 'title' | 'text' | 'dim' | 'bar' | 'head' | 'row'; text: string; level?: Level; prio: 1 | 2 | 3; note?: true
  /** Phase 5B: this line shows the session timer (the pane is redrawn once a second while it is on screen). */
  clock?: true }
export type PaneAction = { id: 'handoff' | 'show-band' | 'help' | 'back' | 'cancel' | 'history-clear' | 'history-delete' | 'history-keep' | 'history-json' | 'history-csv'; label: string }
export type PaneChoice = { id: PaneSection; label: string; selected: boolean }
export type PaneView = {
  mode: PaneMode; columns: number; rows: number; section: PaneSection
  header: { text: string; level: Level }
  actions: PaneAction[][]
  picker: PaneChoice[][] | null
  lines: PaneLine[]
  /** Rows the whole pane needs (header, actions, picker, lines); in `sections` mode lines are dropped until this fits `rows`, if possible. */
  neededRows: number
  /** Phase 5B: the view shows the session timer, so it is redrawn once a second while the pane is shown. */
  clock: boolean
}
export type PaneInput = {
  ctx: GuardianContext | null; turns: readonly GuardianTurn[]; series: ReadonlyArray<number | null>; limits: readonly GuardianRateLimit[]
  cost: number | null; compactions: readonly GuardianCompaction[]; hidden: boolean; ac: GuardianAutoCompact | null; cfg: GuardianConfig
  composition: GuardianComposition | null
  /** M5: observed counters, which budget alerts are reached, and their thresholds. All optional: absent means nothing observed. */
  budget?: GuardianBudget | null; budgetAlerts?: GuardianBudgetAlerts; budgetCfg?: GuardianBudgetConfig
  columns: number | undefined; rows: number | undefined; section: PaneSection; plain: boolean
  /** Option warnings raised at load (Phase 3 diagnostics); absent means none. */
  configWarnings?: readonly string[]
  /** Phase 4B: the language (English when absent). */
  lang?: Lang
  /** Phase 4A: what /guardian setup read (its rows null when the read failed); absent until it ran. */
  setup?: { rows: readonly OptionRow[] | null; commands: readonly string[] | null } | null
  /** Phase 5: the engine time of this draw (elapsed is unavailable without it), the saved history, whether Clear history waits for its
   *  confirmation, and the retention period. All optional: absent means history off and no time read. */
  now?: number
  history?: GuardianHistory | null
  historyConfirm?: boolean
  historyDays?: number
  /** Whether the `history_enabled` option is on (absent: judged from the history status). */
  historyEnabled?: boolean
  /** Phase 6: the outcome of the last export of this session (counts only), shown in the History view. */
  historyExport?: GuardianHistoryExport | null
}

// Lines that never wrap (the renderer truncates them as a last resort); the others wrap and are counted in rows.
const NOWRAP: ReadonlySet<PaneLine['kind']> = new Set(['title', 'bar', 'head', 'row'])
export const lineRows = (l: PaneLine, cols: number): number => (NOWRAP.has(l.kind) ? 1 : Math.max(1, Math.ceil(cellWidth(l.text) / cols)))
const totalRows = (lines: readonly PaneLine[], cols: number): number => lines.reduce((n, l) => n + lineRows(l, cols), 0)

function tableHeaderFor(cols: number, m: Messages): string {
  if (cols >= 46) return tableHeader(m)
  const base = `${m['table.n'].padStart(3)} ${m['table.in'].padStart(6)} ${m['table.out'].padStart(6)}`
  return cols >= 36 ? `${base} ${m['table.hit'].padStart(4)}` : base
}
function turnRowFor(t: GuardianTurn, cols: number, m: Messages): string {
  // 45 cells for the full row (shown from 46 columns). An interrupted row adds the word when the whole row fits, else the short form when that
  // fits, else the compact format; measured on the localized row (English: 57 cells with ' interrupted', 50 with ' int.', as before).
  if (cols >= 46 && !t.aborted) return turnRow(t, m)
  if (cols >= 46) {
    const full = turnRow(t, m)
    if (cellWidth(full) <= cols) return full
    const short = full.replace(m['core.interrupted'], m['core.interruptedShort'])
    if (cellWidth(short) <= cols) return short
  }
  const u = t.usage
  const hit = cacheHitPercent(u)
  const base = `${String(t.n).padStart(3)} ${formatTokens(u ? totalInput(u) : undefined).padStart(6)} ${formatTokens(u?.output).padStart(6)}`
  const row = cols >= 36 ? `${base} ${(hit === undefined ? '—' : `${hit}%`).padStart(4)}` : base
  return t.aborted ? `${row}${m['core.interruptedCompact']}` : row
}

// Buttons packed greedily into rows no wider than `cols` (label + chrome, one cell between buttons).
function packButtons<T extends { label: string }>(items: readonly T[], cols: number): T[][] {
  const rows: T[][] = []
  let used = 0
  for (const it of items) {
    const w = cellWidth(it.label) + BUTTON_CHROME
    const current = rows[rows.length - 1]
    if (current === undefined || used + 1 + w > cols) { rows.push([it]); used = w } else { current.push(it); used += 1 + w }
  }
  return rows
}

const shown = (v: OptionValue, m: Messages): string => (v === '' ? m['setup.empty'] : String(v))

export function paneView(i: PaneInput): PaneView {
  const cols = Math.max(10, Math.floor(i.columns ?? DEFAULT_PANE_COLUMNS))
  const rows = Math.max(1, Math.floor(i.rows ?? DEFAULT_PANE_ROWS))
  const mode = paneMode(cols, rows)
  const { cfg, ctx, turns, ac, plain } = i
  const lang: Lang = i.lang ?? 'en'
  const m = messagesFor(lang)
  const bm = bandModel(ctx, turns[turns.length - 1], cfg, ac, m)
  const pct = percentOf(ctx)
  const none = plain ? '-' : '—'
  const approx = plain ? '~' : '≈'
  const legend = m['turns.legend']

  // ---- header: status word + figures, shortened from the right until it fits ---------------------
  const word = ({ ok: m['status.ok'], warn: plain ? m['status.warnPlain'] : m['status.warn'], critical: plain ? m['status.critPlain'] : m['status.crit'], unknown: none } as const)[bm.level]
  const ctxPart = pct === undefined ? m['pane.ctxNone'](none) : m['pane.ctx'](pct)
  const tokens = ctx && ctx.tokens !== undefined && ctx.window !== undefined ? m['pane.tokensOf'](formatTokens(ctx.tokens), formatTokens(ctx.window)) : pct === undefined ? m['core.waiting'] : undefined
  const prox = compactProximity(ctx, ac)
  const acPart = prox !== undefined ? m['pane.ac'](approx, prox) : ac?.state === 'off' ? m['pane.acOff'] : undefined
  const sep = plain ? ' | ' : ' · '
  const variants = [[word, ctxPart, tokens, acPart], [word, ctxPart, acPart], [word, ctxPart]].map((v) => v.filter((x): x is string => !!x).join(sep))
  let headerText: string = variants.find((v) => cellWidth(v) <= cols) ?? variants[variants.length - 1] ?? word
  if (cellWidth(headerText) > cols) headerText = [...headerText].slice(0, Math.max(1, cols - 1)).join('') + '…'
  const helpView = i.section === 'help'
  const setupView = i.section === 'setup'
  const historyView = i.section === 'history'
  const hist = i.history ?? null
  const confirming = historyView && i.historyConfirm === true
  const canClear = !!hist && hist.status !== 'unreadable' && hist.total > 0
  // Phase 6: Copy JSON / Copy CSV while something readable is saved (an export of a project with no record says so instead of copying).
  const canExport = canClear && hist.status !== 'newer' && hist.status !== 'malformed'
  const fitTitle = (long: string, short: string) => (cellWidth(long) <= cols ? long : cellWidth(short) <= cols ? short : [...short].slice(0, Math.max(1, cols - 1)).join('') + '…')
  const header = helpView ? { text: cols >= 30 ? fitTitle(m['pane.helpHeader'], m['pane.helpHeaderShort']) : m['pane.helpHeaderShort'], level: 'unknown' as Level }
    : setupView ? { text: fitTitle(m['pane.setupHeader'], m['pane.setupHeaderShort']), level: 'unknown' as Level }
    : { text: headerText, level: bm.level }

  // ---- actions: always the second row ----------------------------------------------------------------
  const acts: PaneAction[] = []
  if (cfg.handoffCommand !== '') acts.push({ id: 'handoff', label: m['pane.prepareHandoff'] })
  if (i.hidden && cfg.showBand) acts.push({ id: 'show-band', label: m['pane.showBand'] })
  if (setupView) acts.push({ id: 'cancel', label: m['pane.cancel'] })                     // the guide only reads: closing it is its only action
  else {
    // Phase 5C: Clear history asks first; while it asks, its two answers are the only history actions.
    if (confirming) acts.push({ id: 'history-delete', label: m['hist.delete'] }, { id: 'history-keep', label: m['hist.keep'] })
    else if (historyView && canClear) acts.push({ id: 'history-clear', label: m['hist.clear'] })
    if (mode !== 'sections') acts.push(helpView || historyView ? { id: 'back', label: m['pane.back'] } : { id: 'help', label: m['pane.help'] })    // Sections mode reaches Help through the picker
  }
  // Phase 6: Copy JSON / Copy CSV go before Clear history. In the small layouts (Sections, Strip) they are added only when they need no extra
  // row of buttons, so no box grows; `/guardian history export json|csv` works at any size (the History view says so).
  const exportActs: PaneAction[] = historyView && canExport && !confirming && !setupView ? [{ id: 'history-json', label: m['hist.copyJson'] }, { id: 'history-csv', label: m['hist.copyCsv'] }] : []
  const withExport = exportActs.length ? (() => { const k = acts.findIndex((a) => a.id === 'history-clear'); return [...acts.slice(0, k), ...exportActs, ...acts.slice(k)] })() : acts
  const plainRows = packButtons(acts, cols)
  const exportRows = exportActs.length ? packButtons(withExport, cols) : plainRows
  const exportShown = exportActs.length > 0 && (mode === 'full' || exportRows.length <= plainRows.length)
  const actions = exportShown ? exportRows : plainRows

  // ---- cards ---------------------------------------------------------------------------------------------
  const last = turns[turns.length - 1]
  const lastCompact = i.compactions[i.compactions.length - 1]
  const bd = i.budget ?? null, bcfg = i.budgetCfg ?? { contextTokens: 0, sessionTokens: 0, compactions: 0 }, flags = i.budgetAlerts ?? { context: false, session: false, compactions: false }
  const reached = [flags.context ? m['reached.context'] : '', flags.session ? m['reached.session'] : '', flags.compactions ? m['reached.compactions'] : ''].filter(Boolean)
  const stale = lastCompact !== undefined && ctx !== null && ctx.at <= lastCompact.at          // figures predate the latest compaction
  const barW = (suffix: string) => cols - cellWidth(suffix) - 1
  const withBar = (value: number | undefined, suffix: string, level: Level): PaneLine => {
    const b = bar(value, 100, barW(suffix), plain)
    return { kind: 'bar', text: b ? `${b} ${suffix}` : suffix, level, prio: 1 }
  }
  const T = (text: string): PaneLine => ({ kind: 'title', text, prio: 1 })
  // Phase 3: diagnostics and provenance from the same state; nothing extra is read.
  const diags: Diagnostic[] = diagnose({ ctx, turns, ac, composition: i.composition, compactions: i.compactions, budget: bd, cfg, hidden: i.hidden, configWarnings: i.configWarnings ?? [], ...(i.now !== undefined ? { now: i.now } : {}), history: i.history ?? null }, m)
  const warns = diags.filter((x) => x.level === 'warn')
  const mark = (x: Diagnostic) => (x.level === 'warn' ? '!' : plain ? '-' : '·')
  /** One line naming the first issue to act on, pointing at Help; none when nothing needs action. */
  const issueLine = (prio: 1 | 2): PaneLine[] => {
    const first = warns[0]
    return first ? [{ kind: 'text', text: `! ${warns.length > 1 ? m['pane.issues'](warns.length) : ''}${first.text}${sep}${m['pane.seeHelp']}`, level: 'warn', prio }] : []
  }

  const contextCard = (detail: boolean): PaneLine[] => {
    const l: PaneLine[] = [T(m['card.context'])]
    if (pct === undefined) { l.push({ kind: 'text', text: m['core.waiting'], prio: 1 }); return l }
    l.push(withBar(pct, `${pct}%`, bm.ctxLevel))
    const size = ctx && ctx.tokens !== undefined && ctx.window !== undefined ? m['ctx.size'](formatTokens(ctx.tokens), formatTokens(ctx.window)) : ctx?.window !== undefined ? m['ctx.window'](formatTokens(ctx.window)) : undefined
    if (size) l.push({ kind: 'text', text: stale ? m['ctx.staleAppend'](size) : size, prio: 1 })
    else if (stale) l.push({ kind: 'dim', text: m['ctx.stale'], prio: 1 })
    if (detail) {
      const w = Math.max(10, cols - 7)
      l.push({ kind: 'text', text: m['ctx.trend'](i.series.length ? sparkline(i.series.slice(-w)) : m['ctx.noMeasurements'](none)), prio: 3 })
    }
    if (bcfg.contextTokens > 0) l.push({ kind: 'dim', text: m['ctx.tokenAlert'](formatTokens(bcfg.contextTokens), flags.context), prio: 2 })
    return l
  }
  const compactCard = (detail: boolean): PaneLine[] => {
    const l: PaneLine[] = [T(m['card.autoCompaction'])]
    if (prox !== undefined) l.push(withBar(prox, `${approx}${prox}%`, cfg.alertBasis === 'auto-compact' ? levelFor(prox, cfg) : 'unknown'))
    if (detail) l.push({ kind: 'text', text: autoCompactLine(ctx, ac, m), prio: 1 })
    else if (!ac) l.push({ kind: 'text', text: m['ac.notRead'], prio: 1 })
    else if (ac.state === 'on') l.push({ kind: 'text', text: m['ac.at'](formatTokens(ac.threshold), ac.compactWindow !== undefined ? formatTokens(ac.compactWindow) : ''), prio: 1 })
    else if (ac.state === 'off') l.push({ kind: 'text', text: m['ac.off'](sourceLabel(ac.source, m)), prio: 1 })
    else l.push({ kind: 'text', text: m['ac.unavailable'](reasonText(ac.reason, m)), prio: 1 })
    if (ac?.state === 'on' && ac.stale) l.push({ kind: 'dim', text: m['ac.reread'], prio: 2 })
    l.push({ kind: 'dim', text: detail ? m['ac.thresholdsDetail'](cfg.warnPercent, cfg.criticalPercent, bm.basis === 'auto-compact') : m['ac.thresholds'](cfg.warnPercent, cfg.criticalPercent), prio: detail ? 2 : 3 })
    return l
  }
  const lastTurnCard = (): PaneLine[] => {
    const l: PaneLine[] = [T(m['card.lastTurn'])]
    const u = last?.usage
    if (!last) { l.push({ kind: 'text', text: m['turn.none'], prio: 1 }); return l }
    if (!u) { l.push({ kind: 'text', text: m['turn.noUsage'](last.n, none), prio: 1 }); return l }
    l.push({ kind: 'text', text: `${m['turn.inOut'](formatTokens(totalInput(u)), formatTokens(u.output))}${u.cacheRead !== undefined ? m['turn.cache'](formatTokens(u.cacheRead), formatTokens(u.cacheWrite)) : ''}`, prio: 1 })
    const hit = cacheHitPercent(u)
    if (hit !== undefined) l.push({ ...withBar(hit, m['turn.hit'](hit), 'unknown'), prio: 2 })
    return l
  }
  const limitsCard = (): PaneLine[] => {
    const l: PaneLine[] = [T(m['card.limits'])]
    if (i.limits.length === 0) { l.push({ kind: 'dim', text: m['limits.none'], prio: 1 }); return l }
    for (const r of i.limits) {
      const when = formatReset(r.resetsAt)
      l.push({ kind: 'text', text: m['limits.line'](limitLabel(r.kind, m), r.percentUsed, when ?? ''), prio: 1 })
      l.push({ ...withBar(r.percentUsed, `${r.percentUsed}%`, levelFor(r.percentUsed, cfg)), prio: 2 })
    }
    return l
  }
  const compactionsCard = (): PaneLine[] => {
    const l: PaneLine[] = [T(m['card.compactions'])]
    const line = compactionLine(i.compactions, m)
    if (!line) l.push({ kind: 'dim', text: m['cmp.none'], prio: 1 })
    else {
      l.push({ kind: 'text', text: line, prio: 1 })
      if (i.compactions.some((c) => c.before !== undefined)) l.push({ kind: 'dim', text: `(${m['core.compactionNote']})`, prio: 2 })
    }
    // M5: the observed count (what Context Guardian saw, not the whole history) and its alert.
    const bc = bd?.compactions
    if (bc && bc.total > 0) {
      const split = [bc.manual ? m['cmp.manual'](bc.manual) : '', bc.auto ? m['cmp.auto'](bc.auto) : '', bc.other ? m['cmp.other'](bc.other) : ''].filter(Boolean).join(', ')
      l.push({ kind: 'dim', text: m['cmp.observed'](bc.total, split, bcfg.compactions > 0 ? m['cmp.alert'](bcfg.compactions, flags.compactions) : ''), prio: 2 })
      l.push({ kind: 'dim', text: m['cmp.honesty'], prio: 3 })                 // M5 honesty statement: never a droppable note
    }
    return l
  }
  // Phase 5B: elapsed (wall clock) and active (the reported turn lengths, added up), never mixed; unavailable is said, not guessed.
  const tv = timerView(bd, i.now)
  // `primary`: in the History view the timer is essential; in the Session card a small Sections box may give it up for the cost line.
  const timeLines = (primary: boolean): PaneLine[] => {
    const l: PaneLine[] = [{ kind: 'text', text: m['time.line'](tv.elapsed ?? none, tv.active), prio: primary ? 1 : 2, clock: true }]
    if (tv.anomaly === 'clock-back') l.push({ kind: 'dim', text: m['time.clockBack'], prio: primary ? 1 : 2 })
    if (tv.untimed > 0) l.push({ kind: 'dim', text: m['time.untimed'](tv.untimed), prio: 3 })
    if (tv.activeExceeds) l.push({ kind: 'dim', text: m['time.exceeds'], prio: 3 })
    // What active means (Help repeats it): a note in the dashboard, dropped first when the pane overflows; in the History view it gives way
    // only in a small Sections box.
    l.push(primary ? { kind: 'dim', text: m['time.note'], prio: 2 } : { kind: 'dim', text: m['time.note'], prio: 3, note: true })
    return l
  }
  const sessionCard = (): PaneLine[] => {
    const l: PaneLine[] = [T(m['card.session']), ...timeLines(false)]
    l.push({ kind: 'dim', text: i.cost !== null ? m['sess.cost'](i.cost.toFixed(2)) : m['sess.noCost'], prio: 1 })
    if (turns.length > 0) {
      const sumIn = turns.reduce((n, t) => n + (t.usage ? totalInput(t.usage) : 0), 0), sumOut = turns.reduce((n, t) => n + (t.usage?.output ?? 0), 0)
      l.push({ kind: 'dim', text: m['sess.kept'](turns.length, formatTokens(sumIn), formatTokens(sumOut)), prio: 2 })
    }
    if (bd && (bd.turns > 0 || bcfg.sessionTokens > 0)) {
      const gaps = bd.missing + bd.noId
      // "at least" only when every gap can only lower the sum: a turn without an id could be a counted repeat (Phase 3 provenance review).
      l.push({ kind: 'dim', text: m['sess.fresh'](bd.missing > 0 && bd.noId === 0, formatTokens(freshTokens(bd)), bd.noId > 0, bcfg.sessionTokens > 0 ? m['sess.alert'](formatTokens(bcfg.sessionTokens), flags.session) : ''), prio: 2 })
      l.push({ kind: 'dim', text: m['sess.cacheRead'](formatTokens(bd.cacheRead)), prio: 3 })
      if (gaps > 0) l.push({ kind: 'dim', text: m['sess.gaps'](bd.missing, bd.noId), prio: 3 })
    }
    return l
  }
  const turnsCard = (room: number): PaneLine[] => {
    const l: PaneLine[] = [T(m['card.turns']), { kind: 'head', text: tableHeaderFor(cols, m), prio: 1 }]
    if (turns.length === 0) { l.push({ kind: 'text', text: m['turn.none'], prio: 1 }); return l }
    const kept = turns.slice(-Math.max(1, room))
    kept.forEach((t, k) => l.push({ kind: 'row', text: turnRowFor(t, cols, m), prio: k === kept.length - 1 ? 1 : 2 }))
    l.push({ kind: 'dim', text: legend, prio: 3, note: true })
    return l
  }
  const compositionCard = (detail: boolean): PaneLine[] => {
    const l: PaneLine[] = [T(m['card.composition'])]
    const comp = i.composition && (i.composition.forWindow === undefined || ctx?.window === undefined || i.composition.forWindow === ctx.window) ? i.composition : null
    if (!comp) {
      l.push({ kind: 'dim', text: ac?.state === 'unavailable' ? m['comp.unavailable'](reasonText(ac.reason, m)) : m['comp.notRead'], prio: 1 })
      return l
    }
    const tot = compositionTotals(comp)
    const measured = ctx?.tokens
    l.push({ kind: 'text', text: m['comp.inUse'](approx, formatTokens(tot.used), measured !== undefined ? formatTokens(measured) : ''), prio: 1 })
    const used = usedRows(comp, detail ? 8 : 4)
    used.forEach((r, k) => {
      const share = tot.used > 0 ? Math.round((r.tokens / tot.used) * 100) : undefined
      const right = ` ${formatTokens(r.tokens).padStart(5)}${share !== undefined ? ` ${String(share).padStart(3)}%` : ''}`
      const room = Math.max(4, cols - cellWidth(right))
      const folded = /^other \((\d+)\)$/.exec(r.name)                     // the folded row usedRows names; category names are Claude Code's own
      const label = folded ? m['comp.other'](Number(folded[1])) : r.name
      const name = cellWidth(label) > room ? [...label].slice(0, room - 1).join('') + '…' : label + ' '.repeat(room - cellWidth(label))
      l.push({ kind: 'row', text: `${name}${right}`, prio: k < 3 ? 1 : 2 })
    })
    if (used.length === 0) l.push({ kind: 'dim', text: m['comp.noCategory'], prio: 1 })
    if (tot.free > 0 || tot.buffer > 0) l.push({ kind: 'text', text: m['comp.free'](approx, formatTokens(tot.free), tot.buffer > 0 ? formatTokens(tot.buffer) : ''), prio: 2 })
    if (tot.deferred > 0) l.push({ kind: 'dim', text: m['comp.deferred'](approx, formatTokens(tot.deferred)), prio: 3 })
    if (measured !== undefined && measured > 0 && Math.abs(tot.used - measured) / measured > ESTIMATE_GAP) l.push({ kind: 'dim', text: m['comp.gap'](Math.round((Math.abs(tot.used - measured) / measured) * 100)), prio: 2 })
    if (lastCompact !== undefined && comp.at <= lastCompact.at) l.push({ kind: 'dim', text: m['comp.preCompaction'], prio: 1 })
    l.push({ kind: 'dim', text: m['comp.note'], prio: detail ? 2 : 3 })
    return l
  }
  // Phase 5C: the saved history of this project, what is saved, where, and for how long.
  const days = i.historyDays ?? DEFAULT_RETENTION_DAYS
  const dateOf = (at: number) => { try { return Number.isFinite(at) && at > 946_684_800_000 && at <= 8_640_000_000_000_000 ? new Date(at).toISOString().slice(0, 10) : none } catch { return none } }
  const historyLines = (detail: boolean): PaneLine[] => {
    const l: PaneLine[] = []
    const add = (kind: PaneLine['kind'], text: string, prio: 1 | 2 | 3 = 1) => l.push({ kind, text, prio })
    const off = i.historyEnabled === false || !hist || hist.status === 'off'
    if (off) {
      add('text', m['hist.off'])
      if (detail) { add('dim', m['hist.offHow'], 2); add('text', `  ${m['hist.offLine']}`) }
      if (hist && hist.total > 0) add('dim', m['hist.offSaved'](hist.total), 2)
      // What an earlier session saved, read once because the person opened History: shown read-only (nothing is added while it is off).
      if (hist && (hist.status === 'unreadable' || hist.status === 'newer') && detail) { /* said below: why nothing earlier can be shown */ }
      else if (!hist?.summary || hist.summary.count === 0 || !detail) return l
    }
    if (!hist) return l
    if (hist.status === 'unreadable') { add('text', m['hist.unreadable']); return l }
    if (hist.status === 'newer') { add('text', m['hist.newer']); return l }
    if (hist.status === 'cleared') add('text', m['hist.cleared'])
    if (hist.status === 'malformed') add('dim', hist.replaced ? m['hist.malformed'] : m['hist.malformedPending'], 2)
    if (hist.status === 'repaired' && (hist.dropped ?? 0) > 0) add('dim', m['hist.repaired'](hist.dropped ?? 0), 2)
    const sm = hist.summary
    if (!sm) { if (hist.status !== 'cleared') add('dim', m['hist.notRead']); return l }
    if (sm.count === 0) { if (!off) add(hist.status === 'cleared' ? 'dim' : 'text', hist.status === 'cleared' ? m['hist.nothing'] : m['hist.empty']) }
    else {
      add('text', m['hist.summary'](sm.count, days))
      add('text', m['hist.times'](formatClock(sm.elapsedMs), formatClock(sm.activeMs)))
      add('dim', m['hist.totals'](sm.turns, formatTokens(sm.fresh), sm.compactions), 2)
      if (detail && sm.recent.length) {
        if (mode !== 'sections') add('title', m['hist.recent'])        // a Sections box may drop the rows to fit; a title must never stand alone
        for (const r of sm.recent) add('row', m['hist.row'](dateOf(r.startedAt), formatClock(r.elapsedMs), formatClock(r.activeMs), r.turns), 2)
      }
    }
    if (sm.otherProjects > 0) add('dim', m['hist.other'](sm.otherProjects), 2)
    return l
  }
  const historyViewLines = (): PaneLine[] => {
    const l: PaneLine[] = []
    if (confirming) {
      l.push({ kind: 'text', text: `! ${m['hist.confirm'](hist?.total ?? 0)}`, level: 'warn', prio: 1 }, { kind: 'dim', text: m['hist.confirmOthers'], prio: 1 })
    }
    l.push(T(m['card.session']), ...timeLines(true))
    l.push(T(m['card.history']), ...historyLines(true))
    // Phase 6: what the last export did (never what it held), right under the figures it came from.
    const ex = i.historyExport
    if (ex && !confirming) l.push({ kind: ex.status === 'copied' ? 'text' : 'dim', text: m['hist.exportOutcome'](ex.status, ex.format, ex.count, ex.chars, ex.skipped, ex.reason), prio: 1 })
    else if (canExport && !confirming && !exportShown) l.push({ kind: 'dim', text: m['hist.exportHow'], prio: 3 })
    // What is saved, where and for how long. In a small Sections box they give way to the figures (Help's History entry says the same).
    l.push({ kind: 'dim', text: m['hist.what'], prio: 2 }, { kind: 'dim', text: m['hist.where'](days), prio: 2 })
    return l
  }
  const historyCard = (): PaneLine[] => (!hist || hist.status === 'off' || i.historyEnabled === false ? [] : [T(m['card.history']), ...historyLines(false)])
  const helpLines = (): PaneLine[] => {
    const l: PaneLine[] = [{ kind: 'dim', text: m['gloss.intro'], prio: 1 }]
    l.push(T(m['help.diagnostics']))
    if (!diags.length) l.push({ kind: 'text', text: m['help.noProblems'], prio: 1 })
    for (const x of diags) l.push({ kind: 'text', text: `${mark(x)} ${x.text}`, prio: 1 }, { kind: 'dim', text: `  ${x.fix}`, prio: 1 })
    l.push({ kind: 'dim', text: m['diag.setupHint'], prio: 1 })
    l.push(T(m['help.sources']))
    for (const s of metricStatuses({ ctx, turns, series: i.series, ac, composition: i.composition, compactions: i.compactions, limits: i.limits, cost: i.cost, budget: bd, ...(i.now !== undefined ? { now: i.now } : {}), history: i.history ?? null }, m)) {
      l.push({ kind: s.provenance === 'UNAVAILABLE' ? 'dim' : 'text', text: statusLine(s, plain, m), prio: 1 })
    }
    l.push(T(m['help.terms']))
    for (const g of glossaryFor(lang)) {
      l.push(T(g.title), { kind: 'text', text: g.text, prio: 1 })
      for (const [key] of GLOSSARY_PARTS) l.push({ kind: 'dim', text: `${m[`gloss.${key}`]}: ${g[key]}`, prio: 1 })
    }
    return l
  }
  // Phase 4A: the configuration guide. Read-only: current value, recommendation, reason and scope; the person changes options in /config.
  const setupLines = (): PaneLine[] => {
    const l: PaneLine[] = [{ kind: 'dim', text: m['setup.intro'], prio: 1 }]
    if (!i.setup) { l.push({ kind: 'text', text: m['setup.notRead'], prio: 1 }); return l }
    const plan = setupPlan({ rows: i.setup.rows, commands: i.setup.commands, ac })
    if (!plan.readable) { l.push({ kind: 'text', text: m['setup.unreadable'], prio: 1 }); return l }
    l.push({ kind: 'dim', text: m['setup.scope'], prio: 1 })
    const unfixable = plan.conflicts.length + plan.lockedProblems.length
    l.push({ kind: 'text', text: plan.changes.length === 0 && unfixable > 0 ? m['setup.noActionable'] : m['setup.changes'](plan.changes.length), prio: 1 })     // wraps: a sentence
    for (const c of plan.changes) {
      l.push({ kind: 'text', text: `! ${m['setup.change'](c.field, shown(c.current, m), shown(c.recommended, m))}`, level: 'warn', prio: 1 })
      if (c.reason) l.push({ kind: 'dim', text: `  ${m[`setup.reason.${c.reason}`]}`, prio: 1 })
    }
    for (const k of plan.conflicts) l.push({ kind: 'text', text: `! ${m['setup.conflict.locked-pair'](shown(k.warn, m), shown(k.critical, m))}`, level: 'warn', prio: 1 })
    if (plan.changes.length) {
      l.push({ kind: 'dim', text: m['setup.howTo'], prio: 1 })
      for (const cmd of configCommands(plan)) l.push({ kind: 'text', text: `  ${cmd}`, prio: 1 })       // wraps, never truncated: the exact line must stay readable
    }
    for (const c of plan.lockedProblems) {
      l.push({ kind: 'text', text: `! ${m['setup.change'](c.field, shown(c.current, m), shown(c.recommended, m))}`, level: 'warn', prio: 1 })
      if (c.reason) l.push({ kind: 'dim', text: `  ${m[`setup.reason.${c.reason}`]} ${m['setup.reason.locked-problem']}`, prio: 1 })
    }
    l.push(T(m['setup.all']))
    for (const r of plan.reviews) l.push({ kind: r.status === 'problem' ? 'text' : 'dim', text: m['setup.row'](r.field, shown(r.current, m), m[`setup.status.${r.status}`]), prio: 1 })
    if (plan.locked.length) l.push({ kind: 'dim', text: m['setup.lockedNote'], prio: 1 })
    l.push({ kind: 'dim', text: m['setup.defaultNote'], prio: 1 })
    return l
  }
  const stripFacts = (): PaneLine[] => {
    const fact = (text: string, prio: 1 | 2 = 1): PaneLine => ({ kind: 'text', text, prio })
    const u = last?.usage, hit = cacheHitPercent(u)
    const lim = i.limits.length ? i.limits.map((r) => `${((m as Record<string, unknown>)[`limitShort.${r.kind}`] as string | undefined) ?? limitLabel(r.kind, m)} ${r.percentUsed}%`).join(' · ') : m['strip.notReported']
    return [
      fact(ac?.state === 'on' ? m['strip.acAt'](formatTokens(ac.threshold), prox !== undefined ? ` · ${approx}${prox}%` : '') : ac?.state === 'off' ? m['strip.acOff'] : m['strip.acNotRead']),
      fact(u ? m['strip.last'](formatTokens(totalInput(u)), formatTokens(u.output), hit !== undefined ? m['strip.cache'](hit) : '') : m['strip.noTurns']),
      fact(m['strip.limits'](lim), 2),
      fact(m['strip.compactions'](i.compactions.length, i.cost !== null ? m['strip.cost'](i.cost.toFixed(2)) : '', stale), 2),
      { ...fact(m['strip.time'](tv.elapsed ?? none, tv.active), 2), clock: true },
      ...(reached.length ? [fact(m['strip.reached'](reached.join(', ')))] : []),
    ]
  }

  // ---- assembly per mode -----------------------------------------------------------------------------------
  const section = ALL_SECTIONS.includes(i.section) ? i.section : 'overview'
  // Full mode: measured figures first, the long Composition estimate last, and a section asked for with `/guardian <section>` first.
  // The docked pane scrolls as one body, so its header and Prepare handoff scroll away: the most-used cards lead, and when the content
  // is taller than the pane the explanatory `note` lines (repeated in Help) are dropped. Nothing else is dropped.
  const fullLines = (): PaneLine[] => {
    const cards: Array<[PaneSection, (turnRoom: number) => PaneLine[]]> = [
      ['overview', () => contextCard(true)], ['overview', () => compactCard(true)],
      ['tokens', () => lastTurnCard()], ['tokens', (room) => turnsCard(room)],
      ['limits', () => sessionCard()], ['limits', () => limitsCard()],
      ['compaction', () => compactionsCard()], ['composition', () => compositionCard(true)],
      ['history', () => historyCard()],
    ]
    const ordered = section === 'overview' || section === 'help' ? cards : [...cards.filter((c) => c[0] === section), ...cards.filter((c) => c[0] !== section)]
    const turnsEntry = cards[3]
    const lead = issueLine(1)
    const others = totalRows(lead, cols) + ordered.filter((c) => c !== turnsEntry).reduce((n, c) => n + totalRows(c[1](0), cols), 0)
    // The Turns card adds a title, a header and its legend; the legend's real height (it wraps) is reserved so it fits when the turns do.
    const legendRows = lineRows({ kind: 'dim', text: legend, prio: 3 }, cols)
    const room = Math.max(5, rows - 1 - actions.length - others - 2 - legendRows)
    const out = [...lead, ...ordered.flatMap((c) => c[1](room))]
    while (1 + actions.length + totalRows(out, cols) > rows) {
      const k = out.findLastIndex((l) => l.note === true)          // the last note first: the turn-table legend is the most useful one
      if (k < 0) break
      out.splice(k, 1)
    }
    return out
  }
  let picker: PaneChoice[][] | null = null
  let lines: PaneLine[]
  if (setupView) {
    lines = setupLines()                                                     // like Help: long by nature, the pane scrolls; header and Close stay first
  } else if (mode === 'full') {
    lines = helpView ? helpLines() : historyView ? historyViewLines() : fullLines()
  } else if (mode === 'strip') {
    lines = helpView ? helpLines() : historyView ? historyViewLines() : stripFacts()     // Help is long by nature: the pane scrolls; the header and actions stay first
  } else {
    // Phase 5C: History joins the picker only once history is on or something is saved (or it is the open section), so the default
    // picker is the one before Phase 5 and keeps its full labels at the widths measured live.
    const listed = PANE_SECTIONS.filter((s) => s !== 'history' || section === 'history' || (!!hist && (hist.status !== 'off' || hist.total > 0)))
    const mk = (k: 0 | 1) => listed.map((s) => ({ id: s, label: `${s === section ? (plain ? '*' : '•') : ''}${(m as Record<string, unknown>)[`${k === 0 ? 'picker' : 'pickerShort'}.${s}`] as string}`, selected: s === section }))
    let choices = mk(0)
    if (packButtons(choices, cols).length > 1) choices = mk(1)
    picker = packButtons(choices, cols)
    const fixed = 1 + actions.length + picker.length
    const avail = rows - fixed
    const roomFor = (base: number) => Math.max(1, avail - base)
    lines = ({
      overview: () => [...issueLine(2), ...contextCard(false), ...compactCard(false)],
      tokens: () => [...lastTurnCard(), ...turnsCard(roomFor(5))],
      composition: () => compositionCard(false),
      help: () => helpLines(),
      limits: () => [...limitsCard(), ...sessionCard()],
      compaction: () => [...compactionsCard(), ...compactCard(false)],
      setup: () => setupLines(),
      history: () => historyViewLines(),
    } as Record<PaneSection, () => PaneLine[]>)[section]()
    // Drop optional lines (highest priority number first, earliest first) until the section fits the box; never drop priority 1.
    let guard = helpView ? 0 : lines.length
    while (totalRows(lines, cols) > avail && guard-- > 0) {
      const worst = Math.max(...lines.map((l) => l.prio))
      if (worst <= 1) break
      lines.splice(lines.findIndex((l) => l.prio === worst), 1)
    }
  }
  const neededRows = 1 + actions.length + (picker?.length ?? 0) + totalRows(lines, cols)
  // The timer is on screen in Full and Strip mode (Session card, strip fact), and in Sections mode on Limits (the Session card) and History.
  const clock = lines.some((l) => l.clock === true)
  return { mode, columns: cols, rows, section, header, actions, picker, lines, neededRows, clock }
}

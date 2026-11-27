// Context Guardian: context-window and token visibility for Claude Code.
//
// Reads only what Claude Code pushes (session.measure, turn.complete,
// session.compact), plus the auto-compact threshold from Claude Code's local
// /context breakdown, read again only when the model window changes, after a
// compaction or when the pane is opened. No polling, no model calls, no network,
// no files. The one action it takes is filling the prompt box with the handoff
// command when the person presses the button, and only into an empty box; the
// person still presses Enter.
//
// vNext Phase 5: two local timers. (1) While the pane is shown and its view shows the session timer, a 1 s redraw tick (it stops itself
// when the pane is hidden or closed). (2) Only while the `history_enabled` option is on, a 60 s deferred save of this conversation's
// figures to the plugin's own $.store (only when a counter changed) and one save at session.end; never in turn.complete. With the option
// off, $.store is never touched, except to read or clear what an earlier session saved when the person opens /guardian history.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { GuardianConfig, GuardianContext, GuardianTurn, GuardianRateLimit, GuardianCompaction, GuardianAlert, GuardianAutoCompact, GuardianComposition } from '../types'
import {
  nextTurnNumber, NO_ALERTS, normalizeConfig, percentOf, evaluateAlert, toUsage, appendCapped, bandModel, alertText,
  parseAutoCompact, alertMeasures, autoCompactLine,
  sparkline, formatTokens, formatReset, limitLabel, tableHeader, turnRow, compactionLine,
} from './core.ts'
import { EN, langOf, messagesFor, localizeWarning } from './i18n.ts'
import type { Lang, Messages } from './i18n.ts'
import { optionRows } from './onboarding.ts'
import { bandLayoutOf, bandView, hotkeyCellsFor } from './view-model.ts'
import { renderBand, renderPane } from './ui.tsx'
import { paneLayoutOf, paneView, parseSection } from './pane-model.ts'
import { parseComposition } from './composition.ts'
import { parseRateLimits } from './limits.ts'
import { normalizeBudget, emptyBudget, resetBudget, noteTurnStart, addTurn, addCompaction, evaluateBudget, budgetMayChange, budgetToastText, NO_BUDGET_ALERTS } from './budget.ts'
import type { GuardianBudget, GuardianBudgetAlerts, GuardianBudgetConfig, GuardianHistory, GuardianHistoryExport, GuardianClockSeen, HistoryDoc, HistoryEnd } from '../types'
import type { RenderSurface } from 'claude-code'
import { buildExport, parseExportArgs, type ExportFormat } from './export.ts'
import { TICK_MS, usableDuration, observeClock, seenNext, mergeSeen } from './timer.ts'
import { HISTORY_KEY, SAVE_PERIOD_MS, parseHistory, newSalt, emptyDoc, recordFor, upsert, prune, normalizeHistory, saveSignature, summarize, projectIdOf, recordIdOf } from './history.ts'
import type { PaneSection } from './pane-model.ts'

const PANE = 'context-guardian'
const SERIES_CAP = 200

const contextAtom = atom({ plugin: 'context-guardian', key: 'context' } as const, null)
const seriesAtom = atom({ plugin: 'context-guardian', key: 'series' } as const, [])
const turnsAtom = atom({ plugin: 'context-guardian', key: 'turns' } as const, [])
const alertAtom = atom({ plugin: 'context-guardian', key: 'alert' } as const, NO_ALERTS)
const limitsAtom = atom({ plugin: 'context-guardian', key: 'rateLimits' } as const, [])
const costAtom = atom({ plugin: 'context-guardian', key: 'costUsd' } as const, null)
const compactionsAtom = atom({ plugin: 'context-guardian', key: 'compactions' } as const, [])
const hiddenAtom = atom({ plugin: 'context-guardian', key: 'hidden' } as const, false)
const autoCompactAtom = atom({ plugin: 'context-guardian', key: 'autoCompact' } as const, null)
const sectionAtom = atom({ plugin: 'context-guardian', key: 'section' } as const, 'overview')
const compositionAtom = atom({ plugin: 'context-guardian', key: 'composition' } as const, null)
// M5: observed counters and the budget alerts reached. Separate from alertAtom: the percent alerts never read or write these.
const budgetAtom = atom({ plugin: 'context-guardian', key: 'budget' } as const, null)
const budgetAlertsAtom = atom({ plugin: 'context-guardian', key: 'budgetAlerts' } as const, NO_BUDGET_ALERTS)
// Phase 4A: what /guardian setup read, for the configuration guide (session memory only).
const setupAtom = atom({ plugin: 'context-guardian', key: 'setup' } as const, null)
const sessionIdAtom = atom({ plugin: 'context-guardian', key: 'sessionId' } as const, null)
// Phase 5: what the pane's 1 s tick saw of the clock ({ since, at, back }; its write redraws the pane), what the pane knows about the saved
// history, Clear history's confirmation, the cleared conversation and the store-failure latch.
const clockSeenAtom = atom({ plugin: 'context-guardian', key: 'clockSeen' } as const, null)
const HISTORY_OFF: GuardianHistory = { status: 'off', summary: null, total: 0 }
const historyAtom = atom({ plugin: 'context-guardian', key: 'history' } as const, HISTORY_OFF)
const historyConfirmAtom = atom({ plugin: 'context-guardian', key: 'historyConfirm' } as const, false)
const historyClearedAtom = atom({ plugin: 'context-guardian', key: 'historyCleared' } as const, null)
const historyBrokenAtom = atom({ plugin: 'context-guardian', key: 'historyBroken' } as const, false)
// Phase 6: the outcome of the last export (counts only, never the exported text).
const historyExportAtom = atom({ plugin: 'context-guardian', key: 'historyExport' } as const, null)

// Phase 4B: the messages of the `language` option, set when the module loads. Claude Code reloads the module when an option changes
// (observed on 2.1.317/2.1.318), so a language change applies at once; nothing else is stored for it.
let LANG: Lang = 'en'
let M: Messages = EN
// Phase 5: the history options (set when the module loads; an option change reloads it), the project directory of this session (kept in
// memory only, to make the opaque project id), the two timers, the signature of the last save, and whether the store failed (no retry loop).
let HIST = { enabled: false, days: 30 }
let CWD: string | null = null
let clockTimer: { cancel: () => void } | null = null
let clockWanted = false
let saveTimer: { cancel: () => void } | null = null
let lastSaved = ''
let storeBroken = false
// Phase 5: conversations within one process. Verified live on 2.1.317/2.1.318: after /clear (and an in-process resume) Claude Code goes on
// under a new session id with a fresh $.state, raises no session.start, and the timers the earlier conversation started no longer fire.
// So: `epoch` counts the conversations this module has seen end; `conversationStart` is when the current one began (read at its session.end
// of the previous one; null for the conversation session.start began); the first turn of a new conversation adopts it once (its session id,
// the deferred save, the history read), and the pane clock is recreated for it.
let epoch = 0
let adoptedEpoch = 0
let clockEpoch = -1
let conversationStart: number | null = null
// Phase 5C: every store operation of the history (saves, the end-of-conversation save, Clear history) runs one after another in this queue,
// and Clear history bumps `generation` first, so a save that read the store before the clear never writes it back.
let historyQueue: Promise<unknown> = Promise.resolve()
// Phase 5B: the tick's latest observation, mirrored in module memory so turn.complete can compare with it without an extra engine call
// (restored from state at session.start after a reload).
let lastSeen: GuardianClockSeen | null = null
let generation = 0
function enqueue<T>(op: () => Promise<T>): Promise<T> {
  const run = historyQueue.then(op, op)
  historyQueue = run.catch(() => undefined)
  return run
}

const COLOR = { unknown: 'subtle', ok: 'success', warn: 'warning', critical: 'error' } as const

// The figures $.session.usage() and session.measure share.
type Measured = { context?: { tokens?: number; window?: number; percent?: number }; rateLimits?: ReadonlyArray<GuardianRateLimit>; cost?: { usd: number } }

// Sequence of threshold reads started by this module instance: a result is
// kept only if no newer read started meanwhile (see refreshAutoCompact).
let readSeq = 0

// One local read of the /context breakdown ('summary': estimated locally, no
// request sent). Never 'full', which calls the token-count API.
//  - The read is tied to the window it was started for; its result is dropped
//    if the window changed meanwhile or a newer read started (no stale writes).
//  - A failed or empty read keeps the last valid reading for the SAME window;
//    a reading for another window is never kept. A later successful read wins.
//  - The outcome is stored either way, so a failure is not retried every turn.
async function refreshAutoCompact($: EngineInterface, forWindow: number): Promise<GuardianAutoCompact | null> {
  const seq = ++readSeq
  let next: GuardianAutoCompact
  let comp: GuardianComposition | undefined
  try {
    const u = await $.session.usage({ breakdown: 'summary' })
    next = parseAutoCompact(u.context.breakdown, forWindow)
    comp = parseComposition(u.context.breakdown, forWindow, await $.clock.now())   // categories only: the same free local read, no extra request
  } catch {
    next = { state: 'unavailable', reason: 'breakdown could not be read', forWindow }
  }
  const current: GuardianAutoCompact | null = await read($, autoCompactAtom)
  if (seq !== readSeq) return current
  const ctx = await read($, contextAtom)
  if (ctx?.window !== forWindow) return current
  if (next.state === 'unavailable' && current?.state === 'on' && current.forWindow === forWindow) {
    next = { state: 'on', threshold: current.threshold, forWindow, ...(current.compactWindow !== undefined ? { compactWindow: current.compactWindow } : {}), ...(current.source !== undefined ? { source: current.source } : {}) }
  }
  const stored = next
  await update($, autoCompactAtom, () => stored)
  if (comp) { const c = comp; await update($, compositionAtom, () => c) }          // a failed or category-less read keeps the previous estimate
  return stored
}

// One alert check for every path (measurements, pane refresh).
async function checkAlerts($: EngineInterface, cfg: GuardianConfig, ctx: GuardianContext | null, ac: GuardianAutoCompact | null) {
  const memo: GuardianAlert = await read($, alertAtom)
  const { memo: next, alert } = evaluateAlert(memo, alertMeasures(ctx, ac, cfg), cfg)
  if (next.warned !== memo.warned || next.critical !== memo.critical || next.key !== memo.key) await update($, alertAtom, () => next)
  if (alert) $.ui.toast(alertText(alert, ctx, cfg, ac, M))
}

// M5. Evaluate the absolute-token and compaction-count alerts; at most one toast, whatever fired together.
// M7: a caller that has just written the budget passes it (`observed`; `update` resolves what it wrote) instead of having it read again, and
// 'read' asks for the context figure only when the context-token alert is armed. The alert flags are read only when evaluating could change
// them (budgetMayChange); otherwise evaluateBudget would return them unchanged and fire nothing.
async function checkBudget($: EngineInterface, cfg: GuardianConfig, bcfg: GuardianBudgetConfig, contextTokens: number | undefined | 'read', observed?: { budget: GuardianBudget | null }) {
  const b: GuardianBudget | null = observed ? observed.budget : await read($, budgetAtom)
  if (!budgetMayChange(bcfg, b)) return
  const tokens: number | undefined = contextTokens === 'read' ? (bcfg.contextTokens > 0 ? (await read($, contextAtom))?.tokens : undefined) : contextTokens
  const flags: GuardianBudgetAlerts = await read($, budgetAlertsAtom)
  const r = evaluateBudget(bcfg, flags, b, tokens)
  if (r.flags.context !== flags.context || r.flags.session !== flags.session || r.flags.compactions !== flags.compactions) await update($, budgetAlertsAtom, () => r.flags)
  if (r.fired.length) $.ui.toast(budgetToastText(r.fired, bcfg, b, tokens, cfg.handoffCommand, M))
}

// A new conversation (session start, /clear, resume): the observed counters start again; turn ids are kept (see resetBudget).
async function resetBudgetState($: EngineInterface) {
  const now = await $.clock.now()
  await update($, budgetAtom, (b: GuardianBudget | null) => resetBudget(b, now))
  await update($, budgetAlertsAtom, () => NO_BUDGET_ALERTS)
}

async function applyMeasure($: EngineInterface, cfg: GuardianConfig, m: Measured, contextMoved: boolean, mayReadThreshold: boolean, bcfg: GuardianBudgetConfig) {
  const now = await $.clock.now()
  if (m.context) {
    const ctx: GuardianContext = { at: now }
    if (typeof m.context.tokens === 'number') ctx.tokens = m.context.tokens
    if (typeof m.context.window === 'number') ctx.window = m.context.window
    if (typeof m.context.percent === 'number') ctx.percent = m.context.percent
    await update($, contextAtom, () => ctx)
    const pct = percentOf(ctx)
    if (contextMoved && pct !== undefined) await update($, seriesAtom, (s) => appendCapped(s, pct, SERIES_CAP))
    let ac: GuardianAutoCompact | null = await read($, autoCompactAtom)
    // Read the threshold once a response has reported the window, then again
    // only when the window differs from the reading's (model switch), after
    // /clear, or when a compaction marked the reading stale.
    if (mayReadThreshold && ctx.tokens !== undefined && ctx.window !== undefined &&
        (ac === null || ac.forWindow !== ctx.window || (ac.state === 'on' && ac.stale === true))) {
      ac = await refreshAutoCompact($, ctx.window)
    }
    await checkAlerts($, cfg, ctx, ac)
    try { await checkBudget($, cfg, bcfg, ctx.tokens) } catch { /* observe only */ }
  }
  if (m.rateLimits) { const limits = parseRateLimits(m.rateLimits); await update($, limitsAtom, () => limits) }          // validated and bounded before it is stored (M7-08)
  if (m.cost && typeof m.cost.usd === 'number') await update($, costAtom, () => m.cost!.usd)
}

async function prepareHandoff($: EngineInterface, cfg: GuardianConfig) {
  const cmd = cfg.handoffCommand
  if (!cmd) return
  const box = await $.prompt.read()
  if (box.text.trim() !== '') {
    $.ui.toast(M['reg.draftKept'](cmd))
    return
  }
  const r = await $.prompt.fill({ text: cmd, mode: 'replace' })
  if (!r.isFilled) $.ui.toast(M['reg.fillFailed'](r.refusal ?? '', cmd))
}

// `focus` and `closeOnEscape` are requests, not grants (refused while the prompt holds a draft): the pane then opens as before.
async function openPane($: EngineInterface, classic: boolean) {
  return $.ui.open(classic ? { id: PANE, title: M['reg.title'] } : { id: PANE, title: M['reg.title'], focus: true, closeOnEscape: true })
}

// Phase 4A: the two local reads behind the configuration guide. A failure is stored as "not readable" (the guide then says so); nothing is retried.
async function readSetup($: EngineInterface) {
  let rows: ReturnType<typeof optionRows> | null = null
  let commands: string[] | null = null
  try { rows = optionRows(await $.config.list()) } catch { rows = null }
  try { commands = (await $.command.list()).map((c) => c.name) } catch { commands = null }
  const next = { rows, commands }
  await update($, setupAtom, () => next)
}

// ---- Phase 5B: the pane clock ---------------------------------------------------------------------------------------------------
function stopClock() { try { clockTimer?.cancel() } catch { /* already gone */ } clockTimer = null }
function ensureClock($: EngineInterface) {
  if (clockTimer && clockEpoch === epoch) return
  stopClock()
  try { clockTimer = $.clock.every(TICK_MS, () => { void clockTick($).catch(() => stopClock()) }); clockEpoch = epoch } catch { clockTimer = null }
}
// One redraw a second, only while the pane is shown and its view shows the timer; otherwise the tick stops itself (a hidden or closed pane
// is not drawn, so a running tick would only cost). The next draw that shows the timer starts it again.
async function clockTick($: EngineInterface) {
  if (!clockWanted) { stopClock(); return }
  const shown = (await $.ui.panes()).some((p) => p.id === PANE && p.isShown && p.isPlaced)
  if (!shown) { clockWanted = false; stopClock(); return }
  // The tick also watches the clock between turns: the latest time seen and a sticky "moved back" (its write is what redraws the pane).
  const now = await $.clock.now()
  const stored: GuardianBudget | null = await read($, budgetAtom)
  // Before the first prompt after /clear the counters are not written yet: the same start the draw shows (module memory) is used.
  const b = stored ?? (conversationStart !== null && adoptedEpoch !== epoch ? emptyBudget(conversationStart) : null)
  if (!b) return
  const written: GuardianClockSeen | null = await update($, clockSeenAtom, (prev: GuardianClockSeen | null) => seenNext(prev, b, now))
  lastSeen = written
}

// ---- Phase 5C: history ---------------------------------------------------------------------------------------------------------------
function random(): number {
  try {
    const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } }).crypto
    if (c?.getRandomValues) { const a = new Uint32Array(1); c.getRandomValues(a); return (a[0] ?? 0) / 4294967296 }
  } catch { /* fall back */ }
  return Math.random()
}
const endOf = (reason: string): HistoryEnd => (reason === 'clear' ? 'clear' : reason === 'resume' ? 'resume' : reason === 'prompt_input_exit' || reason === 'logout' ? 'exit' : 'other')
type DocRead = ReturnType<typeof parseHistory> | { status: 'unreadable'; doc: null }
// A store failure (the host refuses a malformed store file on every call) marks the store broken for the session, in module memory and in
// its own state value, so neither an option change (a reload) nor history being turned off and on makes it try again before a restart.
async function markBroken($: EngineInterface) {
  storeBroken = true
  try { await update($, historyBrokenAtom, () => true) } catch { /* module memory still holds it */ }
}
// One store read; a failure marks the store broken.
async function readHistoryDoc($: EngineInterface): Promise<{ r: DocRead; total: number }> {
  if (storeBroken) return { r: { status: 'unreadable', doc: null }, total: 0 }
  try {
    const raw = await $.store.get(HISTORY_KEY)
    const r = parseHistory(raw)
    const recs = (raw as { records?: unknown } | null)?.records
    return { r, total: r.doc ? r.doc.records.length : Array.isArray(recs) ? recs.length : raw === undefined || raw === null ? 0 : 1 }
  } catch { await markBroken($); return { r: { status: 'unreadable', doc: null }, total: 0 } }
}
async function publishHistory($: EngineInterface, next: GuardianHistory) {
  await update($, historyAtom, () => next)
}
async function currentRecordId($: EngineInterface, doc: HistoryDoc): Promise<string | null> {
  const b: GuardianBudget | null = await read($, budgetAtom)
  if (!b) return null
  try { const id = await $.session.id(); return typeof id === 'string' && id !== '' ? recordIdOf(doc.salt, id, b.since) : null } catch { return null }
}
// Read the history for the pane: deferred after session.start while the option is on, and when the person opens /guardian history
// (`asked`: then it is read even with the option off, so what an earlier session saved can be seen and cleared).
// The summary shows what retention keeps (applied to the copy read, nothing is written here), so "last N days" never lists an expired record.
function loadHistory($: EngineInterface, asked: boolean): Promise<void> {
  return enqueue(() => loadHistoryNow($, asked))                       // every store call goes through the one queue (one failed call at most)
}
async function loadHistoryNow($: EngineInterface, asked: boolean) {
  if (!HIST.enabled && !asked) return
  await publishRead($, await readHistoryDoc($))
}
// What the History view shows for one read (also used by the export's own read, so `/guardian history export` reads the store once).
async function publishRead($: EngineInterface, { r, total }: { r: DocRead; total: number }) {
  // Said even with the option off, after a read the person asked for: why nothing earlier can be shown (the pane also says history is off).
  if (r.status === 'unreadable' || r.status === 'newer') { await publishHistory($, { status: r.status, summary: null, total: r.status === 'unreadable' ? 0 : total }); return }
  const doc = r.doc ?? null
  let now: number | undefined
  try { now = await $.clock.now() } catch { now = undefined }
  const currentId = doc ? await currentRecordId($, doc) : null
  const kept = doc && now !== undefined ? prune(doc, now, HIST.days, currentId ?? undefined).doc : doc
  const project = kept && CWD ? projectIdOf(kept.salt, CWD) : null
  const summary = summarize(kept, project, currentId)
  if (!HIST.enabled) { await publishHistory($, { status: 'off', summary, total }); return }     // read-only: what an earlier session saved
  const h: GuardianHistory = await read($, historyAtom)
  await publishHistory($, { status: h.status === 'cleared' && !doc ? 'cleared' : r.status === 'empty' ? 'empty' : r.status, summary, total, ...(r.status === 'repaired' ? { dropped: r.dropped } : {}), ...(h.lastSave !== undefined ? { lastSave: h.lastSave } : {}) })
}
// The deferred save: this conversation's record, replaced in place (never duplicated), then retention. Only while the option is on, only when
// a counter changed since the last save of this module (or at the end of the conversation), never twice for a conversation cleared here.
function saveHistory($: EngineInterface, end?: HistoryEnd, endingSessionId?: string): Promise<void> {
  return enqueue(() => saveHistoryNow($, end, endingSessionId))
}
async function saveHistoryNow($: EngineInterface, end?: HistoryEnd, endingSessionId?: string) {
  if (!HIST.enabled || storeBroken) return
  const gen = generation
  const b: GuardianBudget | null = mergeSeen(await read($, budgetAtom), await read($, clockSeenAtom))
  if (!b || b.turns <= 0) return
  const cleared: number | null = await read($, historyClearedAtom)
  if (cleared !== null && cleared === b.since) return
  const sig = saveSignature(b)
  if (!end && sig === lastSaved) return
  const { r, total } = await readHistoryDoc($)
  if (r.status === 'unreadable' || r.status === 'newer') { await publishHistory($, { status: r.status, summary: null, total }); return }
  const now = await $.clock.now()
  const sid = endingSessionId ?? (await $.session.id())
  const doc0 = r.doc ?? emptyDoc(newSalt(random))
  const rec = recordFor({ salt: doc0.salt, sessionId: typeof sid === 'string' ? sid : '', cwd: CWD ?? '', budget: b, now, ...(end ? { end } : {}) })
  if (!rec) return
  const { doc } = prune(upsert(doc0, rec), now, HIST.days, rec.id)
  if (gen !== generation) return                                       // Clear history was asked meanwhile: this read is out of date
  try { await $.store.set(HISTORY_KEY, doc) } catch { await markBroken($); await publishHistory($, { status: 'unreadable', summary: null, total: 0 }); return }
  lastSaved = sig
  // At the end of a conversation it is an earlier one for what follows, so it is no longer left out of the summary.
  await publishHistory($, { status: r.status === 'malformed' ? 'malformed' : r.status === 'repaired' ? 'repaired' : 'ok', summary: summarize(doc, rec.project, end ? null : rec.id), total: doc.records.length, ...(r.status === 'repaired' ? { dropped: r.dropped } : {}), ...(r.status === 'malformed' ? { replaced: true } : {}), lastSave: now })
}
// The deferred save (only while the option is on) and, off the hook's path, the first read of the history for the pane.
function startSaving($: EngineInterface) {
  if (!HIST.enabled) return
  try { saveTimer?.cancel() } catch { /* already gone */ }
  saveTimer = $.clock.every(SAVE_PERIOD_MS, () => { void saveHistory($).catch(() => { /* observe only */ }) })
  $.clock.after(1500, () => { void loadHistory($, false).catch(() => { /* observe only */ }) })
}
// The first turn of a conversation that began with /clear or a resume (no session.start): remember its session id (so a reload recognises
// it) and start its own deferred save. Once per conversation; the conversation session.start began was adopted there.
// Called by the first prompt (turn.start) or /guardian command of the conversation, so its start is in this session's state before the
// pane or a reload needs it.
async function adoptConversation($: EngineInterface) {
  if (adoptedEpoch === epoch) return
  adoptedEpoch = epoch
  try {
    const now = await $.clock.now()
    await update($, budgetAtom, (b: GuardianBudget | null) => (b ? withStart(b, now) : freshBudget(now)))
  } catch { /* the first turn creates it */ }
  try { const v = await $.session.id(); if (typeof v === 'string' && v !== '') { const id = v; await update($, sessionIdAtom, () => id) } } catch { /* the start-time rule applies */ }
  if (storeBroken) { try { await update($, historyBrokenAtom, () => true) } catch { /* module memory still holds it */ } }   // a fresh state after /clear
  startSaving($)
}
/** A budget for the current conversation when none exists yet in this session's state (the first turn after /clear or a resume). */
const freshBudget = (fallback: number): GuardianBudget => emptyBudget(conversationStart ?? fallback)
/** A start written as 0 by an earlier version's turn.start (no clock there) is replaced by the conversation's real start. */
const withStart = (b: GuardianBudget, fallback: number): GuardianBudget => (b.since > 0 ? b : { ...b, since: conversationStart ?? fallback })

// Clear history, after the confirmation: the one key is deleted (a new salt is made at the next save). This conversation is not saved again.
async function clearHistory($: EngineInterface) {
  generation++                                                         // a save already reading the store will not write it back
  await update($, historyConfirmAtom, () => false)
  // This conversation is never saved again, whether history is on or off now and whatever it is later in this conversation.
  const b: GuardianBudget | null = await read($, budgetAtom)
  const since = b?.since ?? conversationStart
  if (since !== null && since !== undefined) { const s = since; await update($, historyClearedAtom, () => s) }
  await enqueue(async () => {
    if (storeBroken) { $.ui.toast(M['reg.historyClearFailed']); return }
    try { await $.store.delete(HISTORY_KEY) } catch { await markBroken($); $.ui.toast(M['reg.historyClearFailed']); return }
    lastSaved = ''
    const cleared: GuardianHistory = HIST.enabled ? { status: 'cleared', summary: summarize(null, null, null), total: 0 } : { status: 'off', summary: null, total: 0 }
    await update($, historyAtom, () => cleared)
    // rc.3: the last export described records that no longer exist; drop its status line, but only once the delete succeeded
    // (on a failure above the records are still there and the export line stays true).
    await update($, historyExportAtom, () => null)
    $.ui.toast(M['reg.historyCleared'])
  })
}

// Phase 6: export this project's saved records to the clipboard, only when the person asks (Copy JSON / Copy CSV, or
// `/guardian history export json|csv`); never by itself. One store read through the same queue (so the store-failure latch is checked first
// and a running save finishes before it), the History view's validation and retention, then one $.ui.copy. Nothing is written to the
// store or to a file, and nothing is sent anywhere; the transcript and the state get the outcome (counts), never the exported text.
function exportHistory($: EngineInterface, format: ExportFormat, surface?: RenderSurface): Promise<GuardianHistoryExport> {
  return enqueue(() => exportHistoryNow($, format, surface))
}
async function exportHistoryNow($: EngineInterface, format: ExportFormat, surface?: RenderSurface): Promise<GuardianHistoryExport> {
  const done = async (x: GuardianHistoryExport) => { await update($, historyExportAtom, () => x); return x }
  const base = { format, count: 0, chars: 0, skipped: 0 }
  const read1 = await readHistoryDoc($)
  const { r } = read1
  await publishRead($, read1)                                          // the History view shows what this one read found
  if (r.status === 'unreadable' || r.status === 'newer' || r.status === 'malformed') return done({ ...base, status: r.status })
  const skipped = r.status === 'repaired' ? r.dropped : 0
  if (!r.doc || !CWD) return done({ ...base, skipped, status: 'nothing' })
  let now: number
  try { now = await $.clock.now() } catch { return done({ ...base, skipped, status: 'failed', reason: 'error' }) }
  const currentId = await currentRecordId($, r.doc)
  const kept = prune(r.doc, now, HIST.days, currentId ?? undefined).doc
  const project = projectIdOf(kept.salt, CWD)
  const out = buildExport(format, { doc: kept, project, now, days: HIST.days, skipped, otherProjects: kept.records.filter((x) => x.project !== project).length })
  if (out.count === 0) return done({ ...base, skipped, status: 'nothing' })
  let res: Awaited<ReturnType<EngineInterface['ui']['copy']>>
  try { res = await $.ui.copy(surface ? { text: out.text, surface } : { text: out.text }) } catch { return done({ ...base, count: out.count, skipped, status: 'failed', reason: 'error' }) }
  if (!res.isCopied) return done({ ...base, count: out.count, skipped, status: 'failed', reason: res.reason })
  return done({ format, status: 'copied', count: out.count, chars: out.text.length, skipped })
}

async function resetSession($: EngineInterface) {
  await update($, contextAtom, () => null)
  await update($, seriesAtom, () => [])
  await update($, turnsAtom, () => [])
  await update($, alertAtom, () => NO_ALERTS)
  await update($, limitsAtom, () => [])
  await update($, costAtom, () => null)
  await update($, compactionsAtom, () => [])
  await update($, autoCompactAtom, () => null)
  await update($, compositionAtom, () => null)
  await update($, setupAtom, () => null)
  await update($, historyConfirmAtom, () => false)
  await update($, historyExportAtom, () => null)
  await resetBudgetState($)
}


export const register: Register = (on, options) => {
  const { config: cfg, warnings } = normalizeConfig(options as Record<string, unknown>)
  const layout = bandLayoutOf(options as Record<string, unknown>)
  const classicPane = paneLayoutOf(options as Record<string, unknown>) === 'classic'
  const { config: bcfg, warnings: bwarnings } = normalizeBudget(options as Record<string, unknown>)
  warnings.push(...bwarnings)
  LANG = langOf(options as Record<string, unknown>)
  M = messagesFor(LANG)
  const hcfg = normalizeHistory(options as Record<string, unknown>)
  HIST = { enabled: hcfg.enabled, days: hcfg.days }
  warnings.push(...hcfg.warnings)
  const paneWarnings: readonly string[] = [...warnings]          // Phase 3: the start-up notice's warnings, kept for the pane's diagnostics

  on('session.start', async ($, e, next) => {
    CWD = typeof e.cwd === 'string' && e.cwd !== '' ? e.cwd : null
    try {
      await $.command.register({ name: 'guardian', description: M['reg.commandDescription'] })
    } catch { /* commands unavailable on this host: the band still works */ }
    let u: (Measured & { startedAt?: unknown }) | undefined
    try { u = await $.session.usage() } catch { /* no figures yet: the band shows "ctx —" */ }
    // Phase 4: Claude Code reloads this module when one of its options changes (/config or $.config.set; observed on 2.1.317/2.1.318) and
    // runs session.start again, with no flag saying so. The observed counters are kept when this is provably the same session:
    //  - the session id equals the one the counters were started under (the primary signal); a different id is a new session;
    //  - without an id, the counters began at or after the session's own start (usage.startedAt); a later start is a new session;
    //  - with neither, existing counters are kept: a new process has none, and a new conversation in the same process goes through
    //    session.end (clear, resume), which resets them. Nothing is persisted across processes or sessions.
    try {
      let id: string | null = null
      try { const v = await $.session.id(); id = typeof v === 'string' && v !== '' ? v : null } catch { id = null }
      const b: GuardianBudget | null = await read($, budgetAtom)
      const prevId: string | null = await read($, sessionIdAtom)
      const startedAt = typeof u?.startedAt === 'number' && Number.isFinite(u.startedAt) ? u.startedAt : undefined
      const sameSession = b !== null && (
        id !== null && prevId !== null ? id === prevId
        : startedAt !== undefined ? b.since >= startedAt
        : true)
      if (!sameSession) await resetBudgetState($)
      if (id !== prevId) { const nextId = id; await update($, sessionIdAtom, () => nextId) }
    } catch { /* counters start empty */ }
    try {
      if (u) await applyMeasure($, cfg, u, true, false, bcfg) // threshold is read after the first response, not at start
    } catch { /* no figures yet: the band shows "ctx —" */ }
    if (warnings.length) $.ui.toast(M['reg.configToast'](warnings.map((w) => localizeWarning(w, M)).join('; ')))
    // Phase 5. A reload (an option change, or a new version of the module) cancels this module's timers; they are started again here.
    try {
      const h: GuardianHistory = await read($, historyAtom)
      storeBroken = (await read($, historyBrokenAtom)) === true          // restored from state before anything is scheduled: a reload keeps it
      lastSeen = await read($, clockSeenAtom)
      if (!HIST.enabled) {
        if (h.status !== 'off') await update($, historyAtom, () => ({ ...HISTORY_OFF, total: h.total }))
      } else startSaving($)                                                // off the start-up path: the first read is deferred
      adoptedEpoch = epoch
    } catch { /* history unavailable: the band and the pane still work */ }
    try {
      if ((await $.ui.panes()).some((p) => p.id === PANE && p.isShown && p.isPlaced)) { clockWanted = true; ensureClock($) }   // a pane kept open across a reload
    } catch { /* no pane list on this host */ }
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    try { await applyMeasure($, cfg, e, e.changed.includes('context'), true, bcfg) } catch { /* observe only */ }
    return next(e)
  })

  // M5: remember main-thread turns that have started, so one that completes after a reset is recognised as stale.
  on('turn.start', async ($, e, next) => {
    if (!e.agentId && adoptedEpoch !== epoch) { try { await adoptConversation($) } catch { /* observe only */ } }     // Phase 5: once per conversation
    if (!e.agentId) { try { await update($, budgetAtom, (b: GuardianBudget | null) => noteTurnStart(b ?? freshBudget(0), (e as { turnId?: unknown }).turnId)) } catch { /* observe only */ } }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId) return result // subagent turns are not the main window
    try {
      const usage = toUsage((e.usage ?? result?.usage) as Record<string, unknown> | undefined)
      const at = await $.clock.now()
      // M7: the history row and the observed totals are independent atoms, so they are written together instead of one after the other. The turn
      // number comes from the history itself (see nextTurnNumber), so no separate counter is read and written. Both writes finish before any
      // failure is raised, and a failure of either still skips the alert check (observe only), as before.
      const [rowDone, budgetDone] = await Promise.allSettled([
        update($, turnsAtom, (list: GuardianTurn[]) => appendCapped(list, { n: nextTurnNumber(list), at, durationMs: e.durationMs, aborted: e.isAborted, ...(usage ? { usage } : {}) } as GuardianTurn, cfg.historyTurns)),
        // M5: observed totals, de-duplicated by the documented turnId; the alert check never blocks the turn.
        // Phase 5B: the turn's reported length goes into Active (turns) in the same update (no extra engine call, no store write here).
        update($, budgetAtom, (b: GuardianBudget | null) => addTurn(observeClock(mergeSeen(withStart(b ?? freshBudget(at), at - (usableDuration(e.durationMs) ?? 0)), lastSeen) as GuardianBudget, at), (e as { turnId?: unknown }).turnId, usage, { durationMs: e.durationMs }).budget),
      ])
      if (rowDone.status === 'rejected') throw rowDone.reason
      if (budgetDone.status === 'rejected') throw budgetDone.reason
      const written: GuardianBudget | null = budgetDone.value
      await checkBudget($, cfg, bcfg, 'read', { budget: written })
      if (adoptedEpoch !== epoch) await adoptConversation($)            // Phase 5: once, on the first turn after /clear or a resume
    } catch { /* observe only */ }
    return result
  })

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId || e.trigger === 'precompute' || !result || result.skip !== undefined) return result
    try {
      const c: GuardianCompaction = { at: await $.clock.now(), trigger: e.trigger }
      if (typeof result.tokensBefore === 'number') c.before = result.tokensBefore
      if (typeof result.tokensAfter === 'number') c.after = result.tokensAfter
      await update($, compactionsAtom, (list) => appendCapped(list, c, 20))
      // M5: the observed count (what this handler accepted; nothing inferred), then the alert.
      const written: GuardianBudget | null = await update($, budgetAtom, (b: GuardianBudget | null) => addCompaction(withStart(b ?? freshBudget(c.at), c.at), { at: c.at, trigger: c.trigger, ...(c.before !== undefined ? { before: c.before } : {}), ...(c.after !== undefined ? { after: c.after } : {}) }).budget)
      await checkBudget($, cfg, bcfg, 'read', { budget: written })
      // Re-read on the next measurement, keeping the last valid reading meanwhile.
      await update($, autoCompactAtom, (ac) => (ac?.state === 'on' ? { ...ac, stale: true } : null))
    } catch { /* observe only */ }
    return result
  })

  // /clear ends the conversation without a new session.start: start over.
  on('session.end', async ($, e, next) => {
    // Phase 5C: the ending conversation's last save (one store read and one write, inside session.end's bound), before anything is reset.
    if (HIST.enabled) { try { await saveHistory($, endOf(e.reason), e.sessionId) } catch { /* observe only */ } }
    if (e.reason === 'clear' || e.reason === 'resume') {
      lastSaved = ''; epoch++
      try { conversationStart = await $.clock.now() } catch { conversationStart = null }
    }
    if (e.reason === 'clear') { try { await resetSession($) } catch { /* nothing to keep */ } }
    else if (e.reason === 'resume') { try { await resetBudgetState($) } catch { /* nothing to keep */ } }   // another conversation takes the process over: the observed counters start again
    return next(e)
  })

  // Phase 5B: a closed pane is not drawn, so its clock stops.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) { clockWanted = false; stopClock() }
    return next(e)
  })

  on('command.run', { command: 'guardian' }, async ($, e) => {
    if (adoptedEpoch !== epoch) { try { await adoptConversation($) } catch { /* observe only */ } }     // Phase 5: a /guardian before the first prompt
    const args = String((e as { args?: unknown }).args ?? '').trim().split(/\s+/)
    // `/guardian tokens` opens that section; `/guardian history clear` (also `borrar`) opens History asking to clear it.
    const wanted = args.length > 1 && parseSection(args[0]) === 'history' ? 'history' : parseSection((e as { args?: unknown }).args)
    if (wanted) await update($, sectionAtom, () => wanted)
    let exported: GuardianHistoryExport | null = null
    if (wanted === 'history') {
      const clear = args.length > 1 && /^(clear|borrar|delete)$/i.test(args[1] ?? '')
      await update($, historyConfirmAtom, () => clear)
      // Phase 6: `/guardian history export [json|csv]` (also `exportar`): the person's own command is the explicit request. Its one store
      // read also refreshes the History view, so the command reads the store once, as opening the view does.
      const format = args.length > 1 ? parseExportArgs(args.slice(1)) : null
      if (!format) { try { await loadHistory($, true) } catch { /* the view says what is known */ } }
      if (format) { try { exported = await exportHistory($, format) } catch { exported = { status: 'failed', format, count: 0, chars: 0, skipped: 0, reason: 'error' } } }
    } else if (wanted) await update($, historyConfirmAtom, () => false)
    // Phase 4A: the configuration guide reads this plugin's /config rows and the session's commands. Both are local reads (no request);
    // nothing is ever written: $.config.set is not called and /config is not run (writes would change the user settings of every project).
    if (wanted === 'setup') await readSetup($)
    const ctx = await read($, contextAtom)
    if (ctx?.window !== undefined && ctx.tokens !== undefined) await checkAlerts($, cfg, ctx, await refreshAutoCompact($, ctx.window))
    const r = await openPane($, classicPane)
    const opened = r.isPlaced ? M['reg.paneOpened'] : M['reg.paneNotShown'](String(r.reason))
    return { text: exported ? `${M['hist.exportOutcome'](exported.status, exported.format, exported.count, exported.chars, exported.skipped, exported.reason)} ${opened}` : opened }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!cfg.showBand || e.props.hasSurvey || (await read($, hiddenAtom))) return next(e)
    const ctx = await read($, contextAtom)
    const turns = await read($, turnsAtom)
    const ac = await read($, autoCompactAtom)
    const view = bandView({ ctx, last: turns[turns.length - 1], ac, cfg, columns: e.props.bodyColumns, layout, hotkeyCells: hotkeyCellsFor(e.surface), handoffNudge: (await read($, budgetAlertsAtom)).context, m: M })
    return renderBand($.ui.resolve(e), view, {
      handoff: () => { void prepareHandoff($, cfg) },
      details: () => { void openPane($, classicPane) },
      hide: () => { void update($, hiddenAtom, () => true) },
    })
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const ctx = await read($, contextAtom)
    const turns = await read($, turnsAtom)
    const series = await read($, seriesAtom)
    const limits = await read($, limitsAtom)
    const cost = await read($, costAtom)
    const compactions = await read($, compactionsAtom)
    const hidden = await read($, hiddenAtom)
    const ac = await read($, autoCompactAtom)
    const section = (await read($, sectionAtom)) as PaneSection
    if (!classicPane || section === 'setup' || section === 'history') {     // the configuration guide and History are shown in either layout
      const composition = await read($, compositionAtom)
      const stored: GuardianBudget | null = await read($, budgetAtom)
      const seen: GuardianClockSeen | null = await read($, clockSeenAtom)
      // Phase 5: between /clear (or a resume) and the conversation's first prompt or command its counters are not written yet; the timer shows
      // its start from module memory (display only: a draw writes nothing).
      const budget = mergeSeen(stored ?? (conversationStart !== null && adoptedEpoch !== epoch ? emptyBudget(conversationStart) : null), seen)
      const budgetAlerts = await read($, budgetAlertsAtom)
      const setup = section === 'setup' ? await read($, setupAtom) : null
      // Phase 5: what the tick saw is read (so its writes redraw this pane); the time itself is read here, once per draw.
      const history: GuardianHistory = await read($, historyAtom)
      const historyConfirm: boolean = await read($, historyConfirmAtom)
      const historyExport: GuardianHistoryExport | null = section === 'history' ? await read($, historyExportAtom) : null
      let now: number | undefined
      try { now = await $.clock.now() } catch { now = undefined }
      const view = paneView({
        ctx, turns, series, limits, cost, compactions, hidden, ac, cfg, section, composition, plain: layout === 'minimal',
        budget, budgetAlerts, budgetCfg: bcfg, configWarnings: paneWarnings, lang: LANG, setup,
        ...(now !== undefined ? { now } : {}), history, historyConfirm, historyExport, historyDays: HIST.days, historyEnabled: HIST.enabled,
        columns: e.props.bodyColumns, rows: e.props.scroll?.bodyRows ?? e.viewport?.rows,
      })
      clockWanted = view.clock
      if (view.clock) ensureClock($)
      else stopClock()
      return renderPane($.ui.resolve(e), view, {
        press: (id, surface) => {
          if (id === 'handoff') void prepareHandoff($, cfg)
          else if (id === 'help') void update($, sectionAtom, () => 'help')
          else if (id === 'back' || id === 'cancel') { void update($, historyConfirmAtom, () => false); void update($, sectionAtom, () => 'overview') }
          else if (id === 'history-clear') void update($, historyConfirmAtom, () => true)
          else if (id === 'history-keep') void update($, historyConfirmAtom, () => false)
          else if (id === 'history-delete') void clearHistory($).catch(() => { /* the toast says it failed */ })
          else if (id === 'history-json' || id === 'history-csv') void exportHistory($, id === 'history-csv' ? 'csv' : 'json', surface).catch(() => { /* the view says what is known */ })
          else void update($, hiddenAtom, () => false)
        },
        section: (id) => {
          void update($, historyConfirmAtom, () => false)
          void update($, sectionAtom, () => id)
          if (id === 'history') void loadHistory($, true).catch(() => { /* the view says what is known */ })
        },
      })
    }
    clockWanted = false
    stopClock()
    const m = bandModel(ctx, turns[turns.length - 1], cfg, ac, M)
    const width = Math.max(20, (e.props.bodyColumns ?? 60) - 12)
    const room = Math.max(3, (e.viewport?.rows ?? 30) - 14)
    return (
      <Box flexDirection="column">
        <Text color={COLOR[m.ctxLevel]} bold>
          {m.label}{ctx?.tokens !== undefined && ctx?.window !== undefined ? M['classic.tokens'](formatTokens(ctx.tokens), formatTokens(ctx.window)) : ''}
        </Text>
        <Text>{autoCompactLine(ctx, ac, M)}</Text>
        <Text dimColor>{M['classic.thresholds'](cfg.warnPercent, cfg.criticalPercent, m.basis === 'auto-compact')}</Text>
        <Text>{series.length ? M['classic.trend'](sparkline(series.slice(-width))) : M['classic.noTrend']}</Text>
        {limits.length > 0
          ? limits.map((l) => <Text>{M['classic.limit'](limitLabel(l.kind, M), l.percentUsed, l.resetsAt ? formatReset(l.resetsAt) ?? '' : '')}</Text>)
          : <Text dimColor>{M['classic.noLimits']}</Text>}
        {cost !== null && <Text dimColor>{M['classic.cost'](cost.toFixed(2))}</Text>}
        {compactions.length > 0 && <Text dimColor>{compactionLine(compactions, M)}</Text>}
        {compactions.some((c) => c.before !== undefined) && <Text dimColor>({M['core.compactionNote']})</Text>}
        <Text bold>{tableHeader(M)}</Text>
        {turns.length === 0 && <Text dimColor>{M['classic.noTurns']}</Text>}
        {turns.slice(-room).map((t) => <Text>{turnRow(t, M)}</Text>)}
        <Text dimColor>{M['turns.legend']}</Text>
        <Box flexDirection="row" gap={1}>
          {cfg.handoffCommand !== '' && <Button key="pane-handoff" label={M['pane.prepareHandoff']} onPress={() => prepareHandoff($, cfg)} />}
          {hidden && cfg.showBand && <Button key="show-band" label={M['pane.showBand']} onPress={() => update($, hiddenAtom, () => false)} />}
        </Box>
      </Box>
    )
  })
}

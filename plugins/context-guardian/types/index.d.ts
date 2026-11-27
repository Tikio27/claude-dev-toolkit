// Context Guardian's $.state contract. Session values: none of it holds prompt or response text.
// Since vNext Phase 5 one thing is written to $.store, and only while the `history_enabled` option is on: HistoryDoc (below),
// technical figures per conversation, under opaque identifiers. Nothing else here is ever persisted.

export type GuardianConfig = {
  warnPercent: number
  criticalPercent: number
  showBand: boolean
  historyTurns: number
  handoffCommand: string
  /** What the 60/80 alerts measure against: the auto-compact threshold when Claude Code reports a valid one, or always the model window. */
  alertBasis: 'auto-compact' | 'window'
}

/**
 * Claude Code's auto-compaction trigger, as its local /context breakdown
 * reports it (configuration, not an estimate). `forWindow` is the model
 * window it was read for, so a model switch triggers one re-read.
 */
export type GuardianAutoCompact =
  | { state: 'on'; threshold: number; compactWindow?: number; source?: string; forWindow?: number; stale?: boolean }
  | { state: 'off'; source?: string; forWindow?: number }
  | { state: 'unavailable'; reason: string; forWindow?: number }

/** The live window as Claude Code reported it on the last measurement. */
export type GuardianContext = { tokens?: number; window?: number; percent?: number; at: number }

/** A turn's token counts, only those the API reported. */
export type GuardianUsage = { input: number; output: number; cacheRead?: number; cacheWrite?: number; model?: string }

export type GuardianTurn = { n: number; at: number; durationMs: number; aborted: boolean; usage?: GuardianUsage }

/** Fired-alert flags; `key` names the measure that fired them (see evaluateAlert). */
export type GuardianAlert = { warned: boolean; critical: boolean; key?: string }

export type GuardianRateLimit = { kind: string; percentUsed: number; resetsAt?: string }

export type GuardianCompaction = { at: number; trigger: string; before?: number; after?: number }

/** One estimated category of the context (label, estimated tokens, kind). Never a path or a tool name. */
export type GuardianCompositionRow = { name: string; tokens: number; kind: 'used' | 'free' | 'buffer' | 'deferred' }

/** The categories Claude Code's local summary breakdown reported; an estimate, read at the same times as the auto-compact threshold. */
export type GuardianComposition = { at: number; forWindow?: number; rows: GuardianCompositionRow[] }

/** Absolute-token and compaction-count alert thresholds (M5). 0 turns a mechanism off. Independent of the percent thresholds. */
export type GuardianBudgetConfig = {
  /** Alert when the current context (last measured) reaches this many tokens. */
  contextTokens: number
  /** Alert when the observed fresh tokens (input + cache write + output, cache reads excluded) reach this. */
  sessionTokens: number
  /** Alert when this many compactions have been observed. */
  compactions: number
}

/**
 * What Context Guardian has OBSERVED since it started in this process or since the last reset (/clear, resume).
 * It is not a complete history of the conversation, and the sums are not billing figures.
 */
export type GuardianBudget = {
  since: number
  /** Main-thread turns counted (including those without usage). */
  turns: number
  /** Counted turns that reported no usage (interrupts, errors). */
  missing: number
  /** Counted turns that carried no usable turnId, so could not be de-duplicated. */
  noId: number
  input: number
  cacheWrite: number
  output: number
  /** Kept apart: never part of the fresh total or of any alert. */
  cacheRead: number
  /** Most recent turn ids (bounded), kept across a reset so a stale event is ignored. */
  ids: string[]
  /** Main-thread turns heard starting and not yet completed (bounded); they become stale ids at a reset. */
  started: string[]
  compactions: { total: number; manual: number; auto: number; other: number }
  /** The last counted compaction, for the duplicate check. */
  lastCompaction?: { at: number; trigger: string; before?: number; after?: number }
  /** Phase 5: Active (turns), the sum of the reported wall-clock lengths of the counted turns, in ms. Absent in a budget written before Phase 5. */
  activeMs?: number
  /** Phase 5: counted turns whose reported length was missing or implausible (not added to activeMs). */
  untimed?: number
  /** Phase 5: the latest engine time seen with a turn (to recognise a clock that moved back), and whether it ever did in this conversation. */
  lastAt?: number
  clockBack?: boolean
}

/** Phase 5B: what the pane clock saw (see PluginState.clockSeen). */
export type GuardianClockSeen = { since: number; at: number; back: boolean }

/** Phase 5C: how one conversation ended, when it did (`exit` covers /exit, Ctrl+C, Ctrl+D, logout). */
export type HistoryEnd = 'clear' | 'resume' | 'exit' | 'other'
/** One saved conversation: technical figures and metadata only. `id` and `project` are salted SHA-256 prefixes, never a raw id or path. */
export type HistoryRecord = {
  id: string; project: string; startedAt: number; savedAt: number
  elapsedMs: number; activeMs: number; turns: number
  input: number; cacheWrite: number; output: number; cacheRead: number; compactions: number
  end?: HistoryEnd
}
/** What the store holds under its one key: a schema version, the salt of the identifiers, the records. */
export type HistoryDoc = { v: 1; salt: string; records: HistoryRecord[] }
/** Totals of this project's earlier conversations, for the pane. */
export type HistorySummary = {
  count: number; elapsedMs: number; activeMs: number; turns: number; fresh: number; compactions: number
  recent: HistoryRecord[]; otherProjects: number; oldest?: number
}
/**
 * What the pane knows about the history (session memory; refreshed when it is read or saved).
 * off: the option is off (nothing read or written) · ok · empty · repaired (bad records dropped) · newer (a later schema: left untouched)
 * · malformed (not a readable history: the next save starts again) · unreadable (the store itself failed: nothing is written until restart)
 * · cleared (deleted by Clear history in this window; the conversation itself is marked in `historyCleared`).
 */
export type GuardianHistory = {
  status: 'off' | 'ok' | 'empty' | 'repaired' | 'newer' | 'malformed' | 'unreadable' | 'cleared'
  summary: HistorySummary | null
  /** All records in the store (every project), for Clear history's confirmation. */
  total: number
  dropped?: number
  lastSave?: number
  /** With `malformed`: true once a save has replaced the unreadable value (until then it is replaced at the next save). */
  replaced?: boolean
}

/**
 * Phase 6: the outcome of the last history export of this session (shown in the History view; never the exported text).
 * copied: put on the clipboard · nothing: no saved record of this project · unreadable / newer / malformed: the history cannot be exported
 * · failed: the clipboard did not take it (`reason`: the host's no-surface, no-clipboard, refused or unanswered (added by Claude Code 2.1.332), or error when the call failed).
 */
export type GuardianHistoryExport = {
  status: 'copied' | 'nothing' | 'unreadable' | 'newer' | 'malformed' | 'failed'
  format: 'json' | 'csv'
  count: number
  chars: number
  skipped: number
  reason?: 'no-surface' | 'no-clipboard' | 'refused' | 'unanswered' | 'error'
}

/** Which budget alerts have fired (reached) and not been re-armed. */
export type GuardianBudgetAlerts = { context: boolean; session: boolean; compactions: boolean }

/** One /config row of this plugin as the configuration guide uses it. */
export type GuardianSetupRow = { key: string; field: string; value: string | number | boolean; isLocked: boolean }
export type GuardianSetup = { rows: GuardianSetupRow[] | null; commands: string[] | null }

declare module 'claude-code' {
  interface PluginState {
    'context-guardian': {
      context: GuardianContext | null
      series: Array<number | null>
      turns: GuardianTurn[]
      turnCount: number
      alert: GuardianAlert
      rateLimits: GuardianRateLimit[]
      costUsd: number | null
      compactions: GuardianCompaction[]
      hidden: boolean
      autoCompact: GuardianAutoCompact | null
      /** Which dashboard section the pane shows when space is limited (an enum, never text). */
      section: 'overview' | 'tokens' | 'composition' | 'limits' | 'compaction' | 'help' | 'setup' | 'history'
      composition: GuardianComposition | null
      /** Observed counters (M5); null until something is observed. */
      budget: GuardianBudget | null
      budgetAlerts: GuardianBudgetAlerts
      /** Phase 4A: what /guardian setup read (session memory only; never written anywhere). rows null when the read failed. */
      setup: GuardianSetup | null
      /** Phase 4: the session id the observed counters belong to (to recognise a module reload of the same session). */
      sessionId: string | null
      /** Phase 5B: written by the pane's 1 s tick (the write redraws the pane): the conversation it belongs to (its counter start), the latest
       *  engine time seen, and whether the clock was seen moving back. Only times, no content. */
      clockSeen: GuardianClockSeen | null
      /** Phase 5C: what the pane knows about the saved history. */
      history: GuardianHistory
      /** Phase 5C: Clear history is waiting for its confirmation. */
      historyConfirm: boolean
      /** Phase 5C: the observed-counter start of the conversation whose history was cleared here; it is never saved again (kept whatever the option). */
      historyCleared: number | null
      /** Phase 5C: the store failed in this session (a malformed file is refused on every call): no store call until Claude Code restarts,
       *  whatever the option and across module reloads. */
      historyBroken: boolean
      /** Phase 6: the outcome of the last export (counts and the format only, never the exported text). */
      historyExport: GuardianHistoryExport | null
    }
  }
}

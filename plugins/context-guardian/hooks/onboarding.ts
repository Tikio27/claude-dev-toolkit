// Onboarding: recommended settings, as a preview (vNext Phase 4A). Pure: no engine calls, no I/O.
//
// Input is what Claude Code reports through two local reads made by `/guardian setup` (no request): the `/config` rows of this plugin
// ($.config.list) and the session's commands ($.command.list). Output is, for every option, its current value, the recommended value and why,
// and the scope a change would have. Rules are deterministic and conservative: a change is proposed only when the current value is invalid
// or does not work in this setup; a valid value that merely differs from the default is kept.
//
// Scope, as verified on 2.1.317/2.1.318 (isolated configuration): $.config.set and the /config menu write the USER settings file
// (pluginConfigs["<plugin>"].options), which applies to every project; project settings are not read for plugin options; a managed value is
// locked. There is no scoped (per-project) write. So this module never writes: the preview says what to change and where, and the person
// changes it in /config. Rows report the value with the default filled in, so "not set" cannot be told apart from "set to the default".
import { DEFAULTS, normalizeConfig } from './core.ts'
import { BUDGET_DEFAULTS, normalizeBudget } from './budget.ts'
import { DEFAULT_RETENTION_DAYS, normalizeHistory } from './history.ts'
import type { GuardianAutoCompact } from '../types/index.d.ts'

export type OptionValue = string | number | boolean
/** The manifest defaults (a test checks them against plugin.json). */
export const OPTION_DEFAULTS: Readonly<Record<string, OptionValue>> = {
  warn_percent: DEFAULTS.warnPercent, critical_percent: DEFAULTS.criticalPercent, show_band: DEFAULTS.showBand, history_turns: DEFAULTS.historyTurns,
  handoff_command: DEFAULTS.handoffCommand, band_layout: 'auto', pane_layout: 'auto', alert_basis: DEFAULTS.alertBasis,
  alert_context_tokens: BUDGET_DEFAULTS.contextTokens, alert_session_tokens: BUDGET_DEFAULTS.sessionTokens, alert_compactions: BUDGET_DEFAULTS.compactions,
  language: 'en', history_enabled: false, history_days: DEFAULT_RETENTION_DAYS,
}

/** The part of a /config row this module uses. `field` is the option name without the plugin prefix. */
export type OptionRow = { key: string; field: string; value: OptionValue; isLocked: boolean }
export type RowStatus = 'default' | 'custom' | 'problem' | 'locked'
export type ScopeKind = 'user' | 'locked'
export type OptionReview = {
  /** The /config row key as Claude Code names it (e.g. context-guardian.warn_percent). */
  key: string
  field: string; current: OptionValue; recommended: OptionValue; status: RowStatus; scope: ScopeKind
  /** Why a change is proposed (`problem`) or why the value is kept; a stable code the messages explain. */
  reason?: ReasonCode
}
export type ReasonCode = 'threshold-pair' | 'handoff-invalid' | 'handoff-missing' | 'basis-ac-off' | 'rejected'
/** A problem no editable option can fix (managed values in conflict). */
export type SetupConflict = { code: 'locked-pair'; warn: OptionValue; critical: OptionValue }
export type SetupInput = {
  /** Rows of this plugin from $.config.list, or null when the read failed or was not made. */
  rows: readonly OptionRow[] | null
  /** Names of the session's commands (without the slash), or null when unknown. */
  commands: readonly string[] | null
  ac: GuardianAutoCompact | null
}
/** `lockedProblems`: managed rows with a problem (their own reason kept); like `conflicts`, nothing here can fix them, and they are never called valid. */
export type SetupPlan = { reviews: OptionReview[]; changes: OptionReview[]; locked: OptionReview[]; lockedProblems: OptionReview[]; conflicts: SetupConflict[]; readable: boolean }

const PREFIX = /^context-guardian\./
/** /config rows of this plugin, keyed by field; other plugins' and the panel's rows are ignored. */
export function optionRows(rows: ReadonlyArray<{ key: string; value: unknown; isLocked?: boolean }>): OptionRow[] {
  const out: OptionRow[] = []
  for (const r of rows) {
    if (!PREFIX.test(r.key)) continue
    const v = r.value
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue
    out.push({ key: r.key, field: r.key.replace(PREFIX, ''), value: v, isLocked: r.isLocked === true })
  }
  return out
}

const commandOf = (cmd: string): string => cmd.trim().replace(/^\//, '').split(/\s/)[0] ?? ''

export function setupPlan(i: SetupInput): SetupPlan {
  if (!i.rows) return { reviews: [], changes: [], locked: [], lockedProblems: [], conflicts: [], readable: false }
  const byField = new Map(i.rows.map((r) => [r.field, r]))
  const value = (f: string): OptionValue => byField.get(f)?.value ?? OPTION_DEFAULTS[f]!
  const proposed = new Map<string, { to: OptionValue; reason: ReasonCode }>()

  const locked = (f: string) => byField.get(f)?.isLocked === true
  const conflicts: SetupConflict[] = []
  // 0. A value Context Guardian itself rejects at load (its own rules are stricter than the manifest's range: whole numbers, token alerts of
  //    at least 1,000) runs as the default; recommending the default changes nothing that runs and removes the start-up notice.
  for (const f of ['history_turns', 'alert_context_tokens', 'alert_session_tokens', 'alert_compactions', 'warn_percent', 'critical_percent', 'history_days']) {
    if (!byField.has(f)) continue
    const one = { [f]: value(f) }
    // For the two percents only their own range counts here: alone, either would be compared with the other's default (their order is rule 1).
    const w = [...normalizeConfig(one).warnings, ...normalizeBudget(one).warnings, ...normalizeHistory(one).warnings].filter((x) => !/^warn_percent \(/.test(x))
    if (w.length) proposed.set(f, { to: OPTION_DEFAULTS[f]!, reason: 'rejected' })
  }
  // 1. warn must be below critical (with the values that would run). The smallest change that makes the pair valid is recommended, holding a
  //    managed (locked) value fixed; when only managed values could fix it, it is reported as a conflict instead of being called valid.
  const effective = (f: 'warn_percent' | 'critical_percent'): OptionValue => proposed.get(f)?.to ?? value(f)
  const warn = effective('warn_percent'), crit = effective('critical_percent')
  if (typeof warn === 'number' && typeof crit === 'number' && warn >= crit) {
    const dw = OPTION_DEFAULTS.warn_percent as number, dc = OPTION_DEFAULTS.critical_percent as number
    const wl = locked('warn_percent'), cl = locked('critical_percent')
    if (!wl && !cl) {
      // One field is enough whenever possible: lower warn below the critical kept as it is (alerts come earlier, never later); only when the
      // critical is too low for that, raise the critical above the warn kept as it is; both change only when neither alone works.
      if (crit > 1) proposed.set('warn_percent', { to: Math.min(dw, Math.ceil(crit) - 1), reason: 'threshold-pair' })
      else if (warn < 99) proposed.set('critical_percent', { to: Math.max(dc, Math.floor(warn) + 1), reason: 'threshold-pair' })
      else { proposed.set('warn_percent', { to: dw, reason: 'threshold-pair' }); proposed.set('critical_percent', { to: dc, reason: 'threshold-pair' }) }
    } else if (wl && !cl && warn < 99) proposed.set('critical_percent', { to: Math.max(dc, Math.floor(warn) + 1), reason: 'threshold-pair' })
    else if (!wl && cl && crit > 1) proposed.set('warn_percent', { to: Math.min(dw, Math.ceil(crit) - 1), reason: 'threshold-pair' })
    else conflicts.push({ code: 'locked-pair', warn, critical: crit })
  }
  // 2. the handoff command: rejected (the button is off), or naming a command this session does not have.
  const h = value('handoff_command')
  const defaultCmd = String(OPTION_DEFAULTS.handoff_command)
  const has = (c: string) => i.commands !== null && i.commands.includes(commandOf(c))
  if (typeof h === 'string' && h.trim() !== '') {
    const rejected = normalizeConfig({ handoff_command: h }).config.handoffCommand === ''
    if (rejected) proposed.set('handoff_command', { to: has(defaultCmd) || i.commands === null ? defaultCmd : '', reason: 'handoff-invalid' })
    else if (i.commands !== null && !has(h)) proposed.set('handoff_command', { to: has(defaultCmd) ? defaultCmd : '', reason: 'handoff-missing' })
  }
  // 3. alerts meant to use the auto-compact threshold while auto-compaction is off: they already use the window; say so explicitly.
  if (value('alert_basis') === 'auto-compact' && i.ac?.state === 'off') proposed.set('alert_basis', { to: 'window', reason: 'basis-ac-off' })

  const fields = [...Object.keys(OPTION_DEFAULTS).filter((f) => byField.has(f)), ...[...byField.keys()].filter((f) => !(f in OPTION_DEFAULTS))]
  const reviews: OptionReview[] = fields.map((f) => {
    const row = byField.get(f)!
    const p = proposed.get(f)
    const d = OPTION_DEFAULTS[f]
    if (row.isLocked) return { key: row.key, field: f, current: row.value, recommended: p ? p.to : row.value, status: 'locked', scope: 'locked', ...(p ? { reason: p.reason } : {}) }
    if (p && p.to !== row.value) return { key: row.key, field: f, current: row.value, recommended: p.to, status: 'problem', scope: 'user', reason: p.reason }
    return { key: row.key, field: f, current: row.value, recommended: row.value, status: d !== undefined && row.value === d ? 'default' : 'custom', scope: 'user' }
  })
  const locked2 = reviews.filter((r) => r.status === 'locked')
  return { reviews, changes: reviews.filter((r) => r.status === 'problem'), locked: locked2, lockedProblems: locked2.filter((r) => r.reason !== undefined), conflicts, readable: true }
}

/** The /config lines a person could type, one per recommended change; nothing is run or written here. Verified on 2.1.318 (isolated
 *  configuration): `/config <row key>=<value>` sets the row as the menu does; `<row key>=` with nothing after it sets an empty text (quotes
 *  would be stored literally); a value outside a row's choices or range is refused by Claude Code. The row key is the one Claude Code reports. */
export function configCommands(plan: SetupPlan): string[] {
  return plan.changes.map((c) => `/config ${c.key}=${String(c.recommended)}`)
}

// Session timer (vNext Phase 5B). Pure: no engine calls, no clock of its own; the caller passes the time.
//
// Two figures, never mixed:
//  - Elapsed: wall-clock time since this conversation's observed counters started (budget.since): Context Guardian's start in this
//    Claude Code process, a /clear or a resume. It runs while the computer sleeps and moves when the system clock is changed.
//  - Active (turns): the sum of the wall-clock lengths Claude Code reported for the main-thread turns completed since then
//    (turn.complete durationMs, the figure behind its "Baked for 1m 4s" line), each counted once. It measures how long Claude Code was
//    working on a turn (tools and any wait inside the turn included), not keyboard or human activity; a running turn is added when it completes.
import type { GuardianBudget, GuardianClockSeen } from '../types/index.d.ts'

/** A reported duration above this is not plausible for one turn and is not added (it would distort the total). */
export const MAX_TURN_MS = 24 * 60 * 60 * 1000
/** The clock may step back this much (NTP corrections) before elapsed is called unavailable. */
export const CLOCK_SLACK_MS = 2000
/** The redraw period of a shown clock. */
export const TICK_MS = 1000

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** A turn's reported wall-clock length when it can be added: finite, not negative, at most MAX_TURN_MS. */
export function usableDuration(d: unknown): number | undefined {
  return isNum(d) && d >= 0 && d <= MAX_TURN_MS ? Math.round(d) : undefined
}

export type Elapsed = { ms: number } | { unavailable: 'missing' | 'clock-back' }

/**
 * Wall-clock time since `since`. Missing or implausible inputs give `unavailable`, never a negative or invented time. The clock counts as moved
 * back when `now` is earlier than the start or than the latest time already seen (`lastAt`), or when that was recorded before (`clockBack`):
 * then elapsed is not shown for the rest of the conversation, even after the clock has caught up again.
 */
export function elapsedOf(since: unknown, now: unknown, seen?: { lastAt?: number; clockBack?: boolean }): Elapsed {
  if (!isNum(since) || since <= 0 || !isNum(now) || now <= 0) return { unavailable: 'missing' }
  if (seen?.clockBack === true || now < since - CLOCK_SLACK_MS || (isNum(seen?.lastAt) && now < (seen?.lastAt as number) - CLOCK_SLACK_MS)) return { unavailable: 'clock-back' }
  return { ms: Math.max(0, now - since) }
}

/** Record the engine time of a turn: the latest time seen, and whether the clock was ever seen moving back (kept until the counters restart). */
export function observeClock<T extends { lastAt?: number; clockBack?: boolean }>(b: T, at: unknown): T {
  if (!isNum(at) || at <= 0) return b
  const since = (b as { since?: unknown }).since
  const back = b.clockBack === true || (isNum(b.lastAt) && at < b.lastAt - CLOCK_SLACK_MS) || (isNum(since) && since > 0 && at < since - CLOCK_SLACK_MS)
  const lastAt = isNum(b.lastAt) ? Math.max(b.lastAt, at) : at
  return lastAt === b.lastAt && back === (b.clockBack === true) ? b : { ...b, lastAt, ...(back ? { clockBack: true } : {}) }
}

/** Active (turns) of a budget; 0 for a budget written before Phase 5 (no field). */
export function activeOf(b: GuardianBudget | null | undefined): number {
  const v = b?.activeMs
  return isNum(v) && v > 0 ? v : 0
}

/** HH:MM:SS (hours not capped: 123:04:05). */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

/** The tick's observation: the latest time seen and a sticky "moved back", for the conversation of `b` (a new conversation starts afresh). */
export function seenNext(prev: GuardianClockSeen | null | undefined, b: GuardianBudget, now: number): GuardianClockSeen {
  // Compared with the latest time from BOTH observers (this tick and the turns, `b.lastAt`), keeping either sticky flag.
  const own = prev && prev.since === b.since ? prev : null
  const latest = Math.max(own?.at ?? b.since, isNum(b.lastAt) ? b.lastAt : 0)
  const back = own?.back === true || b.clockBack === true || now < latest - CLOCK_SLACK_MS || now < b.since - CLOCK_SLACK_MS
  return { since: b.since, at: Math.max(latest, now), back }
}
/** The budget with what the tick saw merged in (only for the same conversation), so every reader of the timer applies both observations. */
export function mergeSeen(b: GuardianBudget | null, seen: GuardianClockSeen | null | undefined): GuardianBudget | null {
  if (!b || !seen || seen.since !== b.since) return b
  const lastAt = Math.max(isNum(b.lastAt) ? b.lastAt : 0, seen.at)
  const clockBack = b.clockBack === true || seen.back
  return lastAt === b.lastAt && clockBack === (b.clockBack === true) ? b : { ...b, lastAt, ...(clockBack ? { clockBack: true } : {}) }
}

export type TimerView = { elapsed?: string; anomaly?: 'missing' | 'clock-back'; active: string; untimed: number; activeExceeds: boolean }

/** What the pane shows for the timer. `now` undefined (not read) gives elapsed unavailable. */
export function timerView(b: GuardianBudget | null | undefined, now: number | undefined): TimerView {
  const e = b ? elapsedOf(b.since, now, b) : { unavailable: 'missing' as const }
  const active = activeOf(b)
  const untimed = isNum(b?.untimed) && (b?.untimed ?? 0) > 0 ? (b?.untimed as number) : 0
  if ('ms' in e) return { elapsed: formatClock(e.ms), active: formatClock(active), untimed, activeExceeds: active > e.ms + CLOCK_SLACK_MS }
  return { anomaly: e.unavailable, active: formatClock(active), untimed, activeExceeds: false }
}

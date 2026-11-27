// Session history (vNext Phase 5C). Pure: no engine calls; register.tsx does the one store read and the deferred writes.
//
// What one record holds: technical figures and metadata of ONE conversation (from its observed-counter start to its end): when it
// started and was last saved, elapsed and active time, turn count, the reported token sums, the compaction count, how it ended.
// Never prompts, responses, file names, tool names, paths, model output or credentials. The session id and the project directory
// are replaced by salted SHA-256 prefixes (the salt is random, made once and kept in the same store), so the store names neither.
//
// Layout: ONE store key (`HISTORY_KEY`) holding `{ v, salt, records }`. Bounded: at most MAX_RECORDS records, the retention period,
// and MAX_BYTES of JSON, far below the host's 4 MiB value limit. A record is replaced in place by its id (session + start), so
// saving the same conversation again, after a reload or a restart of the save timer, never duplicates it.
import type { GuardianBudget, HistoryDoc, HistoryEnd, HistoryRecord, HistorySummary } from '../types/index.d.ts'
export type { HistoryDoc, HistoryEnd, HistoryRecord, HistorySummary }
import { activeOf } from './timer.ts'
import { sha256Hex } from './hash.ts'

export const HISTORY_KEY = 'history'
export const HISTORY_VERSION = 1
export const MAX_RECORDS = 200
export const MAX_BYTES = 256 * 1024
export const DEFAULT_RETENTION_DAYS = 30
export const MIN_RETENTION_DAYS = 1
export const MAX_RETENTION_DAYS = 365
/** The deferred save: at most one store write per period, and only when a counter changed. */
export const SAVE_PERIOD_MS = 60_000
const DAY = 86_400_000

export type HistoryRead =
  | { status: 'empty'; doc: null }
  | { status: 'ok' | 'repaired'; doc: HistoryDoc; dropped: number }
  /** `newer`: written by a later schema version; never written over, so nothing of a newer version is lost.
   *  `malformed`: not a readable history; nothing in it can be used, so the next save starts a new one (and says so). */
  | { status: 'newer' | 'malformed'; doc: null }

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
/** Plausible saved times: from 2000 to the last instant a JavaScript date can show (anything else is dropped, never rendered). */
export const MIN_TIME = 946_684_800_000
export const MAX_TIME = 8_640_000_000_000_000
const isTime = (v: unknown): v is number => isNum(v) && v >= MIN_TIME && v <= MAX_TIME
const isCount = (v: unknown): v is number => isNum(v) && v >= 0 && Number.isInteger(v)
const HEX = /^[0-9a-f]+$/
const ENDS: readonly HistoryEnd[] = ['clear', 'resume', 'exit', 'other']

/** One stored record, or null when any field is missing or of the wrong kind (it is dropped, never guessed). */
export function validRecord(r: unknown): HistoryRecord | null {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null
  const o = r as Record<string, unknown>
  if (typeof o.id !== 'string' || !/^[0-9a-f]{16}-[0-9a-z]{1,12}$/.test(o.id)) return null
  if (typeof o.project !== 'string' || !/^[0-9a-f]{16}$/.test(o.project)) return null
  if (!isTime(o.startedAt) || !isTime(o.savedAt)) return null
  for (const k of ['elapsedMs', 'activeMs', 'turns', 'input', 'cacheWrite', 'output', 'cacheRead', 'compactions']) if (!isCount(o[k])) return null
  if (o.end !== undefined && !ENDS.includes(o.end as HistoryEnd)) return null
  const rec: HistoryRecord = {
    id: o.id, project: o.project, startedAt: o.startedAt, savedAt: o.savedAt, elapsedMs: o.elapsedMs as number, activeMs: o.activeMs as number,
    turns: o.turns as number, input: o.input as number, cacheWrite: o.cacheWrite as number, output: o.output as number, cacheRead: o.cacheRead as number,
    compactions: o.compactions as number,
  }
  if (o.end !== undefined) rec.end = o.end as HistoryEnd
  return rec
}

/** Reads what the store held under HISTORY_KEY. Bad records are dropped one by one (`repaired`); a bad document is never trusted. */
export function parseHistory(raw: unknown): HistoryRead {
  if (raw === undefined || raw === null) return { status: 'empty', doc: null }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { status: 'malformed', doc: null }
  const o = raw as Record<string, unknown>
  if (isNum(o.v) && o.v > HISTORY_VERSION) return { status: 'newer', doc: null }
  if (o.v !== HISTORY_VERSION || typeof o.salt !== 'string' || o.salt.length !== 32 || !HEX.test(o.salt) || !Array.isArray(o.records)) return { status: 'malformed', doc: null }
  const records: HistoryRecord[] = []
  const seen = new Set<string>()
  let dropped = 0
  for (const r of o.records) {
    const v = validRecord(r)
    if (!v || seen.has(v.id)) { dropped++; continue }
    seen.add(v.id); records.push(v)
  }
  return { status: dropped ? 'repaired' : 'ok', doc: { v: 1, salt: o.salt, records }, dropped }
}

/** 32 hex characters of salt from `random` (crypto.getRandomValues when the host has it, else Math.random): it only has to differ per installation. */
export function newSalt(random: () => number): string {
  let s = ''
  while (s.length < 32) s += Math.floor(random() * 16).toString(16)
  return s.slice(0, 32)
}

export const emptyDoc = (salt: string): HistoryDoc => ({ v: 1, salt, records: [] })

/** Opaque identifiers: a salted hash prefix of the session id and of the project directory. Neither raw value is ever stored. */
export const projectIdOf = (salt: string, cwd: string): string => sha256Hex(`${salt}\u0000project\u0000${cwd}`).slice(0, 16)
export const recordIdOf = (salt: string, sessionId: string, since: number): string => `${sha256Hex(`${salt}\u0000session\u0000${sessionId}`).slice(0, 16)}-${Math.floor(since).toString(36)}`

/** The record for the current conversation, or null when there is nothing worth keeping (no budget, or no turn yet). */
export function recordFor(i: { salt: string; sessionId: string; cwd: string; budget: GuardianBudget | null; now: number; end?: HistoryEnd }): HistoryRecord | null {
  const b = i.budget
  if (!b || !isTime(b.since) || b.turns <= 0 || !isTime(i.now) || i.sessionId === '' || i.cwd === '') return null
  // Elapsed never shrinks when the clock moved back: the latest time seen counts, not an earlier `now`.
  const until = Math.max(i.now, isNum(b.lastAt) ? b.lastAt : 0)
  const rec: HistoryRecord = {
    id: recordIdOf(i.salt, i.sessionId, b.since), project: projectIdOf(i.salt, i.cwd), startedAt: b.since, savedAt: i.now,
    elapsedMs: Math.max(0, Math.round(until - b.since)), activeMs: Math.round(activeOf(b)), turns: b.turns,
    input: b.input, cacheWrite: b.cacheWrite, output: b.output, cacheRead: b.cacheRead, compactions: b.compactions.total,
  }
  if (i.end) rec.end = i.end
  return rec
}

/** Replace the record with the same id (the conversation saved again), or add it. Records stay ordered by start. A saved elapsed never
 *  shrinks (a clock moved back between two saves of the same conversation keeps the longer one). */
export function upsert(doc: HistoryDoc, rec: HistoryRecord): HistoryDoc {
  const prev = doc.records.find((r) => r.id === rec.id)
  const records = doc.records.filter((r) => r.id !== rec.id)
  records.push(prev && prev.elapsedMs > rec.elapsedMs ? { ...rec, elapsedMs: prev.elapsedMs } : rec)
  records.sort((a, b) => a.startedAt - b.startedAt)
  return { ...doc, records }
}

/**
 * Retention: drop records saved more than `days` before `now`, then the oldest beyond MAX_RECORDS, then the oldest until the JSON fits
 * MAX_BYTES. A record dated in the future (the clock was changed) is kept until the count or size limit removes it; `keep` (the current
 * conversation) is never removed by age.
 */
export function prune(doc: HistoryDoc, now: number, days: number, keep?: string): { doc: HistoryDoc; removed: number } {
  const cutoff = isNum(now) ? now - days * DAY : -Infinity
  let records = doc.records.filter((r) => r.id === keep || r.savedAt >= cutoff)
  if (records.length > MAX_RECORDS) records = records.slice(records.length - MAX_RECORDS)
  let out: HistoryDoc = { ...doc, records }
  while (out.records.length > 1 && JSON.stringify(out).length > MAX_BYTES) out = { ...out, records: out.records.slice(1) }
  return { doc: out, removed: doc.records.length - out.records.length }
}

/** Retention days from the option: whole numbers 1-365; anything else falls back to the default with a warning. */
export function normalizeHistory(raw: Record<string, unknown> | undefined | null): { enabled: boolean; days: number; warnings: string[] } {
  const o = raw ?? {}
  const warnings: string[] = []
  const enabled = o.history_enabled === true || o.history_enabled === 'true'
  let days = DEFAULT_RETENTION_DAYS
  const v = o.history_days
  if (v !== undefined && v !== null && v !== '') {
    const n = typeof v === 'string' ? Number(v) : v
    if (isNum(n) && Number.isInteger(n) && n >= MIN_RETENTION_DAYS && n <= MAX_RETENTION_DAYS) days = n
    else warnings.push(`history_days must be a whole number from ${MIN_RETENTION_DAYS} to ${MAX_RETENTION_DAYS}; using ${DEFAULT_RETENTION_DAYS}`)
  }
  return { enabled, days, warnings }
}

/** A change worth saving: the counters moved (elapsed alone does not count; the end of the conversation always saves). */
export function saveSignature(b: GuardianBudget | null): string {
  return b ? `${b.since}|${b.turns}|${b.missing}|${b.input}|${b.cacheWrite}|${b.output}|${b.cacheRead}|${b.compactions.total}|${activeOf(b)}` : ''
}

/** Earlier conversations of this project (the current one excluded): totals, the most recent first (at most `limit`), and how many
 *  records belong to other projects (counted, never listed). */
export function summarize(doc: HistoryDoc | null, project: string | null, currentId: string | null, limit = 5): HistorySummary {
  const mine = (doc?.records ?? []).filter((r) => r.project === project && r.id !== currentId)
  const fresh = (r: HistoryRecord) => r.input + r.cacheWrite + r.output
  const sum = (f: (r: HistoryRecord) => number) => mine.reduce((n, r) => Math.min(Number.MAX_SAFE_INTEGER, n + f(r)), 0)
  const s: HistorySummary = {
    count: mine.length, elapsedMs: sum((r) => r.elapsedMs), activeMs: sum((r) => r.activeMs), turns: sum((r) => r.turns), fresh: sum(fresh),
    compactions: sum((r) => r.compactions), recent: [...mine].sort((a, b) => b.startedAt - a.startedAt).slice(0, limit),
    otherProjects: (doc?.records ?? []).filter((r) => r.project !== project).length,
  }
  if (mine.length) s.oldest = Math.min(...mine.map((r) => r.startedAt))
  return s
}


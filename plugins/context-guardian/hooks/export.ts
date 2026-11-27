// History export (vNext Phase 6). Pure: no engine calls; register.tsx reads the store once and puts the text on the clipboard ($.ui.copy)
// when the person presses Copy JSON / Copy CSV or types `/guardian history export json|csv`. Nothing is exported by itself.
//
// What is exported: the saved records of THIS project only (other projects are counted, never listed, as in the History view), after the
// same validation (parseHistory) and the same retention (prune) the History view applies, so an export never shows an expired or invalid
// record. Only fields the Phase 5 schema already stores: never the salt, a raw session id, a raw project directory, a path, a model name,
// a prompt or a response. The record and project ids are the stored salted SHA-256 prefixes, unchanged.
import type { HistoryDoc, HistoryRecord } from '../types/index.d.ts'
import { HISTORY_VERSION } from './history.ts'

export const EXPORT_FORMAT = 'context-guardian-history'
export const EXPORT_VERSION = 1
export type ExportFormat = 'json' | 'csv'

/** The exported fields, in column order, with their definitions (the JSON carries them; docs/CONTEXT-GUARDIAN.md repeats them). */
export const EXPORT_FIELDS: readonly { name: string; definition: string }[] = [
  { name: 'record_id', definition: 'Opaque id of the conversation: a salted SHA-256 prefix of the session id, a hyphen, and the start time in base 36. Not the session id.' },
  { name: 'project_id', definition: 'Opaque id of the project: a salted SHA-256 prefix of its directory. Not the path. The salt is not exported and changes after Clear history.' },
  { name: 'started_at', definition: 'When Context Guardian started counting this conversation (its start, a /clear or a resume), ISO 8601 UTC.' },
  { name: 'saved_at', definition: 'When the record was last saved, ISO 8601 UTC.' },
  { name: 'elapsed_ms', definition: 'Wall-clock time from started_at to the latest time seen, in milliseconds.' },
  { name: 'active_ms', definition: 'Sum of the turn lengths Claude Code reported for completed turns, in milliseconds. Not keyboard or human activity.' },
  { name: 'turns', definition: 'Completed main-conversation turns counted.' },
  { name: 'input_tokens', definition: 'Sum of reported uncached input tokens.' },
  { name: 'cache_write_tokens', definition: 'Sum of reported cache-write tokens.' },
  { name: 'output_tokens', definition: 'Sum of reported output tokens.' },
  { name: 'cache_read_tokens', definition: 'Sum of reported cache-read tokens.' },
  { name: 'compactions', definition: 'Compactions observed in the conversation.' },
  { name: 'end', definition: 'How the conversation ended: clear, resume, exit or other; empty when it had not ended at its last save (still running, or no final save).' },
]

const iso = (ms: number): string => new Date(ms).toISOString()        // validRecord bounds every stored time to a date JavaScript can show

/** One record as export fields, in EXPORT_FIELDS order. */
export function exportRow(r: HistoryRecord): Record<string, string | number> {
  return {
    record_id: r.id, project_id: r.project, started_at: iso(r.startedAt), saved_at: iso(r.savedAt), elapsed_ms: r.elapsedMs, active_ms: r.activeMs,
    turns: r.turns, input_tokens: r.input, cache_write_tokens: r.cacheWrite, output_tokens: r.output, cache_read_tokens: r.cacheRead,
    compactions: r.compactions, end: r.end ?? '',
  }
}

/** RFC 4180 cell: quoted when it holds a comma, a quote, CR or LF (quotes doubled). A text cell that a spreadsheet would read as a formula
 *  (=, +, -, @, tab, CR first) gets a leading apostrophe. Of the exported values only a date after year 9999 starts that way (an ISO
 *  extended year begins with '+'; drop the apostrophe to read it back, the JSON export keeps it as is); numbers are never altered. */
export function csvCell(v: string | number): string {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export type ExportInput = { doc: HistoryDoc; project: string; now: number; days: number; skipped: number; otherProjects: number }
export type ExportResult = { text: string; count: number }

/** This project's records, oldest first. */
export const exportRecords = (doc: HistoryDoc, project: string): HistoryRecord[] =>
  doc.records.filter((r) => r.project === project).sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

export function toJson(i: ExportInput): ExportResult {
  const records = exportRecords(i.doc, i.project)
  const out = {
    format: EXPORT_FORMAT, export_version: EXPORT_VERSION, history_schema: HISTORY_VERSION, exported_at: iso(i.now),
    scope: 'this project', retention_days: i.days, record_count: records.length, skipped_invalid: i.skipped, other_project_records: i.otherProjects,
    fields: Object.fromEntries(EXPORT_FIELDS.map((f) => [f.name, f.definition])),
    records: records.map(exportRow),
  }
  return { text: JSON.stringify(out, null, 2) + '\n', count: records.length }
}

/** CSV with a header row and CRLF line ends (RFC 4180). The first column, history_schema, carries the schema version on every row. */
export function toCsv(i: ExportInput): ExportResult {
  const records = exportRecords(i.doc, i.project)
  const head = ['history_schema', ...EXPORT_FIELDS.map((f) => f.name)]
  const rows = records.map((r) => { const o = exportRow(r); return [HISTORY_VERSION, ...EXPORT_FIELDS.map((f) => o[f.name] ?? '')] })
  return { text: [head, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n', count: records.length }
}

export const buildExport = (format: ExportFormat, i: ExportInput): ExportResult => (format === 'csv' ? toCsv(i) : toJson(i))

/** `/guardian history export [json|csv]` (also `exportar`): the format asked, JSON when none is named; null when the words are not an export. */
export function parseExportArgs(words: readonly string[]): ExportFormat | null {
  if (!/^(export|exportar)$/i.test(words[0] ?? '')) return null
  const f = (words[1] ?? '').toLowerCase()
  return f === 'csv' ? 'csv' : f === '' || f === 'json' ? 'json' : null
}

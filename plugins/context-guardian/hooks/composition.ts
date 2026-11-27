// Estimated context composition (M4). Pure: no engine calls.
//
// Claude Code's local `summary` breakdown (the one read Context Guardian already makes for the auto-compact
// threshold; no request is sent) lists `categories`: label, estimated tokens and a `kind` (used, free, buffer,
// deferred). Only those three values are kept, with the label sanitized. The same object also carries memory-file
// paths and MCP tool names; they are never read, stored or shown.
//
// These are ESTIMATES: Claude Code counts a summary breakdown locally, and its Messages row is reconciled to the
// last response's measured usage. They are not an exact attribution of tokens.
import type { GuardianComposition, GuardianCompositionRow } from '../types/index.d.ts'

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const KINDS: ReadonlySet<string> = new Set(['used', 'free', 'buffer', 'deferred'])
export const MAX_CATEGORIES = 24
export const MAX_LABEL = 24

/** Printable text only, whitespace collapsed, capped; an unusable label becomes an empty string. */
export function cleanLabel(s: unknown): string {
  if (typeof s !== 'string') return ''
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  return [...t].slice(0, MAX_LABEL).join('')
}

/** The categories of a breakdown, or undefined when there are none (so a failed or empty read keeps the previous value). */
export function parseComposition(breakdown: unknown, forWindow: number | undefined, at: number): GuardianComposition | undefined {
  if (!breakdown || typeof breakdown !== 'object') return undefined
  const cats = (breakdown as { categories?: unknown }).categories
  if (!Array.isArray(cats)) return undefined
  const rows: GuardianCompositionRow[] = []
  for (const c of cats.slice(0, MAX_CATEGORIES)) {
    if (!c || typeof c !== 'object') continue
    const { name, tokens, kind } = c as { name?: unknown; tokens?: unknown; kind?: unknown }
    const label = cleanLabel(name)
    if (label === '' || !isNum(tokens) || tokens < 0 || typeof kind !== 'string' || !KINDS.has(kind)) continue
    rows.push({ name: label, tokens: Math.round(tokens), kind: kind as GuardianCompositionRow['kind'] })
  }
  return rows.length ? { at, ...(isNum(forWindow) ? { forWindow } : {}), rows } : undefined
}

export type CompositionTotals = { used: number; free: number; buffer: number; deferred: number }
export function compositionTotals(c: GuardianComposition): CompositionTotals {
  const t: CompositionTotals = { used: 0, free: 0, buffer: 0, deferred: 0 }
  for (const r of c.rows) t[r.kind] += r.tokens
  return t
}

/** Used categories, largest first; anything beyond `max` rows is folded into one "other (n)" row. Zero rows are dropped. */
export function usedRows(c: GuardianComposition, max: number): GuardianCompositionRow[] {
  const used = c.rows.filter((r) => r.kind === 'used' && r.tokens > 0).sort((a, b) => b.tokens - a.tokens)
  if (used.length <= max) return used
  const head = used.slice(0, Math.max(1, max - 1)), tail = used.slice(head.length)
  return [...head, { name: `other (${tail.length})`, tokens: tail.reduce((n, r) => n + r.tokens, 0), kind: 'used' }]
}

// Rate-limit entries as the host reports them, validated before they are stored or drawn (M7-08). Pure: no engine calls.
//
// The host types these entries, so malformed ones are not expected; this keeps a bad one from reaching the screen as "undefined%" or "[object Object]",
// from throwing in the renderer, or from drawing an unbounded label. Valid entries pass through unchanged. An entry that cannot be trusted is dropped.
import type { GuardianRateLimit } from '../types/index.d.ts'

const KIND = /^[A-Za-z0-9_.-]{1,32}$/
export const MAX_LIMIT_ENTRIES = 8        // entries kept
export const MAX_SCANNED = 64             // entries looked at, whatever the host sends
export const MAX_PERCENT = 999            // shown value is clamped here (a limit can be exceeded, but not by an unbounded amount)
export const MAX_RESET_CHARS = 40

export function parseRateLimits(raw: unknown): GuardianRateLimit[] {
  if (!Array.isArray(raw)) return []
  const out: GuardianRateLimit[] = []
  for (const r of raw.slice(0, MAX_SCANNED)) {
    if (!r || typeof r !== 'object') continue
    const { kind, percentUsed, resetsAt } = r as { kind?: unknown; percentUsed?: unknown; resetsAt?: unknown }
    if (typeof kind !== 'string' || !KIND.test(kind)) continue
    if (typeof percentUsed !== 'number' || !Number.isFinite(percentUsed) || percentUsed < 0) continue
    const item: GuardianRateLimit = { kind, percentUsed: Math.min(MAX_PERCENT, percentUsed) }
    if (typeof resetsAt === 'string' && resetsAt.length <= MAX_RESET_CHARS && Number.isFinite(Date.parse(resetsAt))) item.resetsAt = resetsAt
    out.push(item)
    if (out.length >= MAX_LIMIT_ENTRIES) break
  }
  return out
}

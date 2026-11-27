// Localization (vNext Phase 4B). Pure: no engine calls, no I/O, no model translation.
//
// The language is the `language` option (English by default), so it persists the way every option does: Claude Code keeps it in the user
// settings and reloads the module when it changes. One function picks the messages for a language; a key the language lacks falls back to
// English, so a missing translation can never break a screen. Business logic never checks the language: it receives a Messages object.
import { EN } from './messages-en.ts'
import type { Messages } from './messages-en.ts'
import { ES } from './messages-es.ts'

export type { Messages }
export type Lang = 'en' | 'es'
export const LANGS: readonly Lang[] = ['en', 'es']
export { EN }

const TABLES: Readonly<Record<Lang, Partial<Messages>>> = { en: EN, es: ES }

/** The `language` option; anything else (or unset) is English. */
export function langOf(options: Record<string, unknown> | null | undefined): Lang {
  const v = options?.language
  return typeof v === 'string' && (LANGS as readonly string[]).includes(v) ? (v as Lang) : 'en'
}

const cache = new Map<Lang, Messages>()
/** The messages for a language: its own entries over English, key by key. */
export function messagesFor(lang: Lang): Messages {
  if (lang === 'en') return EN
  const hit = cache.get(lang)
  if (hit) return hit
  const table = TABLES[lang] ?? {}
  const merged = { ...EN } as Record<string, unknown>
  for (const [k, v] of Object.entries(table)) if (k in EN && typeof v === typeof (EN as Record<string, unknown>)[k]) merged[k] = v
  const m = merged as Messages
  cache.set(lang, m)
  return m
}

/** Keys of English that a language does not translate (the coverage test lists them; most are identical on purpose, like CTX or OK). */
export function missingKeys(lang: Lang): string[] {
  const table = TABLES[lang] ?? {}
  return Object.keys(EN).filter((k) => !(k in table))
}

type Fn = (...a: never[]) => string
const call = <K extends keyof Messages>(m: Messages, k: K, ...a: Parameters<Messages[K] extends Fn ? Messages[K] : never>): string => (m[k] as unknown as (...x: unknown[]) => string)(...a)
export { call }

/** A stored English reason (parseAutoCompact) shown in the language; an unknown reason is shown as it is. */
export function reasonText(reason: string, m: Messages): string {
  const k = `reason.${reason}` as keyof Messages
  const v = (m as Record<string, unknown>)[k]
  return typeof v === 'string' ? v : reason
}

// Option warnings come from normalizeConfig/normalizeBudget in English (the golden fixtures hold them). Shown, they are translated by pattern;
// a warning no pattern knows is shown in English, so nothing is lost.
const WARNING_PATTERNS: ReadonlyArray<[RegExp, keyof Messages]> = [
  [/^(\w+) must be between 1 and 99; using (\d+)$/, 'warn.pctRange'],
  [/^warn_percent \((\d+(?:\.\d+)?)\) must be below critical_percent \((\d+(?:\.\d+)?)\); using (\d+)\/(\d+)$/, 'warn.pctOrder'],
  [/^history_turns must be an integer from 1 to 500; using (\d+)$/, 'warn.history'],
  [/^handoff_command must be a single-line slash command; handoff button disabled$/, 'warn.handoff'],
  [/^alert_basis must be "auto-compact" or "window"; using ([\w-]+)$/, 'warn.basis'],
  [/^(\w+) must be 0 \(off\) or a whole number from (\d+) to (\d+); using (\d+)$/, 'warn.budget'],
  [/^history_days must be a whole number from 1 to 365; using (\d+)$/, 'warn.historyDays'],
]
export function localizeWarning(w: string, m: Messages): string {
  if (m === EN) return w
  for (const [re, key] of WARNING_PATTERNS) {
    const g = re.exec(w)
    const f = (m as Record<string, unknown>)[key]
    if (!g) continue
    if (typeof f === 'function') return (f as (...x: string[]) => string)(...g.slice(1))
    if (typeof f === 'string') return f
  }
  return w
}

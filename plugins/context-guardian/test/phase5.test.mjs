// vNext Phase 5: timer arithmetic, the history schema, retention, opaque identifiers and the History view. Pure modules; synthetic data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { sha256Hex } from '../hooks/hash.ts'
import { elapsedOf, formatClock, usableDuration, timerView, activeOf, MAX_TURN_MS, CLOCK_SLACK_MS, TICK_MS } from '../hooks/timer.ts'
import {
  parseHistory, validRecord, recordFor, upsert, prune, normalizeHistory, summarize, saveSignature, newSalt, emptyDoc, projectIdOf, recordIdOf,
  HISTORY_KEY, HISTORY_VERSION, MAX_RECORDS, MAX_BYTES, DEFAULT_RETENTION_DAYS, SAVE_PERIOD_MS,
} from '../hooks/history.ts'
import { emptyBudget, addTurn } from '../hooks/budget.ts'
import { paneView, PANE_SECTIONS } from '../hooks/pane-model.ts'
import { cellWidth } from '../hooks/view-model.ts'
import { DEFAULTS } from '../hooks/core.ts'
import { LANGS } from '../hooks/i18n.ts'
import { OPTION_DEFAULTS } from '../hooks/onboarding.ts'

const DAY = 86_400_000
const NOW = 1_793_000_000_000
const SALT = '0123456789abcdef0123456789abcdef'
const budget = (over = {}) => ({ ...emptyBudget(NOW - 3_600_000), turns: 3, input: 10, cacheWrite: 20, output: 30, cacheRead: 40, activeMs: 90_000, ...over })
const rec = (k, savedAt, project = 'a'.repeat(16)) => ({ id: `${'b'.repeat(16)}-${k.toString(36)}`, project, startedAt: savedAt - 1000, savedAt, elapsedMs: 1000, activeMs: 500, turns: 1, input: 1, cacheWrite: 2, output: 3, cacheRead: 4, compactions: 0 })

// ---- hash -------------------------------------------------------------------------------------------------------------------
test('sha256Hex matches the standard vectors and Node for ASCII, Unicode and every padding boundary', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  for (const s of ['a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(119), '/Users/x/proyecto ñandú/日本', '😀'.repeat(33)]) assert.equal(sha256Hex(s), createHash('sha256').update(s, 'utf8').digest('hex'), s.slice(0, 10))
})

// ---- timer ------------------------------------------------------------------------------------------------------------------
test('elapsed: wall clock since the start; missing inputs and a clock that went back are unavailable, never negative or guessed', () => {
  assert.deepEqual(elapsedOf(1000, 61_000), { ms: 60_000 })
  assert.deepEqual(elapsedOf(NOW, NOW - CLOCK_SLACK_MS), { ms: 0 })                             // a small NTP step back reads 0
  assert.deepEqual(elapsedOf(NOW, NOW - CLOCK_SLACK_MS - 1), { unavailable: 'clock-back' })
  for (const [s, n] of [[undefined, 5], [0, 5], [NaN, 5], [5, undefined], [5, Infinity], ['5', 9]]) assert.deepEqual(elapsedOf(s, n), { unavailable: 'missing' }, `${s} ${n}`)
})
test('HH:MM:SS with hours not capped; a turn length is usable only when finite, not negative and at most 24 h', () => {
  assert.equal(formatClock(0), '00:00:00'); assert.equal(formatClock(59_999), '00:00:59'); assert.equal(formatClock(3_600_000), '01:00:00')
  assert.equal(formatClock(123 * 3_600_000 + 4 * 60_000 + 5_000), '123:04:05'); assert.equal(formatClock(-5), '00:00:00')
  assert.equal(usableDuration(4200.4), 4200); assert.equal(usableDuration(0), 0); assert.equal(usableDuration(MAX_TURN_MS), MAX_TURN_MS)
  for (const d of [undefined, null, -1, MAX_TURN_MS + 1, NaN, '4200', Infinity]) assert.equal(usableDuration(d), undefined, String(d))
  assert.equal(TICK_MS, 1000)
})
test('active (turns): each counted turn adds its reported length once; a repeat adds nothing; an unusable length is counted apart', () => {
  let b = emptyBudget(0)
  b = addTurn(b, 't1', undefined, { durationMs: 4000 }).budget
  b = addTurn(b, 't1', undefined, { durationMs: 4000 }).budget                                   // replay: ignored with its length
  b = addTurn(b, 't2', undefined, { durationMs: -3 }).budget
  b = addTurn(b, undefined, undefined, { durationMs: 1000 }).budget                              // no id: counted (flagged noId), length added
  assert.equal(b.activeMs, 5000); assert.equal(b.untimed, 1); assert.equal(b.turns, 3)
  const old = addTurn(emptyBudget(0), 't9', undefined).budget                                     // callers from before Phase 5: no time fields
  assert.equal('activeMs' in old || 'untimed' in old, false)
  assert.equal(activeOf(null), 0); assert.equal(activeOf(emptyBudget(0)), 0)
})
test('timerView: elapsed or the reason it is not shown, active, untimed turns, and active longer than elapsed', () => {
  assert.deepEqual(timerView(budget(), NOW), { elapsed: '01:00:00', active: '00:01:30', untimed: 0, activeExceeds: false })
  assert.equal(timerView(budget(), NOW - 2 * 3_600_000).anomaly, 'clock-back')
  assert.equal(timerView(null, NOW).anomaly, 'missing')
  assert.equal(timerView(budget({ activeMs: 2 * 3_600_000 }), NOW).activeExceeds, true)
  assert.equal(timerView(budget({ untimed: 2 }), NOW).untimed, 2)
})

// ---- schema -----------------------------------------------------------------------------------------------------------------
test('parseHistory: empty, ok, repaired (bad or duplicate records dropped one by one), malformed, newer', () => {
  assert.deepEqual(parseHistory(undefined), { status: 'empty', doc: null })
  assert.equal(parseHistory({ v: 1, salt: SALT, records: [rec(1, NOW)] }).status, 'ok')
  const r = parseHistory({ v: 1, salt: SALT, records: [rec(1, NOW), rec(1, NOW), { id: 'x' }, 'junk', { ...rec(2, NOW), turns: -1 }, { ...rec(3, NOW), end: 'crash' }, { ...rec(4, NOW), prompt: 'hello' }] })
  assert.equal(r.status, 'repaired'); assert.equal(r.dropped, 5); assert.deepEqual(r.doc.records.map((x) => x.id), [rec(1, NOW).id, rec(4, NOW).id])
  assert.equal('prompt' in r.doc.records[1], false, 'unknown fields are never carried over')
  for (const bad of ['text', [1], 5, { v: 1 }, { v: 1, salt: 'short', records: [] }, { v: 1, salt: SALT.toUpperCase(), records: [] }, { v: 0, salt: SALT, records: [] }, { salt: SALT, records: [] }]) assert.equal(parseHistory(bad).status, 'malformed', JSON.stringify(bad))
  assert.equal(parseHistory({ v: 2, anything: true }).status, 'newer')
  assert.equal(HISTORY_KEY, 'history'); assert.equal(HISTORY_VERSION, 1)
})
test('a record holds technical figures and opaque identifiers only: no session id, path, prompt or model name', () => {
  const r = recordFor({ salt: SALT, sessionId: 'session-4e1a', cwd: '/Users/someone/client-acme', budget: budget({ compactions: { total: 2, manual: 1, auto: 1, other: 0 } }), now: NOW, end: 'clear' })
  assert.deepEqual(Object.keys(r).sort(), ['activeMs', 'cacheRead', 'cacheWrite', 'compactions', 'elapsedMs', 'end', 'id', 'input', 'output', 'project', 'savedAt', 'startedAt', 'turns'])
  assert.equal(r.elapsedMs, 3_600_000); assert.equal(r.compactions, 2); assert.equal(r.end, 'clear')
  assert.match(r.id, /^[0-9a-f]{16}-[0-9a-z]+$/); assert.match(r.project, /^[0-9a-f]{16}$/)
  const raw = JSON.stringify(r)
  for (const s of ['session-4e1a', 'someone', 'client-acme', '/Users']) assert.ok(!raw.includes(s), s)
  assert.ok(validRecord(r))
  // stable for the same salt, different with another salt (Clear history makes a new one)
  assert.equal(projectIdOf(SALT, '/a'), projectIdOf(SALT, '/a')); assert.notEqual(projectIdOf(SALT, '/a'), projectIdOf('f'.repeat(32), '/a'))
  assert.notEqual(recordIdOf(SALT, 's', 1), recordIdOf(SALT, 's', 2), 'a /clear in the same session is a new conversation')
  assert.equal(recordFor({ salt: SALT, sessionId: 's', cwd: '/a', budget: budget({ turns: 0 }), now: NOW }), null, 'nothing to keep before a turn')
  assert.equal(recordFor({ salt: SALT, sessionId: '', cwd: '/a', budget: budget(), now: NOW }), null)
  assert.equal(recordFor({ salt: SALT, sessionId: 's', cwd: '', budget: budget(), now: NOW }), null)
})
test('upsert replaces the same conversation; prune keeps the retention period, 200 records and 256 KiB, and the current conversation', () => {
  let d = emptyDoc(SALT)
  d = upsert(d, rec(1, NOW)); d = upsert(d, { ...rec(1, NOW), turns: 9 }); assert.equal(d.records.length, 1); assert.equal(d.records[0].turns, 9)
  const many = { ...emptyDoc(SALT), records: [...Array.from({ length: 250 }, (_, k) => rec(k + 1, NOW - DAY)), rec(900, NOW - 40 * DAY), rec(901, NOW + 5 * DAY)] }
  const p = prune(many, NOW, 30, rec(900, 0).id)
  assert.equal(p.doc.records.length, MAX_RECORDS); assert.ok(p.doc.records.some((r) => r.id === rec(901, 0).id), 'a record dated in the future is kept')
  const aged = prune({ ...emptyDoc(SALT), records: [rec(1, NOW - 40 * DAY), rec(2, NOW - DAY)] }, NOW, 30)
  assert.deepEqual(aged.doc.records.map((r) => r.id), [rec(2, 0).id]); assert.equal(aged.removed, 1)
  const kept = prune({ ...emptyDoc(SALT), records: [rec(1, NOW - 40 * DAY)] }, NOW, 30, rec(1, 0).id)
  assert.equal(kept.doc.records.length, 1, 'the current conversation is never removed by age')
  const huge = { ...emptyDoc(SALT), records: Array.from({ length: 150 }, (_, k) => ({ ...rec(k + 1, NOW), id: `${'c'.repeat(16)}-${k.toString(36)}` })) }
  assert.ok(JSON.stringify(prune(huge, NOW, 30).doc).length <= MAX_BYTES)
  assert.ok(MAX_BYTES < 4_194_304 / 10, 'far below the host limit of one value')
  assert.ok(JSON.stringify({ ...emptyDoc(SALT), records: Array.from({ length: MAX_RECORDS }, (_, k) => recordFor({ salt: SALT, sessionId: `s${k}`, cwd: '/p', budget: budget({ turns: 999_999, input: 9e12, output: 9e12, cacheRead: 9e12, cacheWrite: 9e12, activeMs: 9e12 }), now: NOW, end: 'resume' })) }).length <= MAX_BYTES, '200 records of the largest kind fit')
})
test('options: history is off unless switched on; retention 1-365 days with a warning otherwise; defaults match the manifest', () => {
  assert.deepEqual(normalizeHistory({}), { enabled: false, days: DEFAULT_RETENTION_DAYS, warnings: [] })
  assert.equal(normalizeHistory({ history_enabled: true }).enabled, true); assert.equal(normalizeHistory({ history_enabled: 'yes' }).enabled, false)
  assert.equal(normalizeHistory({ history_days: 365 }).days, 365)
  for (const v of [0, 366, 1.5, 'x', -1]) assert.match(normalizeHistory({ history_days: v }).warnings[0], /^history_days must be a whole number from 1 to 365; using 30$/)
  const manifest = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).userConfig
  assert.equal(manifest.history_enabled.default, false); assert.equal(manifest.history_days.default, DEFAULT_RETENTION_DAYS)
  assert.equal(manifest.history_days.min, 1); assert.equal(manifest.history_days.max, 365)
  assert.equal(OPTION_DEFAULTS.history_enabled, false); assert.equal(OPTION_DEFAULTS.history_days, DEFAULT_RETENTION_DAYS)
  assert.match(manifest.history_enabled.description, /never prompts, responses, file names or paths/)
  assert.equal(SAVE_PERIOD_MS, 60_000)
})
test('save signature changes with every counter and not with time alone; summaries keep projects apart and leave the current one out', () => {
  const b = budget()
  assert.equal(saveSignature(b), saveSignature({ ...b }))
  for (const over of [{ turns: 4 }, { input: 11 }, { cacheRead: 41 }, { activeMs: 1 }, { since: 5 }, { compactions: { total: 1, manual: 1, auto: 0, other: 0 } }]) assert.notEqual(saveSignature(budget(over)), saveSignature(b), JSON.stringify(over))
  const mine = 'a'.repeat(16), other = 'd'.repeat(16)
  const d = { ...emptyDoc(SALT), records: [rec(1, NOW - 3000, mine), rec(2, NOW - 2000, mine), rec(3, NOW - 1000, other), rec(4, NOW, mine)] }
  const s = summarize(d, mine, rec(4, 0).id, 1)
  assert.equal(s.count, 2); assert.equal(s.otherProjects, 1); assert.equal(s.turns, 2); assert.equal(s.fresh, 12); assert.deepEqual(s.recent.map((r) => r.id), [rec(2, 0).id])
  assert.equal(summarize(null, null, null).count, 0)
  assert.match(newSalt(() => 0.5), /^[0-9a-f]{32}$/)
})

// ---- the History view, both languages ------------------------------------------------------------------------------------
const BASE = { ctx: { at: 1, tokens: 5000, window: 200000, percent: 3 }, turns: [], series: [], limits: [], cost: null, compactions: [], hidden: false, ac: null, cfg: DEFAULTS, composition: null, plain: false, budget: budget(), now: NOW }
const SUMMARY = { count: 3, elapsedMs: 9_000_000, activeMs: 1_200_000, turns: 40, fresh: 1_234_567, compactions: 2, otherProjects: 4, recent: [rec(1, NOW - DAY), rec(2, NOW - 2 * DAY)] }
const HSTATES = {
  off: { status: 'off', summary: null, total: 0 }, offSaved: { status: 'off', summary: null, total: 7 }, ok: { status: 'ok', summary: SUMMARY, total: 9 },
  empty: { status: 'empty', summary: { ...SUMMARY, count: 0, recent: [], otherProjects: 0 }, total: 0 }, repaired: { status: 'repaired', summary: SUMMARY, total: 9, dropped: 2 },
  newer: { status: 'newer', summary: null, total: 3 }, malformed: { status: 'malformed', summary: SUMMARY, total: 1 }, unreadable: { status: 'unreadable', summary: null, total: 0 },
  cleared: { status: 'cleared', summary: { ...SUMMARY, count: 0, recent: [], otherProjects: 0 }, total: 0, clearedSince: 1 },
}
test('History view in both languages, every state, Full/Sections/Strip: header and actions fit, Sections boxes fit, nothing leaks', () => {
  for (const lang of LANGS) for (const [columns, rows] of [[120, 40], [80, 40], [46, 11], [76, 11], [30, 40], [28, 8]]) for (const [name, history] of Object.entries(HSTATES)) for (const confirm of [false, true]) {
    const v = paneView({ ...BASE, lang, columns, rows, section: 'history', history, historyConfirm: confirm })
    const id = `${lang} ${columns}x${rows} ${name}${confirm ? ' confirm' : ''}`
    assert.ok(cellWidth(v.header.text) <= columns, `${id} header`)
    for (const row of v.actions) assert.ok(row.reduce((n, a) => n + cellWidth(a.label) + 4, 0) + row.length - 1 <= columns, `${id} actions`)
    for (const row of v.picker ?? []) assert.ok(row.reduce((n, c) => n + cellWidth(c.label) + 4, 0) + row.length - 1 <= columns, `${id} picker`)
    for (const l of v.lines) if (l.kind === 'title') assert.ok(cellWidth(l.text) <= Math.max(columns, 28), `${id} title ${l.text}`)
    assert.ok(v.actions[0].some((a) => a.id === 'handoff'), `${id} handoff first`)
    if (v.mode === 'sections' && !confirm) assert.ok(v.neededRows <= rows, `${id} fits (${v.neededRows})`)
    const t = v.lines.map((l) => l.text).join('\n')
    assert.ok(!/undefined|NaN|\$\{|\b(hist|time|card)\.[a-zA-Z]/.test(t), `${id}: ${t.slice(0, 200)}`)
    const ids = v.actions.flat().map((a) => a.id)
    if (confirm) assert.deepEqual(ids.filter((x) => x.startsWith('history-')), ['history-delete', 'history-keep'], id)
    else assert.equal(ids.includes('history-clear'), history.status !== 'unreadable' && history.total > 0, `${id} clear offered`)
    assert.ok(v.lines.some((l) => l.clock), `${id} the timer is on screen`); assert.equal(v.clock, true)
    const k = v.lines.findIndex((l) => l.kind === 'title' && /^(Recent|Recientes)$/.test(l.text))
    if (k >= 0) assert.equal(v.lines[k + 1]?.kind, 'row', `${id} the Recent title is never left without its rows`)
  }
})
test('the History view says what is saved, where and for how long (Full and Strip), and how to turn it on when it is off', () => {
  for (const lang of LANGS) {
    const v = paneView({ ...BASE, lang, columns: 100, rows: 40, section: 'history', history: HSTATES.off, historyDays: 14 }), t = v.lines.map((l) => l.text).join('\n')
    assert.match(t, lang === 'en' ? /Never prompts, responses, file names, paths or credentials/ : /Nunca prompts, respuestas, nombres de archivo, rutas ni credenciales/)
    assert.match(t, lang === 'en' ? /plugins\/store.*Kept 14 days, at most 200 conversations/ : /plugins\/store.*Se conserva 14 días, como máximo 200 conversaciones/)
    assert.match(t, /\/config context-guardian\.history_enabled=true/)
    const s = paneView({ ...BASE, lang, columns: 28, rows: 8, section: 'history', history: HSTATES.ok }).lines.map((l) => l.text).join('\n')
    assert.match(s, lang === 'en' ? /Never prompts/ : /Nunca prompts/)
  }
})
test('the default picker is unchanged; History joins it once history is on or something is saved; dashboards do not grow when history is off', () => {
  const labels = (h, section = 'tokens') => paneView({ ...BASE, columns: 76, rows: 11, section, history: h }).picker.flat().map((c) => c.label)
  assert.deepEqual(labels(undefined), ['Overview', '•Tokens', 'Composition', 'Limits', 'Compaction', 'Help'])
  assert.deepEqual(labels(HSTATES.off), ['Overview', '•Tokens', 'Composition', 'Limits', 'Compaction', 'Help'])
  assert.ok(labels(HSTATES.ok).includes('Hst')); assert.ok(labels(HSTATES.offSaved).includes('Hst'))
  assert.ok(labels(HSTATES.off, 'history').includes('•Hst'), 'the open section is always listed')
  assert.ok(PANE_SECTIONS.includes('history'))
  const full = (h) => paneView({ ...BASE, columns: 100, rows: 200, section: 'overview', history: h }).lines.map((l) => l.text)
  assert.ok(!full(HSTATES.off).some((x) => /^History/.test(x)), 'no History card when off'); assert.ok(full(HSTATES.ok).includes('History (this project)'))
  // the timer runs only where it is on screen
  for (const section of ['help', 'setup', 'overview', 'tokens', 'composition', 'compaction']) assert.equal(paneView({ ...BASE, columns: 76, rows: 11, section }).clock, false, section)
  assert.equal(paneView({ ...BASE, columns: 100, rows: 40, section: 'overview' }).clock, true, 'Full mode shows it in the Session card')
  assert.equal(paneView({ ...BASE, columns: 28, rows: 8, section: 'overview' }).clock, true, 'Strip mode shows it as a fact')
})
test('Phase 5 pure modules make no engine calls and use no timers, network or storage of their own', () => {
  for (const f of ['timer.ts', 'history.ts', 'hash.ts']) {
    const src = readFileSync(new URL(`../hooks/${f}`, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(!/\$\.|\bfetch\(|setTimeout|setInterval|localStorage|indexedDB|\brequire\(|from 'node:/.test(src), f)
  }
})

// ---- Codex P5-R1 corrections ---------------------------------------------------------------------------------------------------
test('R1 #4: a clock that moves back is recognised against the latest time seen, not only the start, and stays recognised', async () => {
  const { observeClock } = await import('../hooks/timer.ts')
  let b = { ...emptyBudget(NOW - 3_600_000) }
  b = observeClock(b, NOW)
  assert.deepEqual(elapsedOf(b.since, NOW - 5 * 60_000, b), { unavailable: 'clock-back' }, 'five minutes back after an hour is not read as 55 minutes')
  assert.deepEqual(elapsedOf(b.since, NOW + 1000, b), { ms: 3_601_000 })
  b = observeClock(b, NOW - 5 * 60_000)                                 // a turn completed while the clock was back
  assert.equal(b.clockBack, true); assert.equal(b.lastAt, NOW)
  assert.deepEqual(elapsedOf(b.since, NOW + 60_000, b), { unavailable: 'clock-back' }, 'it stays unavailable after the clock catches up')
  assert.equal(timerView(b, NOW + 60_000).anomaly, 'clock-back')
  assert.equal(observeClock(b, NOW - 1).lastAt, NOW); assert.equal(observeClock(b, NaN), b)
  const fresh = observeClock(emptyBudget(NOW), NOW + 10); assert.equal(fresh.clockBack, undefined)
  // a saved record never has a shorter elapsed than the latest time seen
  const r = recordFor({ salt: SALT, sessionId: 's', cwd: '/p', budget: { ...budget(), lastAt: NOW }, now: NOW - 600_000 })
  assert.equal(r.elapsedMs, 3_600_000)
})
test('R1 #5: saved times must be plausible dates (2000 to the last date JavaScript can show); the History view never throws on a date', () => {
  for (const t of [1e20, 8_640_000_000_000_001, 5, 946_684_799_999]) {
    assert.equal(validRecord({ ...rec(1, NOW), startedAt: t }), null, String(t)); assert.equal(validRecord({ ...rec(1, NOW), savedAt: t }), null, String(t))
  }
  assert.ok(validRecord({ ...rec(1, NOW), startedAt: 8_640_000_000_000_000, savedAt: 946_684_800_000 }))
  const sm = { ...SUMMARY, recent: [{ ...rec(1, NOW), startedAt: 1e20 }, { ...rec(2, NOW), startedAt: NaN }] }
  const v = paneView({ ...BASE, columns: 100, rows: 40, section: 'history', history: { status: 'ok', summary: sm, total: 2 } })
  assert.ok(v.lines.filter((l) => l.kind === 'row').every((l) => l.text.startsWith('—')))
})
test('R1 #6: with history off, the History view shows what an earlier session saved, read-only, with Clear history', () => {
  for (const lang of LANGS) {
    const v = paneView({ ...BASE, lang, columns: 100, rows: 40, section: 'history', history: { status: 'off', summary: SUMMARY, total: 9 } }), t = v.lines.map((l) => l.text).join('\n')
    assert.match(t, lang === 'en' ? /History is off/ : /historial está desactivado/); assert.match(t, lang === 'en' ? /3 earlier conversations/ : /3 conversaciones anteriores/)
    assert.ok(v.actions.flat().some((a) => a.id === 'history-clear'))
  }
  assert.ok(!paneView({ ...BASE, columns: 100, rows: 40, section: 'history', history: { status: 'off', summary: { ...SUMMARY, count: 0, recent: [] }, total: 0 } }).lines.some((l) => /No earlier conversation/.test(l.text)), 'no "saved as it goes" claim while off')
})

test('R2 #1: a clock behind the start is latched at the first turn; a later save never shortens a saved elapsed', async () => {
  const { observeClock } = await import('../hooks/timer.ts')
  const b = observeClock({ ...emptyBudget(NOW) }, NOW - 60_000)       // the first completed turn already sees the clock behind the start
  assert.equal(b.clockBack, true)
  assert.deepEqual(elapsedOf(b.since, NOW + 600_000, b), { unavailable: 'clock-back' }, 'not shown again after the clock catches up')
  const first = recordFor({ salt: SALT, sessionId: 's', cwd: '/p', budget: budget({ since: NOW - 600_000, lastAt: NOW - 540_000 }), now: NOW })        // 10 min
  const later = recordFor({ salt: SALT, sessionId: 's', cwd: '/p', budget: budget({ since: NOW - 600_000, lastAt: NOW - 540_000 }), now: NOW - 300_000 })  // clock 5 min back
  assert.equal(first.id, later.id)
  const d = upsert(upsert(emptyDoc(SALT), first), { ...later, end: 'exit' })
  assert.equal(d.records.length, 1); assert.equal(d.records[0].elapsedMs, 600_000); assert.equal(d.records[0].end, 'exit')
})

test('R3 #1: the pane tick watches the clock between turns: a step back is latched and stays latched; a new conversation starts afresh', async () => {
  const { seenNext, mergeSeen } = await import('../hooks/timer.ts')
  const b = observeLast(budget({ since: NOW - 3_600_000 }), NOW - 1_800_000)
  let s = seenNext(null, b, NOW)                                        // shown at 10:30 (half an hour after the last turn)
  assert.deepEqual(s, { since: b.since, at: NOW, back: false })
  s = seenNext(s, b, NOW - 300_000)                                     // 10:25: five minutes back, no turn in between
  assert.equal(s.back, true); assert.equal(s.at, NOW)
  s = seenNext(s, b, NOW + 600_000)                                     // caught up again
  assert.equal(s.back, true, 'sticky')
  const merged = mergeSeen(b, s)
  assert.equal(timerView(merged, NOW + 600_000).anomaly, 'clock-back')
  assert.equal(mergeSeen(b, { ...s, since: 1 }), b, 'a value of another conversation is ignored')
  assert.equal(seenNext({ since: 1, at: NOW + 9e9, back: true }, b, NOW).back, false, 'a new conversation starts afresh')
  assert.equal(recordFor({ salt: SALT, sessionId: 's', cwd: '/p', budget: mergeSeen(b, { since: b.since, at: NOW, back: false }), now: NOW - 600_000 }).elapsedMs, 3_600_000, 'a save uses the latest time the tick saw')
})
function observeLast(b, at) { return { ...b, lastAt: at } }
test('R3 #3: with history off, an explicit read that finds an unreadable or newer store says so (and that history is off)', () => {
  for (const [status, re] of [['unreadable', /store file could not be read or written/], ['newer', /saved by a newer Context Guardian/]]) {
    const v = paneView({ ...BASE, columns: 100, rows: 40, section: 'history', historyEnabled: false, history: { status, summary: null, total: status === 'newer' ? 3 : 0 } }), t = v.lines.map((l) => l.text).join('\n')
    assert.match(t, /History is off/); assert.match(t, re)
    assert.ok(!paneView({ ...BASE, columns: 100, rows: 200, section: 'overview', historyEnabled: false, history: { status, summary: null, total: 0 } }).lines.some((l) => l.text === 'History (this project)'), 'no dashboard card while off')
  }
})

test('R4 #1: the two clock observers (pane tick, turns) compare with each other: a step back between them is latched either way', async () => {
  const { seenNext, mergeSeen, observeClock } = await import('../hooks/timer.ts')
  const since = NOW - 3_600_000
  // tick at 10:30, pane hidden, a turn completes at 10:25 (clock back), clock catches up: turn.complete merges the tick's view first
  let b = { ...budget({ since }), lastAt: NOW - 1_800_000 }
  const tick = seenNext(null, b, NOW)
  b = observeClock(mergeSeen(b, tick), NOW - 300_000)
  assert.equal(b.clockBack, true)
  assert.equal(timerView(b, NOW + 600_000).anomaly, 'clock-back')
  // reverse: an old tick view, a newer turn, then the clock goes back during ticks
  let b2 = { ...budget({ since }), lastAt: NOW }
  const old = { since, at: NOW - 1_800_000, back: false }
  const s2 = seenNext(old, b2, NOW - 300_000)
  assert.equal(s2.back, true); assert.equal(s2.at, NOW)
  assert.equal(timerView(mergeSeen(b2, seenNext(s2, b2, NOW + 600_000)), NOW + 600_000).anomaly, 'clock-back', 'still latched after catching up')
})

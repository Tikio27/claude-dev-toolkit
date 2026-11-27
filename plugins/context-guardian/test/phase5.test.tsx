// vNext Phase 5 (session timer and history) and Phase 6 (history export), in Claude Code's own test host (`claude plugin test`). The clock
// is the kit's mock clock (it moves only when a test moves it); the store is an in-memory one that records every call; `ui.copy` is answered
// here and records what it was given. No request, no file, no process, no real clipboard. (Phase 6 shares this file, and so this file's
// worker, so that it adds no test process running next to the M7-05 timing test.)
import { expect, test, mock } from 'claude-code/testing'
import type { On } from 'claude-code'
import { projectIdOf } from '../hooks/history.ts'

const PANE = {
  plugin: 'context-guardian', component: 'Pane', requestId: 'context-guardian',
  props: { title: 'Context Guardian', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const
const USAGE = { input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 10000, cache_creation_input_tokens: 7500, model: 'claude-test' }
const FORBIDDEN = ['prompt.submit', 'session.send', 'session.append', 'session.compact', 'model.complete', 'model.fork', 'fs.read', 'fs.write', 'fs.list', 'config.set', 'store.keys', 'http.fetch', 'process.run'] as const

type Copy = { text: string; surface?: string }
type W = {
  sessionId: string; shown: boolean; panesCalls: number; toasts: string[]; forbidden: string[]
  copies: Copy[]; copyAnswer: { isCopied: true } | { isCopied: false; reason: 'no-surface' | 'no-clipboard' | 'refused' }
  store: Map<string, unknown>; ops: string[]; storeError?: Error; deleteError?: Error; hold?: Promise<void>
  clock: ReturnType<typeof mock.clock>
}
// The pane counts as shown only while a test has it mounted (as on a real surface), so the 1 s tick stops once it is unmounted instead of
// running through every simulated minute a test advances.
let current: W | null = null
function world(on: On, init: { now?: number; store?: Record<string, unknown> } = {}): W {
  const w: W = { sessionId: 'session-xyz', shown: false, panesCalls: 0, toasts: [], forbidden: [], copies: [], copyAnswer: { isCopied: true }, store: new Map(Object.entries(init.store ?? {})), ops: [], clock: mock.clock(on, { now: init.now ?? 1_793_000_000_000 }) }
  on('command.register', () => ({ value: { command: 'guardian' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } as never }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.id', () => ({ value: w.sessionId }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('turn.complete', (_, e) => ({ text: e.answer, ...(e.usage ? { usage: e.usage } : {}) }))
  on('ui.toast', (_, e) => { w.toasts.push(e.text); return { value: undefined } })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => { w.panesCalls++; return { value: [{ id: 'context-guardian', title: 'Context Guardian', isShown: w.shown, isFocused: false, isPlaced: true }] } })
  on('ui.close', () => undefined as never)
  on('ui.copy', (_, e) => { w.copies.push({ text: e.text, ...(e.surface ? { surface: e.surface } : {}) }); return { value: w.copyAnswer } })
  // The store, recording each call (a JSON round trip, as the host keeps it).
  on('store.get', async (_, e) => { w.ops.push(`get ${e.key}`); if (w.storeError) throw w.storeError; const v = w.store.get(e.key); const copy = v === undefined ? undefined : JSON.parse(JSON.stringify(v)); const h = w.hold; w.hold = undefined; if (h) await h; return { value: copy } })   // `hold` holds the next read only
  on('store.set', (_, e) => { w.ops.push(`set ${e.key}`); if (w.storeError) throw w.storeError; w.store.set(e.key, JSON.parse(JSON.stringify(e.value))); return { value: undefined } })
  on('store.delete', (_, e) => { w.ops.push(`delete ${e.key}`); if (w.storeError) throw w.storeError; if (w.deleteError) throw w.deleteError; w.store.delete(e.key); return { value: undefined } })
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })
  for (const name of FORBIDDEN) on(name as never, ((_: unknown) => { w.forbidden.push(name); return { deny: 'test: forbidden' } }) as never)
  // process.spawn streams, so the host takes only an async generator for it; this one records the call and refuses it, like the others.
  on('process.spawn' as never, (async function* () { w.forbidden.push('process.spawn'); return { deny: 'test: forbidden' } }) as never)
  current = w
  return w
}
const start = ($: any, cwd = '/Users/someone/secret-project') => $.session.start({ cwd, surface: 'terminal', isInteractive: true })
let seq = 0
const turn = ($: any, durationMs: number | null = 4200, turnId = `t${++seq}`) =>
  $.turn.complete({ answer: 'the private answer text', durationMs, isAborted: false, turnId, reason: 'answer', usage: USAGE } as never)
const paneAt = async ($: any, columns = 100, bodyRows = 60) => {
  if (current) current.shown = true
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, bodyColumns: columns, scroll: { offset: 0, bodyRows } } })
  return {
    find: (q: unknown) => ui.find(q), findAll: (q: unknown) => ui.findAll(q), press: (q: unknown) => ui.press(q),
    unmount: async () => { if (current) current.shown = false; return ui.unmount() },
  }
}
const texts = async (ui: any, re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text
const allText = async (ui: any) => (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('\n')
const sets = (w: W) => w.ops.filter((o) => o.startsWith('set ')).length
const doc = (w: W) => w.store.get('history') as { v: number; salt: string; records: Array<Record<string, unknown>> }

// ---- 5B: timer -------------------------------------------------------------------------------------------------------------
test('phase 5: the pane shows elapsed and active; it ticks once a second while shown and stops when the pane is hidden or closed', async ($, on) => {
  const w = world(on)
  await start($)
  await w.clock.advance(5_000); await turn($, 4200); await turn($, 3800)
  await w.clock.advance(5_000)
  const ui = await paneAt($)
  expect(await texts(ui, /^elapsed /)).toBe('elapsed 00:00:10 · active 00:00:08')
  await w.clock.advance(1_000)
  expect(await texts(ui, /^elapsed /)).toBe('elapsed 00:00:11 · active 00:00:08')
  await w.clock.advance(2_000)
  expect(await texts(ui, /^elapsed /)).toBe('elapsed 00:00:13 · active 00:00:08')
  // hidden behind another tab: the next tick sees it and stops; no more checks or redraws after that
  w.shown = false
  await w.clock.advance(1_000)
  const calls = w.panesCalls
  await w.clock.advance(10_000)
  expect(w.panesCalls).toBe(calls)
  await ui.unmount()
  // drawn again (shown): the clock starts again from the draw
  const again = await paneAt($)
  expect(await texts(again, /^elapsed /)).toBe('elapsed 00:00:24 · active 00:00:08')
  await w.clock.advance(1_000)
  expect(await texts(again, /^elapsed /)).toBe('elapsed 00:00:25 · active 00:00:08')
  await again.unmount()      // (a close by the person, which stops it at once through ui.close, cannot be sent by this kit; verified live)
  expect(w.ops).toEqual([])                                           // history off (default): the store is never touched
  expect(w.forbidden).toEqual([])
})

test('phase 5: Help and the guide do not run the clock; a turn without a usable length is not added and is named', async ($, on) => {
  const w = world(on)
  await start($); await turn($, null); await turn($, -5); await turn($, 2000)
  await $.command.run({ command: 'guardian', args: 'help' } as never)
  const help = await paneAt($)
  const before = w.panesCalls
  await w.clock.advance(5_000)
  expect(w.panesCalls).toBe(before)                                   // nothing ticks while Help is shown
  await help.unmount()
  await $.command.run({ command: 'guardian', args: 'overview' } as never)
  const ui = await paneAt($)
  expect(await texts(ui, /^elapsed /)).toBe('elapsed 00:00:05 · active 00:00:02')
  expect(await texts(ui, /without a reported length/)).toBe('2 turns without a reported length (not in active)')
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 5: the timer continues across a reload of the same session; /clear, resume and a new session start it again', async ($, on) => {
  const w = world(on)
  await start($); await w.clock.advance(60_000); await turn($, 30_000)
  const elapsed = async () => { const ui = await paneAt($); const t = await texts(ui, /^elapsed /); await ui.unmount(); return t }
  expect(await elapsed()).toBe('elapsed 00:01:00 · active 00:00:30')
  await start($)                                                      // Claude Code's reload: session.start again, same session id
  await w.clock.advance(1_000); await turn($, 1_000, 't1')
  await turn($, 1_000, 't1')                                          // a replayed turn is counted once, its length too
  expect(await elapsed()).toBe('elapsed 00:01:01 · active 00:00:31')
  await $.session.end({ reason: 'clear', sessionId: 'session-xyz' } as never)
  w.sessionId = 'session-2'
  await w.clock.advance(2_000)
  expect(await elapsed()).toBe('elapsed 00:00:02 · active 00:00:00')
  await turn($, 1_000); await $.session.end({ reason: 'resume', sessionId: 'session-2' } as never)
  expect(await elapsed()).toBe('elapsed 00:00:00 · active 00:00:00')
  w.sessionId = 'session-3'; await w.clock.advance(3_000); await start($)
  expect(await elapsed()).toBe('elapsed 00:00:00 · active 00:00:00')
  expect(w.ops).toEqual([])
  expect(w.forbidden).toEqual([])
})

// ---- 5C: history off --------------------------------------------------------------------------------------------------------
test('phase 5: history off (default): no store call in a whole session; /guardian history reads once and explains how to turn it on', async ($, on) => {
  const w = world(on, { store: { history: { v: 1, salt: 'a'.repeat(32), records: [] } } })
  await start($); await turn($); await w.clock.advance(180_000); await turn($); await w.clock.advance(180_000)
  await $.session.end({ reason: 'clear', sessionId: 'session-xyz' } as never)
  await turn($); await w.clock.advance(180_000)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-xyz' } as never)
  expect(w.ops).toEqual([])
  await $.command.run({ command: 'guardian', args: 'history' } as never)
  expect(w.ops).toEqual(['get history'])
  const ui = await paneAt($)
  expect(await texts(ui, /^History is off/)).toBe('History is off: nothing is saved.')
  expect(await texts(ui, /history_enabled=true/)).toBe('  /config context-guardian.history_enabled=true')
  expect(await texts(ui, /^Saved per conversation/)).toMatch(/Never prompts, responses, file names, paths or credentials/)
  expect(await texts(ui, /^Where: /)).toMatch(/plugins\/store.*Kept 30 days, at most 200 conversations/)
  await ui.unmount()
  expect(w.ops).toEqual(['get history'])
  expect(w.forbidden).toEqual([])
})

// ---- 5C/5D: history on ------------------------------------------------------------------------------------------------------
test('phase 5: history on: never written in turn.complete; at most one deferred save a minute, only when a counter changed; session.end saves', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on)
  await start($)
  await turn($); await turn($)
  expect(sets(w)).toBe(0)                                             // nothing written by the turns themselves
  await w.clock.advance(59_000); expect(sets(w)).toBe(0)
  await w.clock.advance(1_000); expect(sets(w)).toBe(1)               // the first deferred save
  await w.clock.advance(120_000); expect(sets(w)).toBe(1)             // nothing changed: no write
  await turn($); await w.clock.advance(60_000); expect(sets(w)).toBe(2)
  expect(doc(w).records).toHaveLength(1)                              // the same conversation, replaced in place
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-xyz' } as never)
  expect(sets(w)).toBe(3)
  const d = doc(w), r = d.records[0]!
  expect(d.v).toBe(1); expect(d.salt).toMatch(/^[0-9a-f]{32}$/)
  expect(Object.keys(r).sort()).toEqual(['activeMs', 'cacheRead', 'cacheWrite', 'compactions', 'elapsedMs', 'end', 'id', 'input', 'output', 'project', 'savedAt', 'startedAt', 'turns'])
  expect(r).toMatchObject({ turns: 3, activeMs: 12_600, elapsedMs: 240_000, input: 6, cacheWrite: 22_500, output: 12, cacheRead: 30_000, compactions: 0, end: 'exit' })
  const raw = JSON.stringify(d)
  for (const secret of ['secret-project', '/Users/someone', 'session-xyz', 'private answer', 'claude-test']) expect(raw.includes(secret)).toBe(false)
  expect(w.forbidden).toEqual([])
})

test('phase 5: a reload neither duplicates the record nor the counters; /clear makes a new record; projects are kept apart', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on)
  await start($); await turn($); await w.clock.advance(60_000)
  await start($)                                                      // reload: the save timer starts again
  await w.clock.advance(60_000)
  expect(doc(w).records).toHaveLength(1); expect(doc(w).records[0]!.turns).toBe(1)
  await $.session.end({ reason: 'clear', sessionId: 'session-xyz' } as never)
  expect(doc(w).records[0]!.end).toBe('clear')
  w.sessionId = 'session-2'; await turn($); await w.clock.advance(60_000)
  expect(doc(w).records).toHaveLength(2)
  const [a, b] = doc(w).records
  expect(a!.id === b!.id).toBe(false); expect(a!.project).toBe(b!.project)
  // a session in another project: its own project id; the first project's records are counted, never listed
  w.sessionId = 'session-3'; await start($, '/Users/someone/other'); await turn($); await w.clock.advance(60_000)
  expect(doc(w).records).toHaveLength(3); expect(doc(w).records[2]!.project === a!.project).toBe(false)
  await $.command.run({ command: 'guardian', args: 'history' } as never)
  const ui = await paneAt($)
  expect(await texts(ui, /earlier conversation|No earlier conversation/)).toBe('No earlier conversation of this project is saved yet; this one is saved as it goes.')
  expect(await texts(ui, /saved for other projects/)).toBe('2 saved for other projects (not shown)')
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 5: the History view lists earlier conversations of this project with their times', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on)
  await start($); await w.clock.advance(30_000); await turn($, 20_000); await w.clock.advance(30_000)
  await $.session.end({ reason: 'clear', sessionId: 'session-xyz' } as never)
  w.sessionId = 'session-2'
  await $.command.run({ command: 'guardian', args: 'history' } as never)
  const ui = await paneAt($)
  expect(await texts(ui, /earlier conversation/)).toBe('1 earlier conversation (last 30 days)')
  expect(await texts(ui, /^elapsed 00:01:00 · active 00:00:20$/)).toBeDefined()
  expect(await texts(ui, /^\d{4}-\d{2}-\d{2} {2}00:01:00 {2}active 00:00:20 {2}1 turn$/)).toBeDefined()
  expect(await ui.find({ key: 'history-clear' })).toBeDefined()
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 5: Clear history asks first; Keep changes nothing; Delete removes the one key and this conversation is not saved again', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on)
  await start($); await turn($); await w.clock.advance(60_000)
  await $.command.run({ command: 'guardian', args: 'history' } as never)
  let ui = await paneAt($)
  await ui.press({ key: 'history-clear' }); await ui.unmount()
  ui = await paneAt($)
  expect(await texts(ui, /^! Delete all/)).toBe('! Delete all 1 saved conversation, for every project? This cannot be undone.')
  await ui.press({ key: 'history-keep' }); await ui.unmount()
  expect(w.ops.filter((o) => o.startsWith('delete'))).toEqual([])
  ui = await paneAt($); expect(await texts(ui, /^! Delete all/)).toBeUndefined()
  await ui.press({ key: 'history-clear' }); await ui.unmount()
  ui = await paneAt($); await ui.press({ key: 'history-delete' }); await ui.unmount()
  expect(w.ops.filter((o) => o.startsWith('delete'))).toEqual(['delete history']); expect(w.store.has('history')).toBe(false)
  expect(w.toasts).toContain('Context Guardian history cleared.')
  ui = await paneAt($); expect(await texts(ui, /^History cleared/)).toBeDefined(); await ui.unmount()
  const before = sets(w)
  await turn($); await w.clock.advance(120_000)
  await $.session.end({ reason: 'clear', sessionId: 'session-xyz' } as never)
  expect(sets(w)).toBe(before)                                        // the cleared conversation is not written back
  w.sessionId = 'session-2'; await turn($); await w.clock.advance(60_000)
  expect(sets(w)).toBe(before + 1); expect(doc(w).records).toHaveLength(1)    // the next conversation is, with a new salt
  // `/guardian history clear` opens the confirmation directly
  await $.command.run({ command: 'guardian', args: 'history clear' } as never)
  ui = await paneAt($); expect(await texts(ui, /^! Delete all/)).toBeDefined(); await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 5: recovery: a malformed history starts again, a newer schema is left untouched, a store failure stops all writes', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on, { store: { history: 'not a history' } })
  await start($); await turn($); await w.clock.advance(60_000)
  expect(doc(w).v).toBe(1); expect(doc(w).records).toHaveLength(1)
  let ui = await paneAt($); expect(await allText(ui)).toMatch(/The saved history could not be read and was started again\./); await ui.unmount()
  const newer = { v: 2, salt: 'b'.repeat(32), records: [{ anything: 1 }], extra: 'future' }
  w.store.set('history', newer)
  await turn($); await w.clock.advance(60_000)
  expect(w.store.get('history')).toEqual(newer)                       // never written over
  ui = await paneAt($); expect(await allText(ui)).toMatch(/History was saved by a newer Context Guardian: it is left as it is and not shown\./); await ui.unmount()
  w.store.set('history', { v: 1, salt: 'c'.repeat(32), records: [] })
  w.storeError = new Error('store file … is malformed (JSON Parse error: Unexpected EOF)')
  await turn($); await w.clock.advance(60_000)
  const attempts = w.ops.length
  await turn($); await w.clock.advance(300_000)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-xyz' } as never)
  expect(w.ops.length).toBe(attempts)                                 // no retry loop after the failure
  ui = await paneAt($); expect(await allText(ui)).toMatch(/The store file could not be read or written; nothing is saved until Claude Code restarts/); expect(await allText(ui)).toMatch(/^! 2 issues: /m); await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 5: retention: records older than history_days and beyond 200 are removed when saving; bad records are dropped and said', { options: { history_enabled: true, history_days: 7 } }, async ($, on) => {
  const now = 1_793_000_000_000, DAY = 86_400_000
  const rec = (k: number, savedAt: number) => ({ id: `${'d'.repeat(16)}-${k.toString(36)}`, project: 'e'.repeat(16), startedAt: savedAt - 1000, savedAt, elapsedMs: 1000, activeMs: 500, turns: 1, input: 1, cacheWrite: 1, output: 1, cacheRead: 1, compactions: 0 })
  const records = [...Array.from({ length: 220 }, (_, k) => rec(k + 1, now - DAY)), rec(999, now - 30 * DAY), { id: 'bad' }, 'junk']
  const w = world(on, { now, store: { history: { v: 1, salt: 'f'.repeat(32), records } } })
  await start($); await turn($); await w.clock.advance(60_000)
  const d = doc(w)
  expect(d.records.length).toBe(200)
  expect(d.records.some((r) => r.id === `${'d'.repeat(16)}-${(999).toString(36)}`)).toBe(false)     // older than 7 days
  expect(d.records.every((r) => typeof r.id === 'string' && r.id !== 'bad')).toBe(true)
  expect(JSON.stringify(d).length < 256 * 1024).toBe(true)
  const ui = await paneAt($); expect(await allText(ui)).toMatch(/2 unreadable saved records were skipped/); await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 5: Spanish timer and History view', { options: { language: 'es', history_enabled: true } }, async ($, on) => {
  const w = world(on)
  await start($); await w.clock.advance(65_000); await turn($, 4_000)
  await $.command.run({ command: 'guardian', args: 'historial' } as never)
  const ui = await paneAt($)
  expect(await texts(ui, /^transcurrido /)).toBe('transcurrido 00:01:05 · activo 00:00:04')
  expect(await texts(ui, /^Historial \(este proyecto\)$/)).toBeDefined()
  expect(await texts(ui, /^Se guarda por conversación/)).toMatch(/Nunca prompts, respuestas/)
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

// ---- Codex P5-R1 corrections ---------------------------------------------------------------------------------------------------
test('phase 5 (R1 #2): a save that read the store before Clear history never writes it back; saves and the clear run one after another', { options: { history_enabled: true } }, async ($, on) => {
  const old = { v: 1, salt: 'a'.repeat(32), records: [{ id: `${'b'.repeat(16)}-1`, project: 'c'.repeat(16), startedAt: 1_792_000_000_000, savedAt: 1_792_900_000_000, elapsedMs: 1, activeMs: 1, turns: 1, input: 1, cacheWrite: 1, output: 1, cacheRead: 1, compactions: 0 }] }
  const w = world(on, { store: { history: old } })
  await start($); await turn($)
  await w.clock.advance(2_000)                                         // past the deferred first read (1.5 s after the start)
  let release!: () => void
  w.hold = new Promise<void>((r) => { release = r })
  await w.clock.advance(58_000)                                        // the deferred save starts and is held inside its store read
  expect(w.ops.filter((o) => o === 'get history').length >= 1).toBe(true)
  // The command's own read waits in the queue behind the held save (not awaited yet); the question is shown before that read.
  const cmd = $.command.run({ command: 'guardian', args: 'history clear' } as never)
  for (let i = 0; i < 5; i++) await w.clock.advance(1)
  const ui = await paneAt($); await ui.press({ key: 'history-delete' })
  release()
  await cmd
  for (let i = 0; i < 20 && !w.ops.includes('delete history'); i++) await w.clock.advance(1)
  await ui.unmount()
  expect(w.ops.filter((o) => o.startsWith('set ')).length).toBe(0)   // the held save saw the clear and did not write
  expect(w.ops.includes('delete history')).toBe(true); expect(w.store.has('history')).toBe(false)
  await turn($); await w.clock.advance(120_000)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-xyz' } as never)
  expect(w.store.has('history')).toBe(false)                          // nor is the cleared conversation saved later
  expect(w.forbidden).toEqual([])
})

test('phase 5 (R1 #1): the cleared conversation stays unsaved across a reload (the mark is its own state value)', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on)
  await start($); await turn($); await w.clock.advance(60_000)
  await $.command.run({ command: 'guardian', args: 'history clear' } as never)
  const ui = await paneAt($); await ui.press({ key: 'history-delete' }); await ui.unmount()
  for (let i = 0; i < 5; i++) await w.clock.advance(1)
  await start($)                                                       // reload: the history view state is rebuilt, the mark is kept
  await turn($); await w.clock.advance(120_000)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-xyz' } as never)
  expect(w.store.has('history')).toBe(false)
  expect(w.forbidden).toEqual([])
})

test('phase 5 (R1 #1): Clear history with the option off marks the conversation too', async ($, on) => {
  const w = world(on, { store: { history: { v: 1, salt: 'a'.repeat(32), records: [] } } })
  await start($); await turn($)
  await $.command.run({ command: 'guardian', args: 'history clear' } as never)
  const ui = await paneAt($); await ui.press({ key: 'history-delete' }); await ui.unmount()
  for (let i = 0; i < 5; i++) await w.clock.advance(1)
  expect(w.ops).toEqual(['get history', 'delete history'])           // (the mark it sets is the same state value the reload test above exercises)
  expect(w.toasts).toContain('Context Guardian history cleared.')
  expect(w.forbidden).toEqual([])
})

test('phase 5 (R1 #6, #7): with history off, /guardian history shows this project\'s earlier conversations read-only, without expired ones; nothing is written', async ($, on) => {
  const now = 1_793_000_000_000, DAY = 86_400_000, salt = 'd'.repeat(32), project = projectIdOf(salt, '/Users/someone/secret-project')
  const rec = (k: number, savedAt: number) => ({ id: `${'e'.repeat(16)}-${k}`, project, startedAt: savedAt - 60_000, savedAt, elapsedMs: 60_000, activeMs: 6_000, turns: 2, input: 1, cacheWrite: 1, output: 1, cacheRead: 0, compactions: 0 })
  const stored = { v: 1, salt, records: [rec(1, now - 40 * DAY), rec(2, now - 2 * DAY), rec(3, now - DAY)] }
  const w = world(on, { now, store: { history: stored } })
  await start($); await $.command.run({ command: 'guardian', args: 'history' } as never)
  const ui = await paneAt($)
  expect(await texts(ui, /^History is off/)).toBeDefined()
  expect(await texts(ui, /earlier conversation/)).toBe('2 earlier conversations (last 30 days)')        // the 40-day-old one is not listed
  expect(await texts(ui, /^elapsed 00:02:00 · active 00:00:12$/)).toBeDefined()
  await ui.unmount()
  expect(w.ops).toEqual(['get history']); expect(w.store.get('history')).toEqual(stored)
  expect(w.forbidden).toEqual([])
})

test('phase 5 (R1 #5): a record with an impossible date is dropped, and the History view still renders', { options: { history_enabled: true } }, async ($, on) => {
  const good = { id: `${'f'.repeat(16)}-1`, project: 'a'.repeat(16), startedAt: 1_792_990_000_000, savedAt: 1_792_999_000_000, elapsedMs: 1, activeMs: 1, turns: 1, input: 1, cacheWrite: 1, output: 1, cacheRead: 0, compactions: 0 }
  const w = world(on, { store: { history: { v: 1, salt: 'a'.repeat(32), records: [good, { ...good, id: `${'f'.repeat(16)}-2`, startedAt: 1e20 }, { ...good, id: `${'f'.repeat(16)}-3`, savedAt: 5 }] } } })
  await start($); await $.command.run({ command: 'guardian', args: 'history' } as never)
  const ui = await paneAt($)
  expect(await allText(ui)).toMatch(/2 unreadable saved records were skipped/)
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

// ---- Codex P5-R2 corrections ---------------------------------------------------------------------------------------------------
test('phase 5 (R2 #2): after a store failure, a reload restores the latch from state: no store call until Claude Code restarts', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on)
  await start($); await turn($)
  w.storeError = new Error('store file … is malformed')
  await w.clock.advance(60_000)
  w.storeError = undefined                                            // even if the file became readable, nothing is tried again
  const before = w.ops.length
  await start($)                                                       // the reload: module memory is reassigned from the state value
  await turn($); await w.clock.advance(180_000)
  await $.command.run({ command: 'guardian', args: 'history' } as never)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-xyz' } as never)
  expect(w.ops.length).toBe(before)
  const ui = await paneAt($); expect(await allText(ui)).toMatch(/The store file could not be read or written/); await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 5 (R2 #5): a malformed history is "replaced at the next save" until a save has replaced it', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on, { store: { history: 42 } })
  await start($); await $.command.run({ command: 'guardian', args: 'history' } as never)
  let ui = await paneAt($); expect(await allText(ui)).toMatch(/could not be read; it is replaced at the next save\./); await ui.unmount()
  expect(w.store.get('history')).toBe(42)
  await turn($); await w.clock.advance(60_000)
  ui = await paneAt($); expect(await allText(ui)).toMatch(/could not be read and was started again\./); await ui.unmount()
  expect(doc(w).v).toBe(1)
  expect(w.forbidden).toEqual([])
})

test('phase 5 (R3 #3): history off, /guardian history on an unreadable store: says it, makes one failed read only', async ($, on) => {
  const w = world(on)
  w.storeError = new Error('store file … is malformed')
  await start($); await $.command.run({ command: 'guardian', args: 'history' } as never)
  await $.command.run({ command: 'guardian', args: 'history' } as never)
  const ui = await paneAt($); const t = await allText(ui); await ui.unmount()
  expect(t).toMatch(/History is off/); expect(t).toMatch(/The store file could not be read or written/)
  expect(w.ops).toEqual(['get history'])                               // latched: the second open makes no call
  expect(w.forbidden).toEqual([])
})

test('phase 5 (R4 #3): overlapping history reads on an unreadable store make one failed call in all', async ($, on) => {
  const w = world(on)
  w.storeError = new Error('store file … is malformed')
  await start($)
  await Promise.all([$.command.run({ command: 'guardian', args: 'history' } as never), $.command.run({ command: 'guardian', args: 'history' } as never), $.command.run({ command: 'guardian', args: 'history clear' } as never)])
  expect(w.ops).toEqual(['get history'])
  expect(w.forbidden).toEqual([])
})

// ---- Phase 6: history export ---------------------------------------------------------------------------------------------------
const NOW6 = 1_793_000_000_000, DAY6 = 86_400_000
const CWD = '/Users/someone/secret-project'
const history = (cmd = 'history') => ({ command: 'guardian', args: cmd }) as never
const SALT6 = 'd'.repeat(32)
const MINE = projectIdOf(SALT6, CWD), OTHER = projectIdOf(SALT6, '/Users/someone/other-project')
const rec = (k: number, savedAt: number, project = MINE, over: Record<string, unknown> = {}) => ({ id: `${'e'.repeat(16)}-${k.toString(36)}`, project, startedAt: savedAt - 60_000, savedAt, elapsedMs: 60_000, activeMs: 6_000, turns: 2, input: 1, cacheWrite: 1, output: 1, cacheRead: 0, compactions: 0, end: 'exit', ...over })
const STORED = { v: 1, salt: SALT6, records: [rec(1, NOW6 - 40 * DAY6), rec(2, NOW6 - 2 * DAY6), rec(3, NOW6 - DAY6, OTHER), rec(4, NOW6 - 3_600_000), { id: 'bad' }] }
const SECRETS = [SALT6, 'secret-project', 'other-project', '/Users/someone', 'session-xyz', 'private answer', 'claude-test']

/** A strict RFC 4180 reader: a field is either unquoted (no quote, comma, CR or LF inside) or wholly quoted (quotes doubled inside, nothing
 *  after the closing quote but a comma or CRLF); records end with CRLF; a bare CR or LF outside quotes, or an unterminated quote, throws. */
function csvRows(s: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', state: 'start' | 'plain' | 'quoted' | 'after' = 'start', i = 0
  const end = () => { row.push(cell); cell = ''; state = 'start' }
  while (i < s.length) {
    const c = s[i]!
    if (state === 'quoted') { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i += 2; continue } state = 'after'; i++; continue } cell += c; i++; continue }
    if (c === ',') { end(); i++; continue }
    if (c === '\r') { if (s[i + 1] !== '\n') throw new Error(`bare CR at ${i}`); end(); rows.push(row); row = []; i += 2; continue }
    if (c === '\n') throw new Error(`bare LF at ${i}`)
    if (state === 'after') throw new Error(`text after a closing quote at ${i}`)
    if (c === '"') { if (state !== 'start') throw new Error(`quote inside an unquoted field at ${i}`); state = 'quoted'; i++; continue }
    cell += c; state = 'plain'; i++
  }
  if (state === 'quoted') throw new Error('unterminated quoted field')
  if (cell !== '' || row.length || state === 'after') throw new Error('last record not ended with CRLF')
  return rows
}

test('phase 6: Copy CSV copies this project\'s saved records once, to the surface pressed; retention and validation apply; nothing is written', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on, { store: { history: STORED } })
  await start($); await $.command.run(history())
  const before = JSON.stringify(w.store.get('history'))
  const ui = await paneAt($)
  await ui.press({ key: 'history-csv' })
  expect(w.copies).toHaveLength(1)
  expect(w.copies[0]!.surface).toBe('terminal')
  const rows = csvRows(w.copies[0]!.text)
  expect(w.copies[0]!.text.endsWith('\r\n')).toBe(true)
  expect(rows[0]).toEqual(['history_schema', 'record_id', 'project_id', 'started_at', 'saved_at', 'elapsed_ms', 'active_ms', 'turns', 'input_tokens', 'cache_write_tokens', 'output_tokens', 'cache_read_tokens', 'compactions', 'end'])
  expect(rows.slice(1).map((r) => r[1])).toEqual([`${'e'.repeat(16)}-2`, `${'e'.repeat(16)}-4`])     // the expired one (40 days) and the other project's are not exported
  expect(rows.slice(1).every((r) => r[0] === '1' && r[2] === MINE && r[13] === 'exit')).toBe(true)
  expect(rows[1]![4]).toBe(new Date(NOW6 - 2 * DAY6).toISOString())
  for (const s of SECRETS) expect(w.copies[0]!.text.includes(s)).toBe(false)
  await ui.unmount()
  const after = await paneAt($)
  expect(await texts(after, /^Copied /)).toBe('Copied 2 records of this project as CSV (0.4 KB) to the clipboard: paste it into a file. 1 unreadable record was left out.')
  await after.unmount()
  expect(w.ops.filter((o) => !o.startsWith('get '))).toEqual([])                // the export reads; it never writes or deletes
  expect(JSON.stringify(w.store.get('history'))).toBe(before)
  expect(w.forbidden).toEqual([])
})

test('phase 6: /guardian history export json with history off: one read, JSON with the schema, field definitions and counts; store untouched', async ($, on) => {
  const w = world(on, { store: { history: STORED } })
  await start($)
  const r = await $.command.run(history('history export json'))
  expect(w.ops).toEqual(['get history'])                                       // one read: the export's, which also refreshes the History view
  expect(w.copies).toHaveLength(1)
  const j = JSON.parse(w.copies[0]!.text)
  expect(j).toMatchObject({ format: 'context-guardian-history', export_version: 1, history_schema: 1, scope: 'this project', retention_days: 30, record_count: 2, skipped_invalid: 1, other_project_records: 1, exported_at: new Date(NOW6).toISOString() })
  expect(Object.keys(j.fields)).toEqual(['record_id', 'project_id', 'started_at', 'saved_at', 'elapsed_ms', 'active_ms', 'turns', 'input_tokens', 'cache_write_tokens', 'output_tokens', 'cache_read_tokens', 'compactions', 'end'])
  expect(j.records.map((x: any) => Object.keys(x))).toEqual([Object.keys(j.fields), Object.keys(j.fields)])
  expect(j.records[1]).toEqual({ record_id: `${'e'.repeat(16)}-4`, project_id: MINE, started_at: new Date(NOW6 - 3_660_000).toISOString(), saved_at: new Date(NOW6 - 3_600_000).toISOString(), elapsed_ms: 60_000, active_ms: 6_000, turns: 2, input_tokens: 1, cache_write_tokens: 1, output_tokens: 1, cache_read_tokens: 0, compactions: 0, end: 'exit' })
  for (const s of SECRETS) expect(w.copies[0]!.text.includes(s)).toBe(false)
  expect(String((r as { text?: string }).text)).toMatch(/^Copied 2 records of this project as JSON \([0-9.]+ KB\) to the clipboard: paste it into a file\. 1 unreadable record was left out\./)
  expect(String((r as { text?: string }).text).includes('{')).toBe(false)     // the transcript gets the outcome, never the exported text
  expect(w.store.get('history')).toEqual(STORED)
  expect(w.forbidden).toEqual([])
})

test('phase 6: nothing to export, or a clipboard that does not take it: nothing copied or written, and the view says why', async ($, on) => {
  const w = world(on, { store: { history: { v: 1, salt: SALT6, records: [rec(3, NOW6 - DAY6, OTHER)] } } })
  await start($)
  const a = await $.command.run(history('history export csv'))
  expect(w.copies).toHaveLength(0)
  expect(String((a as { text?: string }).text)).toMatch(/^Nothing to export: no conversation of this project is saved\./)
  w.store.set('history', STORED); w.copyAnswer = { isCopied: false, reason: 'no-clipboard' }
  const b = await $.command.run(history('history export'))                    // JSON when no format is named
  expect(w.copies).toHaveLength(1)
  expect(String((b as { text?: string }).text)).toMatch(/^Nothing was copied \(JSON\): no clipboard could be written on this screen\./)
  const ui = await paneAt($)
  expect(await texts(ui, /^Nothing was copied/)).toBe('Nothing was copied (JSON): no clipboard could be written on this screen.')
  await ui.unmount()
  expect(w.ops.filter((o) => !o.startsWith('get '))).toEqual([])
  expect(w.forbidden).toEqual([])
})

test('phase 6: newer and malformed histories are not exported (and not written, even with history on); an unreadable store is tried once', { options: { history_enabled: true } }, async ($, on) => {
  const newer = { v: 2, salt: SALT6, records: [], future: true }
  const w = world(on, { store: { history: newer } })
  await start($)
  const a = await $.command.run(history('history export csv'))
  expect(String((a as { text?: string }).text)).toMatch(/^Not exported: the history was saved by a newer Context Guardian\./)
  w.store.set('history', 'not a history')
  const b = await $.command.run(history('history export csv'))
  expect(String((b as { text?: string }).text)).toMatch(/^Not exported: the saved history could not be read\./)
  expect(w.copies).toHaveLength(0)
  expect(w.ops.filter((o) => !o.startsWith('get '))).toEqual([])
  expect(w.store.get('history')).toBe('not a history')
  w.storeError = new Error('store file is malformed'); w.ops.length = 0
  const c = await $.command.run(history('history export json'))
  expect(String((c as { text?: string }).text)).toMatch(/^Not exported: the store file could not be read\./)
  const d = await $.command.run(history('history export json'))
  expect(String((d as { text?: string }).text)).toMatch(/^Not exported: the store file could not be read\./)
  expect(w.ops).toEqual(['get history'])                                       // one failed call; the latch holds for every later one
  expect(w.copies).toHaveLength(0)
  expect(w.forbidden).toEqual([])
})

test('phase 6: an export waits behind a running save (one queue) and reads what that save wrote; nothing is exported by itself', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on, { store: { history: { v: 1, salt: SALT6, records: [rec(9, NOW6 - DAY6)] } } })
  await start($)
  await turn($); await turn($)
  await w.clock.advance(1_500)                                                 // the deferred first read
  await $.command.run(history())                                               // History open (its read): Copy CSV is offered
  let release!: () => void
  w.hold = new Promise<void>((r) => { release = r })
  await w.clock.advance(58_500)                                                // the deferred save reads (and is held there)
  const ui2 = await paneAt($)
  const pressed = ui2.press({ key: 'history-csv' })
  await w.clock.advance(10)
  expect(w.copies).toHaveLength(0)                                             // queued behind the held save: no read yet
  release()
  await pressed
  await w.clock.advance(10)
  await ui2.unmount()
  expect(w.ops.join(' ')).toMatch(/get history set history get history$/)     // the save reads and writes; then the export reads
  expect(w.copies).toHaveLength(1)
  expect(csvRows(w.copies[0]!.text)).toHaveLength(3)                           // the header, the earlier record and the conversation the save had just written
  // A whole session with history on and its timers running: no copy unless asked (the pane stays closed so the 1 s tick does not run).
  const copies = w.copies.length
  for (let i = 0; i < 5; i++) { await turn($); await w.clock.advance(60_000) }
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-xyz' } as never)
  expect(w.copies.length).toBe(copies)
  expect(w.forbidden).toEqual([])
})

test('phase 6: Spanish export outcome and buttons', { options: { language: 'es', history_enabled: true } }, async ($, on) => {
  const w = world(on, { store: { history: STORED } })
  await start($); await $.command.run(history())
  const ui = await paneAt($)
  expect(await ui.find({ type: 'Button', key: 'history-json' })).toBeDefined()
  await ui.press({ key: 'history-json' }); await ui.unmount()
  const again = await paneAt($)
  expect(await texts(again, /^Se copiaron /)).toBe(`Se copiaron 2 registros de este proyecto como JSON (${(w.copies[0]!.text.length / 1024).toFixed(1)} KB) al portapapeles: pégalo en un archivo. Se omitió 1 registro ilegible.`)
  await again.unmount()
  expect(w.forbidden).toEqual([])
})

// rc.3 (HIST-STALE-EXPORT-LINE): the "Copied …" line describes records; after a successful Clear history they are gone, so the line goes too.
test('rc.3: a successful Clear history removes the earlier export line; the records, the toast and the store agree', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on, { store: { history: STORED } })
  await start($); await $.command.run(history())
  let ui = await paneAt($); await ui.press({ key: 'history-json' }); await ui.unmount()
  expect(w.copies).toHaveLength(1)
  ui = await paneAt($); expect(await texts(ui, /^Copied /)).toBeDefined()
  await ui.press({ key: 'history-clear' }); await ui.unmount()
  ui = await paneAt($); await ui.press({ key: 'history-delete' }); await ui.unmount()
  expect(w.ops.filter((o) => o.startsWith('delete'))).toEqual(['delete history']); expect(w.store.has('history')).toBe(false)
  expect(w.toasts).toContain('Context Guardian history cleared.')
  ui = await paneAt($)
  expect(await texts(ui, /^History cleared/)).toBeDefined()
  expect(await texts(ui, /^Copied /)).toBeUndefined()                   // the stale export line is gone
  await ui.unmount()
  expect(w.copies).toHaveLength(1)                                     // clearing never copies anything
  expect(w.forbidden).toEqual([])
})

test('rc.3: a failed Clear history keeps the export line (the records are still there) and says the clear failed', { options: { history_enabled: true } }, async ($, on) => {
  const w = world(on, { store: { history: STORED } })
  await start($); await $.command.run(history())
  let ui = await paneAt($); await ui.press({ key: 'history-json' }); await ui.unmount()
  const exported = await (async () => { const v = await paneAt($); const t = await texts(v, /^Copied /); await v.unmount(); return t })()
  expect(exported).toBeDefined()
  w.deleteError = new Error('store: delete refused')
  ui = await paneAt($); await ui.press({ key: 'history-clear' }); await ui.unmount()
  ui = await paneAt($); await ui.press({ key: 'history-delete' }); await ui.unmount()
  expect(w.ops.filter((o) => o.startsWith('delete'))).toEqual(['delete history']); expect(w.store.has('history')).toBe(true)
  expect(w.toasts).not.toContain('Context Guardian history cleared.')
  expect(w.toasts).toContain('Context Guardian could not clear the history (the store file could not be written).')
  ui = await paneAt($); expect(await texts(ui, /^Copied /)).toBe(exported); await ui.unmount()
  expect(w.forbidden).toEqual([])
})

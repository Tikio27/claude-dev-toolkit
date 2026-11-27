// M7 optimization of turn.complete (engine test host, REAL hooks, simulated turns, no model). Pins the state transitions and the read/write ORDER
// after the call reduction: the history row and the observed totals are written together, the turn number comes from the history, and the alert
// flags are read only when they could change.
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

type Op = { op: 'get' | 'set'; key: string; value?: unknown }
type W = { ops: Op[]; toasts: string[]; failToast?: boolean; sets: Record<string, unknown[]>; deny: Record<string, number>; miss: Record<string, number>; attempts: Record<string, number>; hold?: { key: string; release?: () => void; taken: boolean } }
function world(on: On, w: W) {
  let now = 1_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('command.register', () => ({ value: { command: 'guardian' } })); on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } as never }))
  on('session.measure', (_, e) => ({ changed: e.changed })); on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('turn.complete', (_, e) => ({ text: e.answer, ...(e.usage ? { usage: e.usage } : {}) }))
  on('ui.toast', (_, e) => { if (w.failToast) throw new Error('toast failed'); w.toasts.push(e.text); return { value: undefined } })
  on('state.get' as never, (async ($: any, e: any, next: any) => { w.ops.push({ op: 'get', key: e.key }); return next(e) }) as never)
  on('state.set' as never, (async ($: any, e: any, next: any) => {
    w.attempts[e.key] = (w.attempts[e.key] ?? 0) + 1
    if ((w.deny[e.key] ?? 0) > 0) { w.deny[e.key]--; return { deny: 'injected write failure' } }                 // the write rejects
    if ((w.miss[e.key] ?? 0) > 0) { w.miss[e.key]--; return { value: { isSet: false, version: 0 } } }               // another writer beat this one (ifVersion miss)
    if (w.hold && w.hold.key === e.key && !w.hold.taken) { w.hold.taken = true; await new Promise<void>((r) => { w.hold!.release = r }) }   // park the first write of this key
    w.ops.push({ op: 'set', key: e.key, value: e.value }); (w.sets[e.key] ||= []).push(e.value); return next(e)
  }) as never)
}
const fresh = (): W => ({ ops: [], toasts: [], sets: {}, deny: {}, miss: {}, attempts: {} })
const start = ($: any) => $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
const U = (o: object = {}) => ({ input_tokens: 400, output_tokens: 100, cache_read_input_tokens: 5000, cache_creation_input_tokens: 200, ...o })
const NONE = Symbol('no usage')
const turn = ($: any, id: string, usage: unknown = U(), extra: object = {}) => $.turn.complete({ answer: 'done', durationMs: 900, isAborted: false, turnId: id, reason: 'answer', ...(usage !== NONE ? { usage } : {}), ...extra })
const last = (w: W, k: string) => (w.sets[k] ?? [])[(w.sets[k] ?? []).length - 1] as any
const keys = (ops: Op[], op: 'get' | 'set') => ops.filter((o) => o.op === op).map((o) => o.key)

test('M7-opt: turn numbers, history rows and observed totals are exactly what a separate counter produced (8 turns)', async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  for (let i = 1; i <= 8; i++) await turn($, `t${i}`)
  const rows = last(w, 'turns'); expect(rows.map((r: any) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  expect(rows[7].durationMs).toBe(900); expect(rows[7].aborted).toBe(false); expect(rows[7].usage.input).toBe(400)
  const b = last(w, 'budget'); expect(b.turns).toBe(8); expect(b.input).toBe(3200); expect(b.output).toBe(800); expect(b.cacheWrite).toBe(1600); expect(b.cacheRead).toBe(40000); expect(b.missing).toBe(0)
  expect(b.ids).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'])
  expect(w.ops.some((o) => o.key === 'turnCount')).toBe(false)            // the separate counter is gone: never read, never written
})

test('M7-opt: one turn.complete = one write of the history and one of the totals, nothing else; defaults read no alert flags and no context', async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  w.ops.length = 0; await turn($, 'a'); await turn($, 'b')
  const sets = keys(w.ops, 'set'); expect(sets.filter((k) => k === 'turns').length).toBe(2); expect(sets.filter((k) => k === 'budget').length).toBe(2); expect(sets.length).toBe(4)
  const gets = keys(w.ops, 'get'); expect(gets).not.toContain('budgetAlerts'); expect(gets).not.toContain('context'); expect(gets).not.toContain('turnCount')
  expect(gets.length).toBe(4)                                              // one read inside each of the four updates (2 turns x 2 atoms)
  // per atom, a write never lands before its own read
  for (const k of ['turns', 'budget']) { const seq = w.ops.filter((o) => o.key === k).map((o) => o.op).join(''); expect(seq).toBe('getsetgetset') }
})

test('M7-opt: context-token alert armed: the context figure and the flags are read, in that order, after both writes', { options: { alert_context_tokens: 150000 } }, async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  await $.session.measure({ context: { window: 200_000, tokens: 10_000, percent: 5 }, rateLimits: [], changed: ['context'] })
  w.ops.length = 0; await turn($, 'a')
  const order = w.ops.map((o) => `${o.op}:${o.key}`); const lastWrite = Math.max(order.lastIndexOf('set:turns'), order.lastIndexOf('set:budget'))
  const ci = order.indexOf('get:context'), fi = order.indexOf('get:budgetAlerts')
  expect(ci).toBeGreaterThan(lastWrite); expect(fi).toBeGreaterThan(ci); expect(w.toasts.filter((t) => /alert at/.test(t)).length).toBe(0)
})

test('M7-opt: session-token alert fires once, on the turn that reaches it; flags are read only from then on and never rewritten', { options: { alert_session_tokens: 1500 } }, async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  const flagSetsAtStart = (w.sets['budgetAlerts'] ?? []).length
  const seen: Array<{ id: string; flagReads: number; toasts: number }> = []
  for (let i = 1; i <= 5; i++) {
    const g0 = keys(w.ops, 'get').filter((k) => k === 'budgetAlerts').length, t0 = w.toasts.filter((t) => /fresh tokens observed/.test(t)).length
    await turn($, `t${i}`)       // each turn adds 400 + 200 + 100 = 700 fresh tokens: 700, 1400, 2100 (>= 1500 on the 3rd)
    seen.push({ id: `t${i}`, flagReads: keys(w.ops, 'get').filter((k) => k === 'budgetAlerts').length - g0, toasts: w.toasts.filter((t) => /fresh tokens observed/.test(t)).length - t0 })
  }
  expect(seen.map((s) => s.toasts)).toEqual([0, 0, 1, 0, 0])               // exactly once, on the third turn
  expect(seen.map((s) => s.flagReads)).toEqual([0, 0, 2, 1, 1])           // not read while the threshold is far; once it could matter: one read, plus the read inside the one update that sets the flag
  expect((w.sets['budgetAlerts'] ?? []).length - flagSetsAtStart).toBe(1); expect(last(w, 'budgetAlerts').session).toBe(true)
})

test('M7-opt: default compaction alert (3) still fires on the third compaction and not twice', async ($, on) => {
  const w = fresh(); world(on, w)
  const MSG = [{ role: 'user', text: 'summary', toolUses: [] }] as never
  let k = 0
  on('session.compact', () => ({ messages: MSG, tokensBefore: 90_000 + (k += 1), tokensAfter: 9_000 }) as never)   // distinct figures: a repeat is suppressed as a duplicate
  await start($)
  for (let i = 0; i < 4; i++) await $.session.compact({ trigger: 'manual', messages: MSG } as never)
  expect(w.toasts.filter((t) => /compactions? observed/.test(t)).length).toBe(1); expect(last(w, 'budget').compactions.total).toBe(4)
  const before = w.toasts.length; await turn($, 'after'); expect(w.toasts.length).toBe(before)
})

test('M7-opt: history is bounded by history_turns and the numbering keeps counting past the cap', { options: { history_turns: 3 } }, async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  for (let i = 1; i <= 10; i++) await turn($, `t${i}`)
  expect(last(w, 'turns').map((r: any) => r.n)).toEqual([8, 9, 10]); expect(last(w, 'budget').turns).toBe(10)
})

test('M7-opt: two turns completing at the same moment are both counted, numbered apart and written once each; a repeated turn id counts once', async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  await Promise.all([turn($, 'x1'), turn($, 'x2')])
  expect(last(w, 'turns').map((r: any) => r.n).sort()).toEqual([1, 2]); expect(last(w, 'budget').turns).toBe(2)
  await turn($, 'x1')                                                       // the same id again: budget ignores it (history still gets its row, as before)
  expect(last(w, 'budget').turns).toBe(2); expect(last(w, 'turns').map((r: any) => r.n)).toEqual([1, 2, 3])
})

test('M7-opt: /clear starts the numbering and the totals again, and the first turn after it is number 1', async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  for (let i = 1; i <= 3; i++) await turn($, `a${i}`)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } as never })
  expect(last(w, 'turns')).toEqual([])
  await turn($, 'b1'); expect(last(w, 'turns').map((r: any) => r.n)).toEqual([1]); expect(last(w, 'budget').turns).toBe(1)
})

test('M7-opt: subagent turns and turns without usage behave as before', async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  w.ops.length = 0; await turn($, 'sub', U(), { agentId: 'agent-1' }); expect(w.ops.length).toBe(0)
  await turn($, 'nousage', NONE); const b = last(w, 'budget'); expect(b.turns).toBe(1); expect(b.missing).toBe(1)
  expect(last(w, 'turns')[0].usage).toBeUndefined()
})

test('M7-opt: a failing toast during an alert never breaks the turn; both writes landed first, the flag is set so the alert is not repeated', { options: { alert_session_tokens: 1000 } }, async ($, on) => {
  const w = fresh(); world(on, w)
  await start($)
  w.failToast = true
  const big = U({ input_tokens: 1200 })
  const r = await turn($, 'f1', big); expect(r.text).toBe('done')
  expect(last(w, 'turns').length).toBe(1); expect(last(w, 'budget').turns).toBe(1); expect(last(w, 'budgetAlerts').session).toBe(true)
  w.failToast = false; const before = w.toasts.length
  await turn($, 'f2', big); expect(w.toasts.length).toBe(before)       // flag already set: no second attempt
})

// ---- State consistency (final M7 review). The engine versions each atom and `update` retries a lost race; it offers NO write across two atoms. ----

test('M7-cons: the history row lands before the totals (no cross-atom atomicity); the final state is complete once both are done', async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  w.hold = { key: 'budget', taken: false }; w.ops.length = 0
  const p = turn($, 'a'); await new Promise((r) => setTimeout(r, 60))
  expect(w.ops.filter((o) => o.op === 'set').map((o) => o.key)).toEqual(['turns'])      // a reader now sees the row without its totals: a window, as before this change (the old counter-then-row-then-totals order had it too)
  expect(last(w, 'budget').turns).toBe(0)
  w.hold.release!(); await p
  expect(last(w, 'turns').length).toBe(1); expect(last(w, 'budget').turns).toBe(1)
})

test('M7-cons: overlapping events with the first totals write parked: both turns are counted once, numbered apart, and the parked write retried', async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  w.hold = { key: 'budget', taken: false }
  const p1 = turn($, 'a'); await new Promise((r) => setTimeout(r, 60))
  const p2 = turn($, 'b'); await new Promise((r) => setTimeout(r, 60))
  const before = w.attempts['budget']; w.hold.release!(); await Promise.all([p1, p2])
  expect(last(w, 'turns').map((r: any) => r.n)).toEqual([1, 2]); expect(last(w, 'budget').turns).toBe(2); expect([...last(w, 'budget').ids].sort()).toEqual(['a', 'b'])
  expect(w.attempts['budget']).toBeGreaterThan(before)                                  // the parked write lost the version race and was re-applied on the newer value
})

test('M7-cons: lost version races are retried until they land, on either atom, without double counting', async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  w.miss['budget'] = 3; w.miss['turns'] = 2
  await turn($, 'a'); await turn($, 'b')
  expect(last(w, 'turns').map((r: any) => r.n)).toEqual([1, 2]); expect(last(w, 'budget').turns).toBe(2)
})

test('M7-cons: a write that keeps losing gives up after a bounded number of tries, the hook still answers, and the next turn is counted normally', async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  w.miss['budget'] = 100_000; const a0 = w.attempts['budget'] ?? 0
  const r = await turn($, 'a'); expect(r.text).toBe('done')
  expect(w.attempts['budget']! - a0).toBeLessThan(200)
  expect(last(w, 'turns').length).toBe(1)                                               // the row landed
  expect(last(w, 'budget').turns).toBe(0)                                               // the totals missed that turn (observe-only loss, same as before)
  w.miss['budget'] = 0; await turn($, 'b'); expect(last(w, 'budget').turns).toBe(1); expect(last(w, 'turns').map((x: any) => x.n)).toEqual([1, 2])
})

test('M7-cons: totals write rejected: the row stays, the alert check is skipped, nothing throws, the next turn recovers', { options: { alert_session_tokens: 1000 } }, async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  w.deny['budget'] = 1
  const r = await turn($, 'a', U({ input_tokens: 1200 })); expect(r.text).toBe('done')
  expect(last(w, 'turns').map((x: any) => x.n)).toEqual([1]); expect(last(w, 'budget').turns).toBe(0); expect(w.toasts.filter((t) => /fresh tokens/.test(t)).length).toBe(0)
  await turn($, 'b', U({ input_tokens: 1200 }))
  expect(last(w, 'budget').turns).toBe(1); expect(w.toasts.filter((t) => /fresh tokens/.test(t)).length).toBe(1)
})

test('M7-cons: history write rejected: the only partial state new to this change is that the totals DO count the turn (the alert uses the totals alone, so it is evaluated on the next turn)', { options: { alert_session_tokens: 1000 } }, async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  w.deny['turns'] = 1
  const r = await turn($, 'a', U({ input_tokens: 1200 })); expect(r.text).toBe('done')
  expect(w.sets['turns']).toBeUndefined(); expect(last(w, 'budget').turns).toBe(1); expect(w.toasts.filter((t) => /fresh tokens/.test(t)).length).toBe(0)
  await turn($, 'b', U({ input_tokens: 1200 }))
  expect(last(w, 'turns').map((x: any) => x.n)).toEqual([1])                           // numbering has no gap: it follows the history itself
  expect(last(w, 'budget').turns).toBe(2); expect(w.toasts.filter((t) => /fresh tokens/.test(t)).length).toBe(1)   // fires once, with the complete totals
})

test('M7-cons: the alert evaluation reads the totals this event wrote, never the history', { options: { alert_session_tokens: 1000 } }, async ($, on) => {
  const w = fresh(); world(on, w); await start($)
  w.ops.length = 0; await turn($, 'a', U({ input_tokens: 1200 }))
  const order = w.ops.map((o) => `${o.op}:${o.key}`)
  expect(order.filter((o) => o === 'get:turns').length).toBe(1)                          // only the read inside the history update itself
  expect(order.filter((o) => o === 'get:budget').length).toBe(1)                         // only the read inside the totals update itself: the check reuses the written value
  expect(w.toasts.filter((t) => /fresh tokens/.test(t)).length).toBe(1)
})

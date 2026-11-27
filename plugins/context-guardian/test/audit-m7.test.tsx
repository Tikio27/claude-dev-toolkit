// M7 audit (reliability and performance) for Context Guardian, in Claude Code's own engine test host with the REAL hook implementations.
// The "turns" are SIMULATED events delivered to the hooks; no model is involved. Timings include the host's dispatch and the stub engine
// beneath the mod, so they are an upper bound on the plugin's own cost.
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const FORBIDDEN = ['prompt.submit', 'session.send', 'session.append', 'session.compact', 'model.complete', 'model.fork', 'fs.read', 'fs.write', 'fs.list', 'process.spawn', 'store.get', 'store.set', 'http.fetch'] as const
type W = { toasts: string[]; forbidden: string[]; failToast?: boolean; failUsage?: boolean; failOpen?: boolean; breakdown?: unknown }
const PANE = { plugin: 'context-guardian', component: 'Pane', requestId: 'context-guardian', props: { title: 'Context Guardian', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} } } as const
const BAND = { plugin: 'context-guardian', component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} } } as const

function world(on: On, w: W = { toasts: [], forbidden: [] }): W {
  let now = 1_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('command.register', () => ({ value: { command: 'guardian' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', async (_, e) => {
    if (w.failUsage) throw new Error('engine down')
    const base = { startedAt: 0, context: { window: 200000 }, rateLimits: [] }
    return { value: { ...base, context: { ...base.context, ...(e?.breakdown && w.breakdown !== undefined ? { breakdown: w.breakdown } : {}) } } as never }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('turn.complete', (_, e) => ({ text: e.answer, ...(e.usage ? { usage: e.usage } : {}) }))
  on('ui.toast', (_, e) => { if (w.failToast) throw new Error('toast failed'); w.toasts.push(e.text); return { value: undefined } })
  on('ui.open', (_, e) => { if (w.failOpen) throw new Error('cannot open pane'); return { value: { isPlaced: true } } })
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('prompt.fill', (_, e) => ({ isFilled: true, text: e.text, cursor: e.text.length }))
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })
  for (const name of FORBIDDEN) {
    if (name === 'process.spawn') { on(name, (async function* () { w.forbidden.push(name); return { deny: 'forbidden' } }) as never); continue }
    on(name as never, ((_: unknown) => { w.forbidden.push(name); return { deny: 'forbidden' } }) as never)
  }
  return w
}
const start = ($: any) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
const measure = ($: any, context: object, extra: object = {}) => $.session.measure({ context, rateLimits: [], changed: ['context'], ...extra })
const turn = ($: any, usage?: unknown, extra: object = {}) => $.turn.complete({ answer: 'done', durationMs: 1200, isAborted: false, turnId: `t${Math.random()}`, reason: 'answer', ...(usage !== undefined ? { usage } : {}), ...extra })
const BAD = /NaN|Infinity|undefined|\[object|null%/
async function screenHasBad($: any) { for (const c of [PANE, BAND]) { const ui = await $.ui.mount({ ...c, surface: 'terminal' }); const bad = await ui.find({ type: 'Text', text: BAD }); await ui.unmount(); if (bad) return bad.text as string } return undefined }
const stats = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const q = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!; return { n: a.length, median_ms: +q(0.5).toFixed(3), p95_ms: +q(0.95).toFixed(3), max_ms: +s[s.length - 1]!.toFixed(3) } }

// ---------------- performance ----------------
for (const N of [60, 300]) {
  test(`perf: session.measure and turn.complete over ${N} simulated turns (real hooks, warm-up excluded)`, async ($, on) => {
    const w = world(on); await start($)
    const m: number[] = [], t: number[] = []
    for (let i = 0; i < N + 5; i++) {
      const tokens = 10_000 + (i * 2_900) % 190_000                                  // sweeps through warn and critical repeatedly
      const t0 = performance.now(); await measure($, { window: 200_000, tokens, percent: Math.round(tokens / 2000) }, { rateLimits: [{ kind: 'five_hour', percentUsed: i % 100, resetsAt: '2026-10-23T22:40:00.000Z' }], cost: { usd: i * 0.003 } }); const t1 = performance.now()
      await turn($, { input_tokens: 2, output_tokens: 400 + i, cache_read_input_tokens: 10_000 + i * 50, cache_creation_input_tokens: 1_500, model: 'claude-test' }); const t2 = performance.now()
      if (i >= 5) { m.push(t1 - t0); t.push(t2 - t1) }
    }
    const sm = stats(m), tc = stats(t)
    console.log('M7PERF ' + JSON.stringify({ simulatedTurns: N, session_measure: sm, turn_complete: tc, toastsEmitted: w.toasts.length }))
    expect(sm.median_ms).toBeLessThanOrEqual(25); expect(tc.median_ms).toBeLessThanOrEqual(10); expect(w.forbidden).toEqual([])
  })
}

// ---------------- fault injection ----------------
test('fault: malformed measurements never throw out of the hook and never reach the screen as NaN/undefined', async ($, on) => {
  const w = world(on); await start($)
  const bads: unknown[] = [{ tokens: NaN, window: 200000, percent: NaN }, { tokens: -5, window: 0, percent: -1 }, { tokens: 'lots', window: '200k', percent: '10%' }, { tokens: Infinity, window: Infinity, percent: Infinity }, { tokens: 1e300, window: 1, percent: 1e308 }, { tokens: null, window: null, percent: null }, {}, { window: 200000 }, [], 'ctx', 5, null, undefined]
  for (const c of bads) { await $.session.measure({ context: c, rateLimits: [], changed: ['context'] }); expect(await screenHasBad($)).toBeUndefined() }
  const rls: Array<[string, unknown]> = [['string', 'x'], ['number', 5], ['[null]', [null]], ['[{}]', [{}]], ['kind only (no percentUsed)', [{ kind: 'five_hour' }]], ['percentUsed string', [{ kind: 'five_hour', percentUsed: 'many' }]], ['percentUsed NaN', [{ kind: 'five_hour', percentUsed: NaN }]], ['kind is a number', [{ kind: 5, percentUsed: 5 }]], ['resetsAt is an object', [{ kind: 'seven_day', percentUsed: 5, resetsAt: {} }]], ['10,000-character kind', [{ kind: 'x'.repeat(10_000), percentUsed: 5 }]]]
  // M7-08 (fixed): malformed rate-limit entries are validated where they are stored. Nothing malformed is drawn, nothing is unbounded, and the pane hook never throws.
  for (const [label, r] of rls) {
    await $.session.measure({ context: { window: 200000, tokens: 1000, percent: 1 }, rateLimits: r, changed: ['context'] })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' }); const rl = await ui.find({ type: 'Text', text: /rate limit/ }); const eng = await ui.find({ type: 'Text', text: /^engine$/ }); await ui.unmount()
    const txt = String(rl?.text ?? '')
    expect(eng, `${label}: the pane hook must not be skipped`).toBeUndefined(); expect(BAD.test(txt), `${label}: ${txt.slice(0, 60)}`).toBe(false); expect(txt.length, `${label}: bounded label`).toBeLessThanOrEqual(120)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' }); expect(await band.find({ type: 'Text', text: /^CTX/ })).toBeDefined(); await band.unmount()
  }
  await $.session.measure({ context: { window: 200000, tokens: 1000, percent: 1 }, rateLimits: [], changed: ['context'] })
  for (const c of [{ usd: 'free' }, { usd: -1 }, { usd: Infinity }, 'x', 5]) { await $.session.measure({ context: { window: 200000, tokens: 1000, percent: 1 }, rateLimits: [], cost: c, changed: ['context'] }); expect(await screenHasBad($)).toBeUndefined() }
  expect(w.forbidden).toEqual([])
})

test('fault: malformed turn usage is dropped or sanitised, never summed into NaN/Infinity', async ($, on) => {
  const w = world(on); await start($); await measure($, { window: 200000, tokens: 5000, percent: 3 })
  const bads: unknown[] = [{ input_tokens: NaN, output_tokens: 1 }, { input_tokens: -100, output_tokens: 5 }, { input_tokens: '5', output_tokens: '5' }, { input_tokens: Infinity, output_tokens: Infinity }, { input_tokens: 1e300, output_tokens: 1e300, cache_read_input_tokens: 1e300 }, { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 'x', cache_creation_input_tokens: NaN }, {}, [], 'usage', 7, null]
  for (const u of bads) { await turn($, u); expect(await screenHasBad($)).toBeUndefined() }
  for (const extra of [{ durationMs: NaN }, { durationMs: -1 }, { durationMs: 'slow' }, { isAborted: 'yes' }, { turnId: undefined }, { turnId: 5 }, { turnId: 'x'.repeat(100_000) }, { agentId: 'sub' }]) { await turn($, { input_tokens: 2, output_tokens: 2 }, extra); expect(await screenHasBad($)).toBeUndefined() }
  expect(w.forbidden).toEqual([])
})

test('fault: the engine usage read fails at start and later: the band says so, and recovers on the next measurement', async ($, on) => {
  const w = world(on); w.failUsage = true; await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' }); expect(await ui.find({ type: 'Text', text: /^CTX/ })).toBeDefined(); await ui.unmount()
  w.failUsage = false; await measure($, { window: 200000, tokens: 40000, percent: 20 })
  const ui2 = await $.ui.mount({ ...BAND, surface: 'terminal' }); expect((await ui2.find({ type: 'Text', text: /^CTX 20%/ }))?.text).toBeDefined(); await ui2.unmount()
})

test('fault: a failing toast must not drop the rest of that measurement (rate limits and cost still recorded)', async ($, on) => {
  const w = world(on); w.failToast = true; await start($).catch(() => undefined)
  await measure($, { window: 200000, tokens: 190000, percent: 95 }, { rateLimits: [{ kind: 'five_hour', percentUsed: 42, resetsAt: '2026-10-23T22:40:00.000Z' }], cost: { usd: 1.23 } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const rl = await ui.find({ type: 'Text', text: /5-hour rate limit 42% used/ }); const cost = await ui.find({ type: 'Text', text: /session cost \$1\.23/ }); await ui.unmount()
  expect(rl).toBeDefined(); expect(cost).toBeDefined()
})

test('fault: malformed breakdowns (huge, hostile labels, wrong types) are bounded and sanitised', async ($, on) => {
  const w = world(on); await start($)
  const hostile = Array.from({ length: 5000 }, (_, i) => ({ name: i % 3 === 0 ? '\u001b[31m' + 'A'.repeat(500) + '\u0007' : { toString() { throw new Error('boom') } }, tokens: i % 5 === 0 ? 'many' : i, kind: i % 2 ? 'used' : 'weird' }))
  for (const b of [hostile, { categories: hostile }, { categories: 'x' }, { categories: [null, 1, 'a', [], {}] }, 'breakdown', 5, { autoCompactThreshold: NaN, rawMaxTokens: 'big', isAutoCompactEnabled: 'yes' }, { isAutoCompactEnabled: true, autoCompactThreshold: -1, rawMaxTokens: 0, categories: hostile }]) {
    w.breakdown = b; await measure($, { window: 200000, tokens: 5000 + Math.floor(Math.random() * 100), percent: 3 }); await turn($, { input_tokens: 2, output_tokens: 2 })
    expect(await screenHasBad($)).toBeUndefined()
  }
  expect(w.forbidden).toEqual([])
})

// rc.3 (TIMING-TESTS): 2,000 sequential measurements can outlast the kit's default 5 s per test on a loaded machine. That limit is a harness
// timeout, not a performance threshold (as for M7-05), so this test gets 30 s and logs its elapsed time; the functional assertion is unchanged.
test('fault: threshold oscillation does not spam alerts (1,000 measurements around the lines)', { timeoutMs: 30_000 }, async ($, on) => {
  const w = world(on); await start($)
  const t0 = performance.now()
  for (let i = 0; i < 1000; i++) { const pct = 59 + (i % 3); await measure($, { window: 200000, tokens: pct * 2000, percent: pct }) }
  for (let i = 0; i < 1000; i++) { const pct = 79 + (i % 3); await measure($, { window: 200000, tokens: pct * 2000, percent: pct }) }
  console.log('M7ALERTS toasts for 2,000 oscillating measurements: ' + w.toasts.length + ' (elapsed ' + Math.round(performance.now() - t0) + ' ms)')
  expect(w.toasts.length).toBeLessThanOrEqual(4)
})

// rc.3 (TIMING-TESTS): shown in G2 to fail only on the kit's 5 s harness timeout under load (functional assertions unchanged).
test('fault: state stays bounded after 600 turns (history cap) and the pane still renders', { timeoutMs: 30_000 }, async ($, on) => {
  const w = world(on); await start($)
  for (let i = 0; i < 600; i++) { await measure($, { window: 200000, tokens: 1000 + i, percent: 1 }); await turn($, { input_tokens: 2, output_tokens: 5, cache_read_input_tokens: 100 }) }
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' }); const row = await ui.find({ type: 'Text', text: /^\s*600\s/ }); const first = await ui.find({ type: 'Text', text: /^\s*1\s+\d/ }); await ui.unmount()
  expect(row).toBeDefined(); expect(first).toBeUndefined()                          // the table keeps the most recent rows only (default 50)
  expect(w.forbidden).toEqual([])
})

test('fault: pane/command failures do not break the band or the next measurement', async ($, on) => {
  const w = world(on); w.failOpen = true; await start($)
  const r: any = await $.command.run({ command: 'guardian', args: '' } as never).catch((e: Error) => ({ threw: e.message }))
  await measure($, { window: 200000, tokens: 50000, percent: 25 })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' }); const t = await ui.find({ type: 'Text', text: /^CTX 25%/ }); await ui.unmount()
  console.log('M7CMD guardian with a failing ui.open returned: ' + JSON.stringify(r).slice(0, 120)); expect(t).toBeDefined()
})

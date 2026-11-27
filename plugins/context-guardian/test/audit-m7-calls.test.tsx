// M7-05 investigation (offline, test host, REAL hook implementations; the "turns" are simulated events, not model turns).
// Counts the engine API calls each hook makes (state reads and writes, clock, usage, toast) and measures hook duration while a known extra latency
// is injected into every engine call. The slope against that latency is the number of engine calls that run one after another. These are measurements
// of the plugin's work and of how it scales with engine-call latency; they are NOT the live engine's latency and do not decide the live gate.
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const BREAKDOWN = { isAutoCompactEnabled: true, autoCompactThreshold: 167000, rawMaxTokens: 200000, autocompactSource: 'model-default', categories: [{ name: 'System prompt', tokens: 3000, kind: 'used' }, { name: 'Messages', tokens: 9000, kind: 'used' }, { name: 'Free space', tokens: 150000, kind: 'free' }] }
type Probe = { counts: Record<string, number>; delayMs: number; wave?: Wave }
const delay = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : undefined)
// rc.3 (TIMING-TESTS): a timer-batched measure of the same property that does not depend on how long a call takes. In wave mode every
// engine call is held; 20 ms after the first held call, one timer releases all calls held at that moment and counts one wave. A call that
// depends on another cannot be issued before that one is released, so two dependent calls never share a wave: the count cannot fall below
// the dependent chain. Assumption: calls issued together reach the host within 20 ms. If a loaded machine breaks it, an independent call
// lands in a later wave and the count rises, so the check can fail spuriously but never pass wrongly. Observed in G2 under load: exact.
type Wave = { on: boolean; count: number; pending: Array<() => void>; timer: ReturnType<typeof setTimeout> | null; ms: number }
const gate = (w: Wave) => new Promise<void>((r) => {
  w.pending.push(r)
  if (!w.timer) w.timer = setTimeout(() => { const rs = w.pending; w.pending = []; w.timer = null; w.count++; for (const f of rs) f() }, w.ms)
})
const hold = (p: Probe) => (p.wave?.on ? gate(p.wave) : delay(p.delayMs))
function world(on: On, p: Probe) {
  const bump = (k: string) => { p.counts[k] = (p.counts[k] ?? 0) + 1 }
  let now = 1_000
  on('clock.now', async () => { bump('clock.now'); await hold(p); return { value: (now += 1000) } })
  on('command.register', () => ({ value: { command: 'guardian' } })); on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', async (_, e) => { bump('session.usage'); await hold(p); return { value: { startedAt: 0, context: { window: 200000, ...(e?.breakdown ? { breakdown: BREAKDOWN } : {}) }, rateLimits: [] } as never } })
  on('session.measure', (_, e) => ({ changed: e.changed })); on('turn.complete', (_, e) => ({ text: e.answer, ...(e.usage ? { usage: e.usage } : {}) }))
  on('ui.toast', async () => { bump('ui.toast'); await hold(p); return { value: undefined } })
  on('state.get' as never, (async ($: any, e: any, next: any) => { bump('state.get'); await hold(p); return next(e) }) as never)
  on('state.set' as never, (async ($: any, e: any, next: any) => { bump('state.set'); await hold(p); return next(e) }) as never)
}
const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]! }
const stat = (a: number[]) => ({ median_ms: +q(a, 0.5).toFixed(2), p95_ms: +q(a, 0.95).toFixed(2), max_ms: +Math.max(...a).toFixed(2) })
const med = (a: number[]) => q(a, 0.5)

type Acc = { dm: number[]; dt: number[]; cm: Record<string, number[]>; ct: Record<string, number[]>; wm: number[]; wt: number[]; i: number }
const acc = (): Acc => ({ dm: [], dt: [], cm: {}, ct: {}, wm: [], wt: [], i: 0 })
// N measured turns into `x` (after 5 warm-up turns), continuing its turn numbering so blocks can be interleaved.
async function block($: any, p: Probe, N: number, x: Acc) {
  const { dm, dt, cm, ct, wm, wt } = x
  const waves = () => { const n = p.wave?.count ?? 0; if (p.wave) p.wave.count = 0; return n }
  for (let j = 0; j < N + 5; j++) {
    const i = x.i++
    const tokens = 10_000 + (i * 2_900) % 190_000
    p.counts = {}; waves(); const t0 = performance.now(); await $.session.measure({ context: { window: 200_000, tokens, percent: Math.round(tokens / 2000) }, rateLimits: [{ kind: 'five_hour', percentUsed: i % 100, resetsAt: '2026-10-23T22:40:00.000Z' }], cost: { usd: i * 0.003 }, changed: ['context'] }); const t1 = performance.now(); const a = p.counts; const wa = waves()
    p.counts = {}; await $.turn.complete({ answer: 'done', durationMs: 1200, isAborted: false, turnId: `t${i}`, reason: 'answer', usage: { input_tokens: 2, output_tokens: 400, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 1_500, model: 'claude-test' } }); const t2 = performance.now(); const b = p.counts; const wb = waves()
    if (j >= 5) { dm.push(t1 - t0); dt.push(t2 - t1); wm.push(wa); wt.push(wb); for (const k of new Set([...Object.keys(a), 'state.get', 'state.set', 'clock.now'])) (cm[k] ||= []).push(a[k] ?? 0); for (const k of new Set([...Object.keys(b), 'state.get', 'state.set', 'clock.now'])) (ct[k] ||= []).push(b[k] ?? 0) }
  }
}
function summary({ dm, dt, cm, ct }: Acc) {
  const calls = (c: Record<string, number[]>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, med(v)])); const total = (c: Record<string, number[]>) => Object.values(c).reduce((n, v) => n + med(v), 0)
  return { measure: { ...stat(dm), calls: calls(cm), totalCalls: total(cm) }, complete: { ...stat(dt), calls: calls(ct), totalCalls: total(ct) } }
}

const CONFIGS: Array<[string, Record<string, unknown>, boolean]> = [['default options', {}, false], ['all budget alerts armed (context, session, compactions)', { alert_context_tokens: 150000, alert_session_tokens: 500000, alert_compactions: 3 }, false], ['with a composition breakdown available', {}, true]]
for (const [name, options, withBreakdown] of CONFIGS) {
  test(`M7-05 calls and latency sensitivity (60 simulated turns, plus 20 with +3 ms per engine call): ${name}`, { options: options as never, timeoutMs: 30_000 }, async ($, on) => {
    const p: Probe = { counts: {}, delayMs: 0 }; world(on, p); await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
    if (withBreakdown) await $.session.measure({ context: { window: 200_000, tokens: 5000, percent: 3 }, rateLimits: [], changed: ['context'] })
    const out: Record<string, unknown> = {}
    // Release readiness (WS4): the kit's default 5 s per test is a harness timeout, not a performance threshold; this test gets 30 s
    // (`timeoutMs`), so the original 20 delayed turns are back (Phase 5 had cut them to 15 to stay under 5 s). The undelayed (60) and delayed
    // (20) turns are measured in four interleaved blocks of 15 + 5, so a change in machine load during the run reaches both medians alike
    // instead of inflating whichever ran first; the turn numbering continues across blocks. Every threshold below is unchanged.
    const lo = acc(), hiAcc = acc()
    for (let r = 0; r < 4; r++) { p.delayMs = 0; await block($, p, 15, lo); p.delayMs = 3; await block($, p, 5, hiAcc) }
    p.delayMs = 0
    out['L=0ms (60 turns)'] = summary(lo); out['L=3ms (20 turns)'] = summary(hiAcc)
    const base = out['L=0ms (60 turns)'] as any, hi = out['L=3ms (20 turns)'] as any
    const slope = { measure: +((hi.measure.median_ms - base.measure.median_ms) / 3).toFixed(1), complete: +((hi.complete.median_ms - base.complete.median_ms) / 3).toFixed(1) }
    console.log('M7CALLS ' + JSON.stringify({ config: name, simulatedTurns: 60, sequentialEngineCallsEstimate: slope, results: out }))
    // Latency gates for simulated turns are asserted in audit-m7.test.tsx (no counting hooks). This experiment is instrumented, so it guards what it measures:
    // the number of engine calls per event must not grow unnoticed, and the chain of dependent calls is what the duration follows.
    // After the M7 optimization turn.complete makes 7 calls (9 with the context-token alert armed); its two state updates run together, so the dependent
    // chain is the clock read plus one update (3 calls), and 5 when the alert reads follow. session.measure is unchanged in structure and stays sequential.
    const armed = name.startsWith('all budget alerts armed'); const ceiling = armed ? 9 : 7; const depth = armed ? 5 : 3
    // rc.3 (TIMING-TESTS, owner decision D1): the exact wave-count check of the same property runs first, so its evidence exists
    // even when a loaded machine fails the wall-clock thresholds below, which are kept unchanged. 10 turns (after 5 warm-up turns) in wave mode.
    const wv = acc(); p.wave = { on: true, count: 0, pending: [], timer: null, ms: 20 }
    await block($, p, 10, wv)
    p.wave.on = false
    const sw = summary(wv), waves = { measure: med(wv.wm), complete: med(wv.wt) }
    console.log('M7DEPTH ' + JSON.stringify({ config: name, waveMs: p.wave.ms, turns: 10, waves, perTurn: { measure: wv.wm, complete: wv.wt }, calls: { measure: sw.measure.totalCalls, complete: sw.complete.totalCalls } }))
    const callsOn = (c: Record<string, number[]>, k: number) => Object.values(c).reduce((n, v) => n + (v[k] ?? 0), 0)
    expect(wv.wt).toHaveLength(10); expect(wv.wm).toHaveLength(10)
    for (let k = 0; k < 10; k++) {
      expect(wv.wt[k]!).toBe(depth)                                     // every turn: exactly the documented dependent chain (3, or 5 with the alert reads)
      expect(callsOn(wv.ct, k)).toBeLessThanOrEqual(ceiling)            // and no more calls than the documented ceiling
      expect(wv.wm[k]!).toBe(callsOn(wv.cm, k))                         // session.measure: every call waits for the one before
    }
    // The wall-clock measurement (unchanged thresholds, kept as evidence of the latency sensitivity).
    expect(base.measure.totalCalls).toBeLessThanOrEqual(14); expect(base.complete.totalCalls).toBeLessThanOrEqual(ceiling)
    // The slope is rounded to one decimal above, so each 80% bound is rounded the same way; otherwise a slope of exactly 2.4 fails
    // against 3 * 0.8 = 2.4000000000000004 (floating point). The thresholds themselves are unchanged.
    const atLeast80 = (n: number) => +(n * 0.8).toFixed(1)
    expect(slope.measure).toBeGreaterThanOrEqual(atLeast80(base.measure.totalCalls)); expect(slope.complete).toBeGreaterThanOrEqual(atLeast80(depth))
    expect(slope.complete).toBeLessThan(base.complete.totalCalls)
  })
}

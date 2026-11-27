// Unit tests for the pure M5 budget module. Synthetic data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalizeBudget, BUDGET_DEFAULTS, emptyBudget, resetBudget, freshTokens, addTurn, noteTurnStart, addCompaction, evaluateBudget, budgetToastText, ID_WINDOW, COMPACTION_DEDUPE_MS, NO_BUDGET_ALERTS } from '../hooks/budget.ts'

const U = (o = {}) => ({ input: 100, output: 50, cacheRead: 9000, cacheWrite: 400, ...o })
const fresh = () => emptyBudget(1)
const turns = (b, ids, usage = U()) => ids.reduce((acc, id) => addTurn(acc, id, usage).budget, b)

test('config: defaults are 0 / 0 / 3 and 0 turns a mechanism off', () => {
  assert.deepEqual(BUDGET_DEFAULTS, { contextTokens: 0, sessionTokens: 0, compactions: 3 })
  assert.deepEqual(normalizeBudget(undefined), { config: BUDGET_DEFAULTS, warnings: [] })
  assert.deepEqual(normalizeBudget({ alert_context_tokens: 150000, alert_session_tokens: '500000', alert_compactions: 0 }).config, { contextTokens: 150000, sessionTokens: 500000, compactions: 0 })
})
test('config: invalid values fall back to the default with a warning', () => {
  for (const bad of [{ alert_context_tokens: 999 }, { alert_context_tokens: -5 }, { alert_context_tokens: 1.5 }, { alert_context_tokens: 2e9 }, { alert_context_tokens: 'abc' }, { alert_context_tokens: NaN }, { alert_session_tokens: 5 }]) {
    const r = normalizeBudget(bad); assert.equal(r.warnings.length, 1, JSON.stringify(bad)); assert.deepEqual(r.config, BUDGET_DEFAULTS)
  }
  assert.equal(normalizeBudget({ alert_compactions: 100 }).config.compactions, 3); assert.equal(normalizeBudget({ alert_compactions: 99 }).config.compactions, 99); assert.equal(normalizeBudget({ alert_compactions: 1 }).config.compactions, 1)
  assert.equal(normalizeBudget({ alert_context_tokens: 1000 }).config.contextTokens, 1000); assert.equal(normalizeBudget({ alert_context_tokens: '' }).warnings.length, 0)
})

test('tokens: fresh = input + cache write + output; cache read is kept apart and never counted', () => {
  const { budget } = addTurn(fresh(), 'a', U())
  assert.equal(freshTokens(budget), 100 + 400 + 50); assert.equal(budget.cacheRead, 9000)
  assert.equal(addTurn(fresh(), 'a', { input: 1, output: 2 }).budget.cacheRead, 0)
})
test('tokens: a turn without usage is counted as missing; invalid usage is not summed', () => {
  let r = addTurn(fresh(), 'a', undefined); assert.equal(r.budget.turns, 1); assert.equal(r.budget.missing, 1); assert.equal(freshTokens(r.budget), 0)
  r = addTurn(r.budget, 'b', { input: -1, output: 5 }); assert.equal(r.budget.missing, 2); assert.equal(freshTokens(r.budget), 0)
  r = addTurn(r.budget, 'c', { input: 1, output: 1, cacheRead: Infinity }); assert.equal(r.budget.missing, 3)
})
test('tokens: totals are not capped by the id window and stay safe integers', () => {
  const b = turns(fresh(), Array.from({ length: ID_WINDOW + 50 }, (_, k) => 't' + k))
  assert.equal(b.turns, ID_WINDOW + 50); assert.equal(b.ids.length, ID_WINDOW); assert.equal(freshTokens(b), (ID_WINDOW + 50) * 550)
  const big = addTurn({ ...fresh(), input: Number.MAX_SAFE_INTEGER }, 'x', U()).budget; assert.equal(big.input, Number.MAX_SAFE_INTEGER); assert.ok(Number.isSafeInteger(freshTokens(big)))
})

test('turn ids: a repeated id is ignored', () => {
  const a = addTurn(fresh(), 't1', U()); const b = addTurn(a.budget, 't1', U())
  assert.equal(a.counted, true); assert.equal(b.counted, false); assert.equal(b.budget.turns, 1); assert.equal(freshTokens(b.budget), 550)
})
test('turn ids: a missing or non-string id is counted once and flagged, never invented', () => {
  let b = fresh()
  for (const id of [undefined, null, '', 7, {}]) b = addTurn(b, id, U()).budget
  assert.equal(b.turns, 5); assert.equal(b.noId, 5); assert.deepEqual(b.ids, [])
})
test('turn ids: the window forgets the oldest id; an evicted id that reappears is counted again (documented limit)', () => {
  let b = turns(fresh(), Array.from({ length: ID_WINDOW }, (_, k) => 't' + k))
  assert.equal(addTurn(b, 't0', U()).counted, false, 'still inside the window')
  b = addTurn(b, 'newer', U()).budget
  assert.ok(!b.ids.includes('t0')); const again = addTurn(b, 't0', U())
  assert.equal(again.counted, true, 'evicted: counted again')
})
test('reset: totals restart, ids are kept, and a started-but-unfinished turn of the old session is ignored later', () => {
  let b = turns(fresh(), ['old1', 'old2']); b = noteTurnStart(b, 'inflight')
  assert.deepEqual(b.started, ['inflight'])
  const r = resetBudget(b, 99)
  assert.equal(r.since, 99); assert.equal(r.turns, 0); assert.equal(freshTokens(r), 0); assert.equal(r.compactions.total, 0); assert.deepEqual(r.started, [])
  assert.equal(addTurn(r, 'old1', U()).counted, false, 'a repeat of a counted id')
  assert.equal(addTurn(r, 'inflight', U()).counted, false, 'a stale turn heard starting before the reset')
  assert.equal(addTurn(r, 'fresh-id', U()).counted, true, 'a new turn counts')
  assert.equal(addTurn(r, 'never-heard', U()).counted, true, 'cannot be identified as stale: counted (documented limit)')
  assert.equal(resetBudget(null, 5).turns, 0)
})
test('turn start: remembered until completion; already counted ids are not remembered', () => {
  let b = noteTurnStart(fresh(), 's1'); b = noteTurnStart(b, 's1'); assert.deepEqual(b.started, ['s1'])
  b = addTurn(b, 's1', U()).budget; assert.deepEqual(b.started, []); assert.equal(noteTurnStart(b, 's1').started.length, 0)
  assert.equal(noteTurnStart(fresh(), undefined).started.length, 0)
})

const C = (o = {}) => ({ at: 1000, trigger: 'manual', before: 170000, after: 30000, ...o })
test('compactions: manual, auto and other are tallied; the total passes the 20-entry list cap', () => {
  let b = fresh()
  for (const [k, t] of [['m', 'manual'], ['a', 'auto'], ['o', 'weird']]) b = addCompaction(b, C({ trigger: t, at: b.compactions.total * 10_000 })).budget
  assert.deepEqual(b.compactions, { total: 3, manual: 1, auto: 1, other: 1 })
  for (let k = 0; k < 40; k++) b = addCompaction(b, C({ at: 100_000 + k * 10_000, before: 1000 + k })).budget
  assert.equal(b.compactions.total, 43)
})
test('compactions: a repeat with identical figures within 2 s is one; later, different, or figure-less events count', () => {
  const a = addCompaction(fresh(), C()); assert.equal(a.counted, true)
  assert.equal(addCompaction(a.budget, C({ at: 1000 + COMPACTION_DEDUPE_MS - 1 })).counted, false)
  assert.equal(addCompaction(a.budget, C({ at: 1000 + COMPACTION_DEDUPE_MS })).counted, true, 'exactly 2 s: counted')
  assert.equal(addCompaction(a.budget, C({ at: 1500, after: 31000 })).counted, true, 'different figures')
  assert.equal(addCompaction(a.budget, C({ at: 1500, trigger: 'auto' })).counted, true, 'different trigger')
  const n = addCompaction(fresh(), { at: 1000, trigger: 'manual' }); assert.equal(addCompaction(n.budget, { at: 1100, trigger: 'manual' }).counted, true, 'no figures: cannot be de-duplicated')
})
test('compactions: nothing is inferred - a budget with no events has a zero count', () => {
  assert.equal(emptyBudget(1).compactions.total, 0)
  const cfg = BUDGET_DEFAULTS
  assert.deepEqual(evaluateBudget(cfg, NO_BUDGET_ALERTS, emptyBudget(1), 950000).fired, [], 'high context, zero observed compactions: no default alert')
  assert.deepEqual(evaluateBudget(cfg, NO_BUDGET_ALERTS, null, undefined).fired, [])
})

const CFG = { contextTokens: 150000, sessionTokens: 1000, compactions: 2 }
test('alerts: context fires once, re-arms below 90% of the threshold, then fires again', () => {
  let r = evaluateBudget(CFG, NO_BUDGET_ALERTS, null, 149999); assert.deepEqual(r.fired, [])
  r = evaluateBudget(CFG, r.flags, null, 150000); assert.deepEqual(r.fired, ['context'])
  r = evaluateBudget(CFG, r.flags, null, 170000); assert.deepEqual(r.fired, [], 'once')
  r = evaluateBudget(CFG, r.flags, null, 140000); assert.deepEqual(r.fired, [], 'inside the hysteresis band: still reached'); assert.equal(r.flags.context, true)
  r = evaluateBudget(CFG, r.flags, null, 134999); assert.equal(r.flags.context, false)
  r = evaluateBudget(CFG, r.flags, null, 151000); assert.deepEqual(r.fired, ['context'])
  assert.equal(evaluateBudget(CFG, r.flags, null, undefined).flags.context, true, 'unknown data leaves the flag')
})
test('alerts: cumulative alerts fire once and never re-arm', () => {
  let b = turns(fresh(), ['a', 'b']); let r = evaluateBudget(CFG, NO_BUDGET_ALERTS, b, undefined)
  assert.deepEqual(r.fired, ['session']); b = turns(b, ['c']); assert.deepEqual(evaluateBudget(CFG, r.flags, b, undefined).fired, [])
  b = addCompaction(b, C({ at: 1 })).budget; b = addCompaction(b, C({ at: 100000, before: 5 })).budget
  r = evaluateBudget(CFG, r.flags, b, undefined); assert.deepEqual(r.fired, ['compactions']); assert.deepEqual(evaluateBudget(CFG, r.flags, b, undefined).fired, [])
})
test('alerts: a mechanism set to 0 never fires; simultaneous crossings fire together', () => {
  const b = addCompaction(turns(fresh(), ['a', 'b']), C()).budget
  assert.deepEqual(evaluateBudget({ contextTokens: 0, sessionTokens: 0, compactions: 0 }, NO_BUDGET_ALERTS, b, 9e9).fired, [])
  assert.deepEqual(evaluateBudget({ ...CFG, compactions: 1 }, NO_BUDGET_ALERTS, b, 200000).fired, ['context', 'session', 'compactions'])
})
test('toast: one neutral line; observed wording; no billing claim', () => {
  const b = addCompaction(turns(fresh(), ['a', 'b']), C()).budget
  const t = budgetToastText(['context', 'session', 'compactions'], { ...CFG, compactions: 1 }, b, 152000, '/session-handoff:handoff')
  assert.match(t, /^Context Guardian: context is 152k tokens \(alert at 150k\); 1\.1k fresh tokens observed this session \(alert at 1\.0k\); 1 compaction observed this session \(alert at 1\)\./)
  assert.match(t, /Consider a handoff \(\/session-handoff:handoff\)\. Nothing runs automatically\./); assert.ok(!/cost|bill|\$|WARN|CRIT/i.test(t))
  assert.ok(!/Consider a handoff/.test(budgetToastText(['session'], CFG, b, undefined, '/x')))
  assert.ok(!/\(\)/.test(budgetToastText(['context'], CFG, b, 152000, '')))
})
test('the module has no engine calls, timers, network or files', () => {
  const src = readFileSync(new URL('../hooks/budget.ts', import.meta.url), 'utf8')
  assert.ok(!/\$\.|fetch\(|setTimeout|setInterval|node:fs|require\(/.test(src))
})

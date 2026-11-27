// M7 optimization: pure helpers behind the turn.complete / turn.start call reduction. Synthetic data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyBudget, addTurn, addCompaction, evaluateBudget, budgetMayChange } from '../hooks/budget.ts'
import { nextTurnNumber, appendCapped } from '../hooks/core.ts'

test('budgetMayChange: when it says no, evaluateBudget changes no flag and fires nothing, whatever the flags and context figure are', () => {
  const sizes = [0, 1000, 5000]
  const flagSets = []; for (const context of [false, true]) for (const session of [false, true]) for (const compactions of [false, true]) flagSets.push({ context, session, compactions })
  const budgets = [null]
  for (const turns of [0, 1, 3, 10]) for (const comps of [0, 1, 2, 3, 4]) {
    let b = emptyBudget(1); for (let i = 0; i < turns; i++) b = addTurn(b, `t${i}`, { input: 700, output: 300, cacheRead: 50, cacheWrite: 100 }).budget
    for (let i = 0; i < comps; i++) b = addCompaction(b, { at: 10_000 * (i + 1), trigger: 'auto', before: 100 + i, after: 10 }).budget
    budgets.push(b)
  }
  let negatives = 0, positives = 0
  for (const contextTokens of sizes) for (const sessionTokens of sizes) for (const compactions of [0, 1, 3]) {
    const cfg = { contextTokens, sessionTokens, compactions }
    for (const b of budgets) for (const flags of flagSets) for (const tokens of [undefined, 0, 500, 1000, 6000]) {
      if (budgetMayChange(cfg, b)) { positives++; continue }
      negatives++
      const r = evaluateBudget(cfg, flags, b, tokens)
      assert.deepEqual(r.flags, flags); assert.deepEqual(r.fired, [])
    }
  }
  assert.ok(negatives > 1000 && positives > 1000, `both sides exercised (${negatives}/${positives})`)
})

test('budgetMayChange: the default configuration is quiet until the compaction count is reached; armed mechanisms are always evaluated', () => {
  const dflt = { contextTokens: 0, sessionTokens: 0, compactions: 3 }
  let b = emptyBudget(1)
  assert.equal(budgetMayChange(dflt, null), false); assert.equal(budgetMayChange(dflt, b), false)
  for (let i = 0; i < 2; i++) b = addCompaction(b, { at: 1000 * (i + 1) * 100, trigger: 'manual', before: 50 + i, after: 5 }).budget
  assert.equal(budgetMayChange(dflt, b), false)
  b = addCompaction(b, { at: 900_000, trigger: 'manual', before: 77, after: 5 }).budget
  assert.equal(budgetMayChange(dflt, b), true)
  assert.equal(budgetMayChange({ contextTokens: 1000, sessionTokens: 0, compactions: 0 }, null), true)     // the context alert also re-arms: always evaluated
  const s = { contextTokens: 0, sessionTokens: 1000, compactions: 0 }
  assert.equal(budgetMayChange(s, addTurn(emptyBudget(1), 'a', { input: 400, output: 100 }).budget), false)
  assert.equal(budgetMayChange(s, addTurn(emptyBudget(1), 'a', { input: 900, output: 200 }).budget), true)
  assert.equal(budgetMayChange({ contextTokens: 0, sessionTokens: 0, compactions: 0 }, b), false)
})

test('nextTurnNumber: one more than the newest row, 1 when empty, kept counting after the history cap drops old rows, garbage ignored', () => {
  assert.equal(nextTurnNumber([]), 1)
  assert.equal(nextTurnNumber([{ n: 1 }, { n: 2 }]), 3)
  let list = []; for (let i = 1; i <= 120; i++) list = appendCapped(list, { n: nextTurnNumber(list) }, 50)
  assert.equal(list.length, 50); assert.equal(list[list.length - 1].n, 120); assert.equal(list[0].n, 71); assert.equal(nextTurnNumber(list), 121)
  for (const bad of [NaN, Infinity, -4, '7', undefined, null]) assert.equal(nextTurnNumber([{ n: bad }]), 1)
})

// M7-08 regression: rate-limit entries are validated and bounded before they are stored or drawn.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRateLimits, MAX_LIMIT_ENTRIES, MAX_PERCENT } from '../hooks/limits.ts'

const ok = { kind: 'five_hour', percentUsed: 36.5, resetsAt: '2026-10-23T22:40:00.000Z' }
test('valid entries pass through unchanged (kinds, fractional percentages, reset times)', () => {
  assert.deepEqual(parseRateLimits([ok, { kind: 'seven_day', percentUsed: 0 }, { kind: 'spend_limit', percentUsed: 100 }]), [ok, { kind: 'seven_day', percentUsed: 0 }, { kind: 'spend_limit', percentUsed: 100 }])
})
test('anything that is not a list gives nothing', () => { for (const v of [undefined, null, 'x', 5, {}, () => 1, true]) assert.deepEqual(parseRateLimits(v), []) })
test('malformed entries are dropped, never drawn: wrong types, missing or non-finite percentages, bad kinds', () => {
  const bad = [null, 5, 'x', [], {}, { kind: 'five_hour' }, { kind: 'five_hour', percentUsed: 'many' }, { kind: 'five_hour', percentUsed: NaN }, { kind: 'five_hour', percentUsed: Infinity }, { kind: 'five_hour', percentUsed: -1 }, { kind: 5, percentUsed: 5 }, { kind: '', percentUsed: 5 },
    { kind: 'five hour', percentUsed: 5 }, { kind: 'x'.repeat(33), percentUsed: 5 }, { kind: 'a\u001b[31m', percentUsed: 5 }, { kind: { toString() { throw new Error('boom') } }, percentUsed: 5 }]
  assert.deepEqual(parseRateLimits(bad), []); assert.deepEqual(parseRateLimits([...bad, ok]), [ok])
})
test('a bad reset time is dropped but the entry stays; the percentage and list are bounded', () => {
  for (const r of [{}, 'soon', 'x'.repeat(41), '2026-99-99', null, 5]) assert.deepEqual(parseRateLimits([{ kind: 'five_hour', percentUsed: 5, resetsAt: r }]), [{ kind: 'five_hour', percentUsed: 5 }])
  assert.equal(parseRateLimits([{ kind: 'five_hour', percentUsed: 1e308 }])[0].percentUsed, MAX_PERCENT)
  assert.equal(parseRateLimits(Array.from({ length: 5000 }, (_, i) => ({ kind: 'k' + i, percentUsed: i }))).length, MAX_LIMIT_ENTRIES)
  assert.equal(parseRateLimits([...Array.from({ length: 200 }, () => null), ok]).length, 0, 'only the first entries are examined')
})

// Golden regression tests: freeze the observable behaviour of core.ts (alert
// thresholds, re-arming, auto-compaction parsing and proximity, compaction
// labels, config normalisation). The fixture was generated from the core as
// committed in fe2a17a and deliberately regenerated once for the pane label
// "compaction window" (formerly "effective window"); any change in these
// outputs fails this test.
// Regenerate deliberately with: GOLDEN_UPDATE=1 node --test plugins/context-guardian/test/golden.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULTS, NO_ALERTS, normalizeConfig, percentOf, levelFor, evaluateAlert, alertMeasures, parseAutoCompact,
  compactProximity, effectivePercent, alertText, bandModel, autoCompactLine, compactionLine, toUsage, cacheHitPercent,
} from '../hooks/core.ts'

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'golden', 'core.golden.json')
const cfg = DEFAULTS
const cfg4050 = { ...DEFAULTS, warnPercent: 40, criticalPercent: 50 }
const cfgWin = { ...DEFAULTS, alertBasis: 'window' }
const cfgNoCmd = { ...DEFAULTS, handoffCommand: '' }
const W200 = 200000, M = 1_000_000
const AC = (threshold, forWindow, extra = {}) => ({ state: 'on', threshold, forWindow, ...extra })
const ctx = (tokens, window, percent) => ({ at: 0, ...(tokens !== undefined ? { tokens } : {}), ...(window !== undefined ? { window } : {}), ...(percent !== undefined ? { percent } : {}) })

// Runs a sequence of (ctx, ac, cfg) steps through the alert state machine.
function alertRun(steps, c = cfg) {
  let memo = NO_ALERTS
  return steps.map(([cx, ac]) => {
    const m = alertMeasures(cx, ac, c)
    const r = evaluateAlert(memo, m, c)
    memo = r.memo
    return { current: m.current ?? null, alert: r.alert ?? null, memo }
  })
}

function compute() {
  const pcts = [undefined, 0, 59.9, 60, 61, 74.9, 75, 79, 80, 99, 130]
  const acCases = {
    ok: { isAutoCompactEnabled: true, autoCompactThreshold: 67000, rawMaxTokens: 100000, autocompactSource: 'env' },
    off: { isAutoCompactEnabled: false, autocompactSource: 'settings' },
    noFlag: { autoCompactThreshold: 67000 },
    noThreshold: { isAutoCompactEnabled: true },
    zero: { isAutoCompactEnabled: true, autoCompactThreshold: 0 },
    negative: { isAutoCompactEnabled: true, autoCompactThreshold: -5 },
    string: { isAutoCompactEnabled: true, autoCompactThreshold: '67000' },
    aboveRaw: { isAutoCompactEnabled: true, autoCompactThreshold: 150000, rawMaxTokens: 100000 },
    aboveWindow: { isAutoCompactEnabled: true, autoCompactThreshold: 300000 },
    modelDefault: { isAutoCompactEnabled: true, autoCompactThreshold: 967000, rawMaxTokens: M, autocompactSource: 'model-default' },
  }
  return {
    normalizeConfig: [undefined, {}, { warn_percent: 50, critical_percent: 70 }, { warn_percent: 85, critical_percent: 80 }, { warn_percent: 0 },
      { critical_percent: 150 }, { history_turns: 2.5 }, { handoff_command: '' }, { handoff_command: 'rm -rf /' }, { alert_basis: 'window' }, { alert_basis: 'bogus' }]
      .map((o) => normalizeConfig(o)),
    levelFor: { default: pcts.map((p) => levelFor(p, cfg)), c4050: pcts.map((p) => levelFor(p, cfg4050)) },
    percentOf: [null, ctx(undefined, W200), ctx(50000), ctx(50000, W200), ctx(50000, W200, 26), ctx(10, 0), ctx(undefined, undefined, NaN)].map((c) => percentOf(c) ?? null),
    parseAutoCompact: Object.fromEntries(Object.entries(acCases).map(([k, v]) => [k, parseAutoCompact(v, k === 'aboveWindow' ? W200 : M)])),
    proximity: [
      [ctx(33000, M, 3), AC(67000, M)], [ctx(undefined, M, 3), AC(67000, M)], [ctx(150000, W200, 75), AC(967000, M)],
      [ctx(33000, M, 3), { state: 'off' }], [ctx(33000, M, 3), null], [ctx(137000, W200, 68), AC(167000, W200, { stale: true })],
    ].map(([c, a]) => ({ prox: compactProximity(c, a) ?? null, eff: effectivePercent(c, a, cfg), effWin: effectivePercent(c, a, cfgWin), measures: alertMeasures(c, a, cfg) })),
    alerts: {
      windowCrossings: alertRun([10, 60, 65, 61, 80, 90, 80, 74, 80, 54, 60].map((p) => [ctx(p * 2000, W200, p), null])),
      skipToCritical: alertRun([10, 85, 70, 61].map((p) => [ctx(p * 2000, W200, p), null])),
      missing: alertRun([[ctx(undefined, W200), null], [ctx(140000, W200, 70), null], [ctx(undefined, W200), null], [ctx(140000, W200, 70), null]]),
      basisFlipNoRearm: alertRun([
        [ctx(137000, W200, 68), AC(167000, W200)], [ctx(137000, W200, 68), null], [ctx(137000, W200, 68), AC(167000, W200)],
        [ctx(100000, W200, 50), AC(167000, W200)], [ctx(137000, W200, 68), AC(167000, W200)],
      ]),
      offFlip: alertRun([[ctx(137000, W200, 68), AC(167000, W200)], [ctx(137000, W200, 68), { state: 'off' }], [ctx(137000, W200, 68), AC(167000, W200)]]),
      windowChangeFresh: alertRun([[ctx(137000, W200, 68), AC(167000, W200)], [ctx(820000, M, 82), null]]),
      thresholdChangeSameWindow: alertRun([[ctx(137000, W200, 68), AC(167000, W200)], [ctx(137000, W200, 68), AC(150000, W200)]]),
      windowBasisConfig: alertRun([[ctx(60000, M, 6), AC(67000, M)], [ctx(600000, M, 60), AC(67000, M)]], cfgWin),
      custom4050: alertRun([45, 50, 46, 51, 30, 41].map((p) => [ctx(p * 2000, W200, p), null]), cfg4050),
    },
    alertText: {
      warnWindow: alertText('warn', ctx(120000, W200, 60), cfg),
      critWindowNoCmd: alertText('critical', ctx(undefined, undefined, 90), cfgNoCmd),
      warnAc: alertText('warn', ctx(41000, M, 4), cfg, AC(67000, M)),
      critAc: alertText('critical', ctx(56000, M, 6), cfg, AC(67000, M)),
      acButWindowBasis: alertText('warn', ctx(56000, M, 6), cfgWin, AC(67000, M)),
    },
    bandModel: [
      [null, undefined, cfg, null], [ctx(50000, W200, 25), { n: 1, at: 0, durationMs: 1, aborted: false, usage: toUsage({ input_tokens: 120, output_tokens: 900, cache_read_input_tokens: 48000, cache_creation_input_tokens: 2000 }) }, cfg, null],
      [ctx(170000, W200, 85), undefined, cfg, null], [ctx(33000, M, 3), undefined, cfg, AC(67000, M, { compactWindow: 100000, source: 'env' })],
      [ctx(60000, M, 6), undefined, cfgWin, AC(67000, M)], [ctx(33000, M, 3), undefined, cfg, { state: 'off' }],
    ].map(([c, l, k, a]) => bandModel(c, l, k, a)),
    autoCompactLine: [
      [ctx(33000, M, 3), null], [ctx(33000, M, 3), { state: 'off', source: 'settings' }], [ctx(33000, M, 3), { state: 'unavailable', reason: 'no threshold reported' }],
      [ctx(33000, M, 3), AC(67000, M, { compactWindow: 100000, source: 'env' })], [ctx(33000, M, 3), AC(67000, M)],
    ].map(([c, a]) => autoCompactLine(c, a)),
    compactionLine: [[], [{ trigger: 'manual', before: 41763, after: 9900 }], [{ trigger: 'auto' }, { trigger: 'manual' }]].map((l) => compactionLine(l) ?? null),
    cacheHit: [toUsage({ input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 800, cache_creation_input_tokens: 100 }), { input: 10, output: 1 }].map((u) => cacheHitPercent(u) ?? null),
  }
}

test('golden: core behaviour is unchanged (alerts, re-arming, thresholds, compaction, config)', () => {
  const actual = JSON.parse(JSON.stringify(compute()))
  if (process.env.GOLDEN_UPDATE === '1' || !existsSync(FIXTURE)) {
    mkdirSync(dirname(FIXTURE), { recursive: true })
    writeFileSync(FIXTURE, JSON.stringify(actual, null, 1) + '\n')
    if (process.env.GOLDEN_UPDATE !== '1') assert.fail(`fixture was missing and has been written to ${FIXTURE}; review and re-run`)
    return
  }
  assert.deepEqual(actual, JSON.parse(readFileSync(FIXTURE, 'utf8')))
})

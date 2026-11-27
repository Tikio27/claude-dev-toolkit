// Unit tests for the pure logic (node:test; Node ≥ 22.18 strips the TypeScript
// types of core.ts natively) plus a static safety scan of the hooks module.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULTS, HYSTERESIS, NO_ALERTS, normalizeConfig, percentOf, levelFor, evaluateAlert, toUsage, totalInput,
  cacheHitPercent, formatTokens, formatReset, limitLabel, sparkline, appendCapped, bandModel, alertText, turnRow,
  parseAutoCompact, compactProximity, effectivePercent, alertMeasures, sourceLabel, autoCompactLine, compactionLine,
} from '../hooks/core.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const cfg = DEFAULTS

test('config: defaults, valid overrides, invalid values fall back with warnings', () => {
  assert.deepEqual(normalizeConfig(undefined).config, DEFAULTS)
  const ok = normalizeConfig({ warn_percent: 50, critical_percent: 70, show_band: false, history_turns: 10, handoff_command: '/my:handoff now' })
  assert.deepEqual(ok.config, { warnPercent: 50, criticalPercent: 70, showBand: false, historyTurns: 10, handoffCommand: '/my:handoff now', alertBasis: 'auto-compact' })
  assert.equal(normalizeConfig({ alert_basis: 'window' }).config.alertBasis, 'window')
  assert.equal(normalizeConfig({ alert_basis: 'bogus' }).warnings.length, 1)
  assert.deepEqual(ok.warnings, [])
  const inverted = normalizeConfig({ warn_percent: 85, critical_percent: 80 })
  assert.equal(inverted.config.warnPercent, 60); assert.equal(inverted.config.criticalPercent, 80); assert.equal(inverted.warnings.length, 1)
  assert.equal(normalizeConfig({ warn_percent: 0 }).config.warnPercent, 60)
  assert.equal(normalizeConfig({ critical_percent: 150 }).warnings.length, 1)
  assert.equal(normalizeConfig({ history_turns: 2.5 }).config.historyTurns, 50)
  assert.equal(normalizeConfig({ handoff_command: '' }).config.handoffCommand, '')
  const bad = normalizeConfig({ handoff_command: 'rm -rf /' })
  assert.equal(bad.config.handoffCommand, ''); assert.equal(bad.warnings.length, 1)
  assert.equal(normalizeConfig({ handoff_command: '/x\nsecond line' }).config.handoffCommand, '')
})

test('percent: engine figure first, derived only from both tokens and window, else unknown', () => {
  assert.equal(percentOf(null), undefined)
  assert.equal(percentOf({ at: 0, window: 200000 }), undefined)
  assert.equal(percentOf({ at: 0, tokens: 50000 }), undefined)
  assert.equal(percentOf({ at: 0, tokens: 50000, window: 200000 }), 25)
  assert.equal(percentOf({ at: 0, tokens: 50000, window: 200000, percent: 26 }), 26)
  assert.equal(percentOf({ at: 0, tokens: 10, window: 0 }), undefined)
  assert.equal(percentOf({ at: 0, percent: NaN }), undefined)
})

test('levels at the thresholds', () => {
  assert.equal(levelFor(undefined, cfg), 'unknown')
  assert.equal(levelFor(59.9, cfg), 'ok')
  assert.equal(levelFor(60, cfg), 'warn')
  assert.equal(levelFor(79, cfg), 'warn')
  assert.equal(levelFor(80, cfg), 'critical')
  assert.equal(levelFor(130, cfg), 'critical')
})

test('alerts: once per upward crossing, skipping straight to critical, re-armed below threshold minus hysteresis', () => {
  const run = (seq) => {
    let memo = NO_ALERTS; const out = []
    for (const p of seq) {
      const m = p === undefined ? { all: {} } : { all: { 'window@200000': p }, current: 'window@200000' }
      const r = evaluateAlert(memo, m, cfg); memo = r.memo; out.push(r.alert ?? '-')
    }
    return out.join(' ')
  }
  assert.equal(run([10, 60, 65, 61, 80, 90, 80]), '- warn - - critical - -')
  assert.equal(run([10, 85, 70, 61]), '- critical - -') // critical implies warned
  assert.equal(run([62, 80 - HYSTERESIS, 80, 74, 80]), 'warn - critical - critical')
  assert.equal(run([62, 56, 60, 54, 60]), 'warn - - - warn')
  assert.equal(run([undefined, 70, undefined, 70]), '- warn - -') // missing figures change nothing
})

test('usage: taken only when reported; totals and cache share', () => {
  assert.equal(toUsage(undefined), undefined)
  assert.equal(toUsage({ output_tokens: 5 }), undefined)
  const u = toUsage({ input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 800, cache_creation_input_tokens: 100, model: 'm' })
  assert.deepEqual(u, { input: 100, output: 50, cacheRead: 800, cacheWrite: 100, model: 'm' })
  assert.equal(totalInput(u), 1000)
  assert.equal(cacheHitPercent(u), 80)
  assert.equal(cacheHitPercent({ input: 10, output: 1 }), undefined) // no cache figures: no ratio
  assert.equal(cacheHitPercent({ input: 0, output: 1, cacheRead: 0, cacheWrite: 0 }), undefined)
})

test('formatting', () => {
  assert.equal(formatTokens(undefined), '—')
  assert.equal(formatTokens(950), '950')
  assert.equal(formatTokens(1234), '1.2k')
  assert.equal(formatTokens(134_400), '134k')
  assert.equal(formatTokens(1_000_000), '1.00M')
  assert.equal(sparkline([0, 50, 100, null, undefined]), '▁▅█··')
  assert.deepEqual(appendCapped([1, 2, 3], 4, 3), [2, 3, 4])
  assert.equal(formatReset('2026-10-22T02:20:00.000Z'), '2026-10-22 02:20 UTC')
  assert.equal(formatReset('soon'), 'soon')
  assert.equal(formatReset(undefined), undefined)
  assert.equal(limitLabel('five_hour'), '5-hour'); assert.equal(limitLabel('other_kind'), 'other kind')
  assert.match(turnRow({ n: 3, at: 0, durationMs: 4200, aborted: true }), /^\s+3\s+—\s+—.*4\.2s interrupted$/)
})

test('band model: nothing invented, handoff button only at warn/critical and when configured', () => {
  assert.deepEqual(bandModel(null, undefined, cfg), { level: 'unknown', ctxLevel: 'unknown', basis: 'window', label: 'ctx —', detail: 'waiting for the first response', showHandoff: false })
  const mid = bandModel({ at: 0, tokens: 130000, window: 200000, percent: 65 }, undefined, cfg)
  assert.equal(mid.label, 'ctx 65%'); assert.equal(mid.detail, '130k/200k'); assert.equal(mid.showHandoff, true)
  const off = bandModel({ at: 0, percent: 90 }, undefined, { ...cfg, handoffCommand: '' })
  assert.equal(off.showHandoff, false); assert.match(off.detail, /handoff recommended/)
  assert.match(alertText('critical', { at: 0, percent: 90 }, { ...cfg, handoffCommand: '' }), /\/compact or a fresh session/)
  assert.match(alertText('warn', { at: 0, tokens: 120000, window: 200000, percent: 60 }, cfg), /^Context at 60% \(120k of 200k\)/)
})

test('static safety: the hooks module calls no model, network, file, process or submit API; storage and timers only as Phase 5 approved', () => {
  const src = ['register.tsx', 'core.ts'].map((f) => readFileSync(join(HERE, '..', 'hooks', f), 'utf8')).join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '') // code only, not comments
  const forbidden = [/\$\.model\./, /\$\.fs\./, /\$\.process\./, /\$\.store\.keys/, /\$\.prompt\.submit/, /\$\.session\.(send|append|compact)\s*\(/,
    /\$\.agent\.spawn/, /\$\.tool\.call/, /\bfetch\s*\(/, /WebSocket/, /XMLHttpRequest/, /\$\.clock\.sleep/, /\bsetInterval\b|\bsetTimeout\b/, /\$\.http\./]
  for (const re of forbidden) assert.ok(!re.test(src), `forbidden call ${re} found`)
  // Phase 5: the store is touched in exactly three places, each on the one history key; two intervals (the pane clock, the deferred
  // save) and one delayed read after session.start are the only timers.
  const stores = src.match(/\$\.store\.\w+\([^)]*\)/g) || []
  assert.deepEqual(stores.sort(), ['$.store.delete(HISTORY_KEY)', '$.store.get(HISTORY_KEY)', '$.store.set(HISTORY_KEY, doc)'])
  assert.equal((src.match(/\$\.clock\.every\(/g) || []).length, 2); assert.equal((src.match(/\$\.clock\.after\(/g) || []).length, 1)
  assert.match(src, /\$\.clock\.every\(TICK_MS,/); assert.match(src, /\$\.clock\.every\(SAVE_PERIOD_MS,/)
  // Phase 6: one clipboard copy, in the export the person asks for (a press or the command), never from a timer or a turn.
  assert.equal((src.match(/\$\.ui\.copy\(/g) || []).length, 1)
  const exportFn = src.slice(src.indexOf('async function exportHistoryNow('), src.indexOf('async function resetSession('))
  assert.match(exportFn, /\$\.ui\.copy\(/); assert.ok(!/\$\.store\.(set|delete)/.test(exportFn), 'the export never writes the store')
  assert.equal((src.match(/exportHistory\(\$,/g) || []).length, 2, 'called from the press handler and the command only')
  // The only prompt write is guarded by a draft check and never submits.
  assert.equal((src.match(/\$\.prompt\.fill\(/g) || []).length, 1)
  assert.match(src, /box\.text\.trim\(\) !== ''/)
})

test('auto-compact: only valid, engine-reported thresholds are accepted', () => {
  const ok = { isAutoCompactEnabled: true, autoCompactThreshold: 67000, rawMaxTokens: 100000, autocompactSource: 'env' }
  assert.deepEqual(parseAutoCompact(ok, 1_000_000), { state: 'on', threshold: 67000, compactWindow: 100000, source: 'env', forWindow: 1_000_000 })
  assert.deepEqual(parseAutoCompact({ ...ok, isAutoCompactEnabled: false }, 5), { state: 'off', source: 'env', forWindow: 5 })
  assert.equal(parseAutoCompact(undefined).state, 'unavailable')
  assert.equal(parseAutoCompact({ autoCompactThreshold: 5 }).state, 'unavailable')           // enabled flag missing
  assert.equal(parseAutoCompact({ isAutoCompactEnabled: true }).state, 'unavailable')        // no threshold
  for (const t of [0, -5, NaN, Infinity, '67000', null]) assert.equal(parseAutoCompact({ ...ok, autoCompactThreshold: t }).state, 'unavailable', String(t))
  assert.equal(parseAutoCompact({ ...ok, autoCompactThreshold: 150000 }).reason, 'threshold above its compaction window')
  assert.equal(parseAutoCompact({ ...ok, rawMaxTokens: undefined, autoCompactThreshold: 300000 }, 200000).reason, 'threshold above the model window')
})

test('auto-compact: proximity from real tokens, one alert basis, honest labels', () => {
  const ac = parseAutoCompact({ isAutoCompactEnabled: true, autoCompactThreshold: 67000, rawMaxTokens: 100000, autocompactSource: 'env' }, 1_000_000)
  const ctx = { at: 0, tokens: 33000, window: 1_000_000, percent: 3 }
  assert.equal(compactProximity(ctx, ac), 49)
  assert.equal(compactProximity({ at: 0, percent: 3 }, ac), undefined)                       // no real tokens: no proximity
  assert.deepEqual(effectivePercent(ctx, ac, cfg), { pct: 49, basis: 'auto-compact', prox: 49 })
  assert.deepEqual(effectivePercent(ctx, ac, { ...cfg, alertBasis: 'window' }), { pct: 3, basis: 'window', prox: 49 })
  assert.deepEqual(effectivePercent(ctx, { state: 'unavailable', reason: 'x' }, cfg), { pct: 3, basis: 'window', prox: undefined })
  const m = bandModel(ctx, undefined, cfg, ac)
  assert.equal(m.label, 'ctx 3%'); assert.equal(m.ctxLevel, 'ok')                            // model-window figure preserved
  assert.deepEqual(m.compact, { text: 'auto-compact ≈49%', level: 'ok' })
  assert.equal(bandModel({ ...ctx, tokens: 60000 }, undefined, { ...cfg, alertBasis: 'window' }, ac).compact.level, 'unknown') // dim when not driving alerts
  assert.deepEqual(bandModel(ctx, undefined, cfg, { state: 'off' }).compact, { text: 'auto-compact off', level: 'unknown' })
  assert.equal(bandModel(ctx, undefined, cfg, { state: 'unavailable', reason: 'x' }).compact, undefined)
  const hot = { ...ctx, tokens: 56000 }
  assert.match(alertText('critical', hot, cfg, ac), /^Auto-compaction ≈84% of the way \(56k of the 67k-token threshold; approximate\)\. Consider a handoff now/)
  assert.match(alertText('warn', hot, { ...cfg, alertBasis: 'window' }, ac), /^Context at 3%/)
  assert.equal(sourceLabel('model-default'), 'model default'); assert.equal(sourceLabel(undefined), 'source not reported')
  assert.equal(autoCompactLine(ctx, ac), 'auto-compact at 67k tokens · compaction window 100k (set by CLAUDE_CODE_AUTO_COMPACT_WINDOW) · now ≈49% of the way')
  assert.equal(autoCompactLine(ctx, { state: 'on', threshold: 67000, forWindow: 1_000_000 }), 'auto-compact at 67k tokens · now ≈49% of the way') // no window/source reported: nothing invented
  assert.equal(compactionLine([]), undefined)
  assert.equal(compactionLine([{ trigger: 'manual', before: 41763, after: 9900 }]), '1 compaction · last manual: conversation 42k → 9.9k')
  assert.equal(compactionLine([{ trigger: 'auto' }, { trigger: 'manual' }]), '2 compactions · last manual')
  assert.match(autoCompactLine(ctx, null), /not read yet/)
  assert.match(autoCompactLine(ctx, { state: 'unavailable', reason: 'no threshold reported' }), /not available \(no threshold reported\)/)
})

test('static safety: only the local summary breakdown is ever requested', () => {
  const src = readFileSync(join(HERE, '..', 'hooks', 'register.tsx'), 'utf8')
  assert.ok(!/breakdown:\s*'full'|breakdown:\s*"full"/.test(src), 'full breakdown (token-count API) must never be requested')
  assert.equal((src.match(/breakdown:\s*'summary'/g) || []).length, 1)
})

test('F1 regression: switching measures never re-arms a fired alert', () => {
  const W = 200000
  const acOn = { state: 'on', threshold: 167000, forWindow: W }
  const ctx = { at: 0, tokens: 137000, window: W, percent: 68 }
  // auto-compact 82% → critical
  let r = evaluateAlert(NO_ALERTS, alertMeasures(ctx, acOn, cfg), cfg)
  assert.equal(r.alert, 'critical')
  // threshold transiently unavailable: window basis 68% is below 80-5, but must NOT re-arm critical
  r = evaluateAlert(r.memo, alertMeasures(ctx, null, cfg), cfg)
  assert.equal(r.alert, undefined); assert.equal(r.memo.critical, true)
  // threshold back at the same 82%: still no second critical
  r = evaluateAlert(r.memo, alertMeasures(ctx, acOn, cfg), cfg)
  assert.equal(r.alert, undefined)
  // the firing measure genuinely drops below 80-5 → re-armed, and a new crossing alerts again
  r = evaluateAlert(r.memo, alertMeasures({ ...ctx, tokens: 100000, percent: 50 }, acOn, cfg), cfg)
  assert.equal(r.memo.critical, false)
  r = evaluateAlert(r.memo, alertMeasures(ctx, acOn, cfg), cfg)
  assert.equal(r.alert, 'critical')
  // a different model window is a new scale: starts fresh
  const big = { at: 0, tokens: 820000, window: 1_000_000, percent: 82 }
  r = evaluateAlert(r.memo, alertMeasures(big, null, cfg), cfg)
  assert.equal(r.alert, 'critical')
})

test('F3 regression: a threshold read for another window never applies', () => {
  const ac = { state: 'on', threshold: 967000, forWindow: 1_000_000 }
  const ctx = { at: 0, tokens: 150000, window: 200000, percent: 75 }
  assert.equal(compactProximity(ctx, ac), undefined)
  assert.deepEqual(alertMeasures(ctx, ac, cfg), { all: { 'window@200000': 75 }, current: 'window@200000' })
  assert.equal(bandModel(ctx, undefined, cfg, ac).compact, undefined)
})

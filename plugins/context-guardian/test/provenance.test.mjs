// vNext Phase 3: metric provenance, freshness, diagnostics, the six-part glossary and how the pane shows them. Synthetic data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { METRICS, PROVENANCE_CLASSES, metricStatuses, freshnessOf, clockTime, statusLine, FRESHNESS_TEXT } from '../hooks/provenance.ts'
import { diagnose, ESTIMATE_GAP } from '../hooks/diagnostics.ts'
import { GLOSSARY, GLOSSARY_PARTS, HELP_INTRO } from '../hooks/glossary.ts'
import { paneView, lineRows } from '../hooks/pane-model.ts'
import { DEFAULTS, HYSTERESIS, NO_ALERTS, evaluateAlert } from '../hooks/core.ts'
import { BUDGET_DEFAULTS, RE_ARM, emptyBudget, addTurn, addCompaction, ID_WINDOW } from '../hooks/budget.ts'

const M = 1_000_000
const AC = { state: 'on', threshold: 967_000, compactWindow: M, source: 'model-default', forWindow: M }
// Each turn lasts 5 ms of engine time, so turn n completing at `at` started at `at - 5`.
const T = (n, at, usage = { input: 2, output: 4, cacheRead: 10_000, cacheWrite: 7_500 }, over = {}) => ({ n, at, durationMs: 5, aborted: false, ...(usage ? { usage } : {}), ...over })
const COMP = (at, forWindow = M) => ({ at, forWindow, rows: [{ name: 'Messages', tokens: 15_000, kind: 'used' }, { name: 'Free space', tokens: 900_000, kind: 'free' }] })
const EMPTY = { ctx: null, turns: [], series: [], ac: null, composition: null, compactions: [], limits: [], cost: null, budget: null }
// One healthy session: turn 1 ran 5-10, turn 2 ran 15-20 and was measured at 15.
const LIVE = {
  ctx: { at: 15, tokens: 15_500, window: M, percent: 2 }, turns: [T(1, 10), T(2, 20)], series: [1, 2], ac: AC, composition: COMP(15),
  compactions: [], limits: [{ kind: 'five_hour', percentUsed: 48 }], cost: 0.01, budget: { ...emptyBudget(1), turns: 2, input: 4, cacheWrite: 15_000, output: 8, activeMs: 10 },
  // Phase 5: the time of the draw and a readable history
  now: 30, history: { status: 'ok', total: 1, summary: { count: 1, elapsedMs: 60_000, activeMs: 9_000, turns: 3, fresh: 100, compactions: 0, recent: [], otherProjects: 0 } },
}
const byId = (i) => Object.fromEntries(metricStatuses(i).map((s) => [s.id, s]))
const PANE = { ...EMPTY, hidden: false, cfg: DEFAULTS, columns: 100, rows: 40, section: 'overview', plain: false }
const text = (v) => v.lines.map((l) => l.text).join('\n')

// ---- registry ----------------------------------------------------------------------------------------------------
test('every metric has a base class, a source and an existing glossary entry; the four classes are the only ones', () => {
  assert.deepEqual(PROVENANCE_CLASSES, ['OBSERVED', 'DERIVED', 'ESTIMATED', 'UNAVAILABLE'])
  const titles = new Set(GLOSSARY.map((g) => g.title))
  assert.equal(new Set(METRICS.map((m) => m.id)).size, METRICS.length, 'ids are unique')
  for (const m of METRICS) {
    assert.ok(['OBSERVED', 'DERIVED', 'ESTIMATED'].includes(m.base), m.id)
    assert.ok(m.source && m.label, m.id); assert.ok(titles.has(m.glossary), `${m.id} -> ${m.glossary}`)
  }
  // the classes the code assigns, metric by metric (a change here is a change of meaning)
  assert.deepEqual(Object.fromEntries(METRICS.map((m) => [m.id, m.base])), {
    context: 'OBSERVED', window: 'OBSERVED', trend: 'DERIVED', acThreshold: 'OBSERVED', acDistance: 'ESTIMATED', turnTokens: 'OBSERVED', turnInput: 'DERIVED', cacheHit: 'DERIVED',
    turnTime: 'OBSERVED', keptTotals: 'DERIVED', freshTokens: 'DERIVED', cost: 'ESTIMATED', rateLimits: 'OBSERVED', compactions: 'OBSERVED', compactionCount: 'DERIVED', composition: 'ESTIMATED',
    elapsed: 'DERIVED', active: 'DERIVED', history: 'DERIVED',                       // Phase 5
  })
})

test('a status is reported for every metric, in registry order, and its class is the base one when the data is there', () => {
  const s = metricStatuses(LIVE)
  assert.deepEqual(s.map((x) => x.id), METRICS.map((m) => m.id))
  for (const x of s) assert.equal(x.provenance, METRICS.find((m) => m.id === x.id).base, x.id)
})

// ---- unavailable telemetry -----------------------------------------------------------------------------------------
test('with nothing reported, every figure is UNAVAILABLE except the compaction history and count (zero is an observation)', () => {
  const s = byId(EMPTY)
  for (const [id, x] of Object.entries(s)) {
    if (id === 'compactions') assert.equal(x.provenance, 'OBSERVED')
    else if (id === 'compactionCount') assert.equal(x.provenance, 'DERIVED')
    else { assert.equal(x.provenance, 'UNAVAILABLE', id); assert.ok(x.note, `${id} says why`) }
    assert.equal(x.freshness, undefined, `${id} has no freshness without data`)
  }
  assert.match(s.context.note, /first response/); assert.match(s.rateLimits.note, /not reported/); assert.match(s.compactionCount.note, /earlier history unknown/)
})

test('partly reported figures: a percent worked out from tokens/window is DERIVED; missing cache figures or usage are UNAVAILABLE', () => {
  assert.equal(byId({ ...LIVE, ctx: { at: 15, tokens: 50_000, window: 200_000 } }).context.provenance, 'DERIVED')
  assert.match(byId({ ...LIVE, ctx: { at: 15, tokens: 50_000, window: 200_000 } }).context.note, /tokens over window/)
  assert.equal(byId({ ...LIVE, ctx: { at: 15, window: M } }).context.provenance, 'UNAVAILABLE')
  const noCache = byId({ ...LIVE, turns: [T(1, 10, { input: 5, output: 6 })] })
  assert.equal(noCache.turnTokens.provenance, 'OBSERVED'); assert.equal(noCache.cacheHit.provenance, 'UNAVAILABLE'); assert.match(noCache.cacheHit.note, /no cache figures/)
  assert.match(noCache.turnTokens.note, /cache read and cache write not reported/)
  assert.equal(noCache.turnInput.provenance, 'DERIVED', 'in is a sum, never OBSERVED'); assert.match(noCache.turnInput.note, /counts only what was reported/)
  assert.equal(byId(LIVE).turnInput.note, 'turn 2')
  const noUsage = byId({ ...LIVE, turns: [T(1, 10, null, { aborted: true })] })
  assert.equal(noUsage.turnTokens.provenance, 'UNAVAILABLE'); assert.match(noUsage.turnTokens.note, /turn 1 reported no usage \(interrupted\)/); assert.equal(noUsage.turnInput.provenance, 'UNAVAILABLE')
  assert.equal(noUsage.turnTime.provenance, 'OBSERVED', 'the duration is still reported')
  assert.match(byId({ ...LIVE, turns: [T(1, 10, null)], budget: null }).keptTotals.note, /turns without usage add nothing/)
  const acNo = byId({ ...LIVE, ac: { state: 'unavailable', reason: 'no threshold reported', forWindow: M } })
  assert.equal(acNo.acThreshold.provenance, 'UNAVAILABLE'); assert.equal(acNo.acThreshold.note, 'no threshold reported'); assert.equal(acNo.acDistance.provenance, 'UNAVAILABLE')
  const off = byId({ ...LIVE, ac: { state: 'off', source: 'settings' } })
  assert.equal(off.acThreshold.provenance, 'OBSERVED', 'off is a reported setting'); assert.equal(off.acDistance.note, 'auto-compaction is off')
  assert.equal(byId({ ...LIVE, cost: null }).cost.provenance, 'UNAVAILABLE'); assert.equal(byId({ ...LIVE, limits: [] }).rateLimits.provenance, 'UNAVAILABLE')
  assert.match(byId({ ...LIVE, budget: { ...LIVE.budget, missing: 1 } }).freshTokens.note, /1 turn without usage add nothing; a lower bound, unless a turn older than the last 200 ids repeats$/)
  // a turn without an id may be a counted repeat: the sum is then not a lower bound (Codex P3-R1 #2)
  const noId = byId({ ...LIVE, budget: { ...LIVE.budget, noId: 2, missing: 1 } }).freshTokens.note
  assert.match(noId, /2 without an id could include a repeat; no bound is guaranteed$/); assert.ok(!/lower bound/.test(noId))
})

// ---- stale data ----------------------------------------------------------------------------------------------------------
test('freshness claims only what the timestamps prove: current after the latest start, behind up to the previous completion, unknown between', () => {
  const turns = [T(1, 10), T(2, 20)]                                  // turn 2 completed at 20 with duration 5: it started at 15 or earlier
  assert.equal(freshnessOf(15, turns, []), 'current'); assert.equal(freshnessOf(19, turns, []), 'current'); assert.equal(freshnessOf(25, turns, []), 'current')
  assert.equal(freshnessOf(10, turns, []), 'behind', 'at the previous completion'); assert.equal(freshnessOf(4, turns, []), 'behind')
  // Codex P3-R3 #1: the completion time is read after the rest of the hook chain, so a reading just before completion-minus-duration may still
  // belong to the latest turn: between the previous completion and that point nothing is claimed
  assert.equal(freshnessOf(14, turns, []), 'unknown'); assert.equal(freshnessOf(11, turns, []), 'unknown')
  // a delayed completion handler (completion read 30 ms late) never turns a reading of that turn into "behind"
  assert.notEqual(freshnessOf(16, [T(1, 10), T(2, 50, undefined, { durationMs: 20 })], []), 'behind')
  assert.equal(freshnessOf(3, [], []), 'current', 'before any turn nothing newer exists')
  // a start-up reading with only the first turn kept: not provably the first turn's
  assert.equal(freshnessOf(3, [T(1, 10)], []), 'unknown'); assert.equal(freshnessOf(6, [T(1, 10)], []), 'current')
  // history_turns 1: only the latest turn is kept; an old reading is never "current"
  assert.equal(freshnessOf(50, [T(9, 100)], []), 'unknown'); assert.equal(freshnessOf(96, [T(9, 100)], []), 'current')
  // no usable duration: a read between turns followed by a turn without a duration is unknown, not current (Codex P3-R3 #1)
  const nd = [T(1, 10), T(2, 20, undefined, { durationMs: NaN })]
  assert.equal(freshnessOf(15, nd, []), 'unknown'); assert.equal(freshnessOf(10, nd, []), 'behind'); assert.equal(freshnessOf(20, nd, []), 'current', 'at or after the completion')
  assert.equal(freshnessOf(96, [T(9, 100, undefined, { durationMs: undefined })], []), 'unknown'); assert.equal(freshnessOf(96, [T(1, 100, undefined, { durationMs: -1 })], []), 'unknown')
  assert.equal(freshnessOf(15, turns, [{ at: 16, trigger: 'manual' }]), 'pre-compaction'); assert.equal(freshnessOf(16, turns, [{ at: 16, trigger: 'manual' }]), 'pre-compaction')
  assert.equal(freshnessOf(17, turns, [{ at: 16, trigger: 'auto' }]), 'current')
})

test('stale figures are labelled: context and distance pre-compaction or behind, threshold stale or for another window, composition for another window is UNAVAILABLE', () => {
  const pre = byId({ ...LIVE, compactions: [{ at: 18, trigger: 'manual', before: 1, after: 1 }] })
  assert.equal(pre.context.freshness, 'pre-compaction'); assert.equal(pre.acDistance.freshness, 'pre-compaction'); assert.equal(pre.composition.freshness, 'pre-compaction')
  assert.equal(pre.compactions.at, 18)
  const behind = byId({ ...LIVE, ctx: { ...LIVE.ctx, at: 10 } })
  assert.equal(behind.context.freshness, 'behind'); assert.equal(behind.window.freshness, 'behind')
  assert.equal(byId({ ...LIVE, ac: { ...AC, stale: true } }).acThreshold.freshness, 'stale')
  const other = byId({ ...LIVE, ac: { ...AC, forWindow: 200_000 }, composition: COMP(15, 200_000) })
  assert.equal(other.acThreshold.freshness, 'other-window'); assert.equal(other.acDistance.provenance, 'UNAVAILABLE'); assert.match(other.acDistance.note, /another window/)
  assert.equal(other.composition.provenance, 'UNAVAILABLE'); assert.equal(other.composition.freshness, 'other-window')
  for (const f of Object.keys(FRESHNESS_TEXT)) assert.ok(FRESHNESS_TEXT[f])
})

test('clock time only for plausible wall-clock readings; status lines name class, source and freshness', () => {
  assert.equal(clockTime(15), undefined, 'a test clock is not a time of day'); assert.equal(clockTime(undefined), undefined); assert.equal(clockTime(NaN), undefined)
  assert.equal(clockTime(Date.UTC(2026, 10, 4, 14, 2, 11)), '14:02:11 UTC')
  const line = statusLine(byId({ ...LIVE, ctx: { ...LIVE.ctx, at: Date.UTC(2026, 10, 4, 14, 2, 11) }, turns: [] }).context)
  assert.equal(line, 'Context % · OBSERVED · session.measure or the start-up usage read (last API response) · current · 14:02:11 UTC')
  assert.equal(statusLine(byId(EMPTY).cost, true), 'Session cost | UNAVAILABLE | session.measure or the start-up usage read (Claude Code\'s estimate) | not reported')
})

// ---- diagnostics ----------------------------------------------------------------------------------------------------------
const D = (over = {}) => diagnose({ ...LIVE, cfg: DEFAULTS, hidden: false, ...over })
const ids = (ds) => ds.map((x) => `${x.level}:${x.id}`)
test('a healthy session has no diagnostics; every diagnostic carries a fix', () => {
  assert.deepEqual(D(), [])
  const all = [...D({ configWarnings: ['x'] }), ...D({ ctx: null }), ...D({ hidden: true }), ...D({ cfg: { ...DEFAULTS, handoffCommand: '' } }), ...D({ ac: { state: 'off' } })]
  for (const x of all) { assert.ok(x.fix.length > 10, x.id); assert.ok(!/undefined|\$\{/.test(x.text + x.fix), x.id) }
})
test('diagnostics: configuration, missing context, stale figures, the threshold, usage gaps, estimate gap, controls', () => {
  assert.deepEqual(ids(D({ configWarnings: ['warn_percent must be between 1 and 99; using 60'] })), ['warn:config'])
  assert.match(D({ configWarnings: ['a', 'b'] })[0].text, /^options ignored: a; b$/)
  assert.deepEqual(ids(D({ ctx: null })), ['warn:no-context'], 'turns completed with usage but no context reported')
  assert.deepEqual(ids(D({ ctx: null, turns: [], budget: null })), [], 'no turn yet is not a problem')
  assert.deepEqual(ids(D({ ctx: null, turns: [T(1, 10, null)], budget: null })), [], 'turns without usage alone do not prove missing context')
  assert.deepEqual(ids(D({ compactions: [{ at: 18, trigger: 'manual' }] })), ['info:context-pre-compaction', 'info:composition-pre-compaction'])
  assert.deepEqual(ids(D({ ctx: { ...LIVE.ctx, at: 10 } })), ['info:context-behind'])
  assert.deepEqual(ids(D({ ctx: { ...LIVE.ctx, at: 12 } })), ['info:context-freshness-unknown'], 'between the previous completion and the latest start')
  assert.deepEqual(ids(D({ turns: [T(9, 100, undefined, { durationMs: undefined })], budget: null, composition: null })), ['info:context-freshness-unknown'])
  for (const x of [...D({ compactions: [{ at: 18, trigger: 'manual' }] }), ...D({ composition: COMP(15, 200_000) }), ...D({ ctx: { ...LIVE.ctx, tokens: 10_000 } })].filter((x) => /^composition|^estimate/.test(x.id))) assert.match(x.fix, /reopen \/guardian/, `${x.id} names the retry, never promises a re-read (Codex P3-R1 #4)`)
  assert.match(D({ ctx: { ...LIVE.ctx, at: 10 }, turns: [T(1, 10), T(2, 20, null)] })[0].text, /turn 2 \(it reported no usage\)/)
  assert.deepEqual(ids(D({ ac: { state: 'unavailable', reason: 'no threshold reported' } })), ['warn:ac-unavailable'])
  assert.match(D({ ac: { state: 'unavailable', reason: 'no threshold reported' } })[0].text, /alerts measure against the model window instead/)
  assert.deepEqual(ids(D({ ac: { state: 'unavailable', reason: 'r' }, cfg: { ...DEFAULTS, alertBasis: 'window' } })), ['info:ac-unavailable'])
  assert.deepEqual(ids(D({ ac: { state: 'off', source: 'settings' } })), ['info:ac-off']); assert.match(D({ ac: { state: 'off', source: 'settings' } })[0].text, /\(settings\)/)
  assert.deepEqual(ids(D({ ac: { ...AC, stale: true } })), ['info:ac-stale'])
  assert.deepEqual(ids(D({ ac: { ...AC, forWindow: 200_000 } })), ['info:ac-other-window'])
  assert.deepEqual(ids(D({ budget: { ...LIVE.budget, missing: 2, noId: 1 } })), ['info:usage-missing', 'info:turn-no-id'])
  // Codex P3-R2 #1: with both gaps nothing claims a lower bound; with missing usage alone it does
  const both = D({ budget: { ...LIVE.budget, missing: 2, noId: 1 } }).map((x) => x.text).join(' ')
  assert.ok(!/lower bound/.test(both), both); assert.match(both, /add nothing to the token totals/); assert.match(both, /is not a bound/)
  assert.match(D({ budget: { ...LIVE.budget, missing: 1 } })[0].text, /^1 turn reported no usage and adds nothing to the token totals, so they are a lower bound \(unless a turn older than the last 200 ids repeats\)$/)
  const hv = paneView({ ...PANE, ...LIVE, section: 'help', budget: { ...LIVE.budget, missing: 2, noId: 1 } }).lines, terms = hv.findIndex((l) => l.kind === 'title' && l.text === 'Terms')
  assert.ok(!/lower bound/.test(hv.slice(0, terms).map((l) => l.text).join('\n')), 'the live part of Help (Diagnostics, Data sources) never claims a bound with both gaps')
  assert.deepEqual(ids(D({ composition: COMP(15, 200_000) })), ['info:composition-other-window'])
  assert.deepEqual(ids(D({ ctx: { ...LIVE.ctx, tokens: 10_000 } })), ['info:estimate-gap'], '15k estimate vs 10k measured')
  assert.deepEqual(ids(D({ ctx: { ...LIVE.ctx, tokens: Math.round(15_000 / (1 + ESTIMATE_GAP)) + 1 } })), [], 'within the gap')
  assert.deepEqual(ids(D({ hidden: true })), ['info:band-hidden']); assert.deepEqual(ids(D({ hidden: true, cfg: { ...DEFAULTS, showBand: false } })), [])
  assert.deepEqual(ids(D({ cfg: { ...DEFAULTS, handoffCommand: '' } })), ['info:handoff-off'])
})

// ---- glossary ---------------------------------------------------------------------------------------------------------------
test('every glossary entry has all six parts, valid classes and no placeholder text', () => {
  assert.deepEqual(GLOSSARY_PARTS.map((p) => p[0]), ['source', 'calculation', 'reading', 'limits', 'example'])
  for (const g of GLOSSARY) {
    for (const k of ['title', 'text', 'source', 'calculation', 'reading', 'limits', 'example']) { assert.ok(typeof g[k] === 'string' && g[k].trim().length > 3, `${g.title}.${k}`); assert.ok(!/undefined|\$\{|TODO/.test(g[k]), `${g.title}.${k}`) }
    for (const c of g.classes) assert.ok(PROVENANCE_CLASSES.includes(c), `${g.title} ${c}`)
  }
  assert.equal(new Set(GLOSSARY.map((g) => g.title)).size, GLOSSARY.length)
  const terms = new Set(GLOSSARY.flatMap((g) => g.terms))
  for (const t of [...PROVENANCE_CLASSES, 'trend', 'time', 'int.', 'diagnostics']) assert.ok(terms.has(t), t)
  for (const c of PROVENANCE_CLASSES) assert.match(HELP_INTRO, new RegExp(c))
})
test('figures quoted in the glossary match the code', () => {
  const g = Object.fromEntries(GLOSSARY.map((x) => [x.title, x]))
  const thr = g['Thresholds and status']
  assert.match(thr.source, new RegExp(`default ${DEFAULTS.warnPercent}% and ${DEFAULTS.criticalPercent}%`))
  assert.match(thr.calculation, new RegExp(`same measure that fired it falls below its threshold minus ${HYSTERESIS} points; switching between the two measures never re-arms it`))
  // ... and the rule it states is the rule the code runs (Codex P3-R1 #5): boundary, measure switch, unreadable measure
  const cfg = DEFAULTS, W = 'window@200000', A = 'auto-compact@200000:160000'
  let r = evaluateAlert(NO_ALERTS, { all: { [W]: 60 }, current: W }, cfg); assert.equal(r.alert, 'warn')
  r = evaluateAlert(r.memo, { all: { [W]: 60 - HYSTERESIS }, current: W }, cfg); assert.equal(r.memo.warned, true, 'exactly threshold minus 5: still latched')
  r = evaluateAlert(r.memo, { all: { [W]: 60 - HYSTERESIS - 0.1 }, current: W }, cfg); assert.equal(r.memo.warned, false, 'below threshold minus 5: re-armed')
  r = evaluateAlert(NO_ALERTS, { all: { [W]: 61 }, current: W }, cfg)
  r = evaluateAlert(r.memo, { all: { [W]: 61, [A]: 10 }, current: A }, cfg); assert.equal(r.memo.warned, true, 'switching to the other measure does not re-arm')
  r = evaluateAlert(r.memo, { all: { [A]: 10 }, current: A }, cfg); assert.equal(r.memo.warned, true, 'the firing measure unreadable: stays quiet')
  assert.match(g['Compaction count'].limits, new RegExp(`default ${BUDGET_DEFAULTS.compactions}\\)`))
  assert.match(g['Token alerts'].calculation, new RegExp(`about ${Math.round((1 - RE_ARM) * 100)}% below`))
  assert.match(g['Prepare handoff'].source, new RegExp(DEFAULTS.handoffCommand))
  assert.match(g['Trend'].limits, /up to 200 measurements/); assert.match(readFileSync(new URL('../hooks/register.tsx', import.meta.url), 'utf8'), /SERIES_CAP = 200\b/)
})

// ---- the pane ---------------------------------------------------------------------------------------------------------------
test('Help shows diagnostics, every data source with its class, then every term with its parts, in every mode', () => {
  for (const [columns, rows] of [[120, 40], [80, 40], [46, 11], [28, 8]]) {
    const v = paneView({ ...PANE, ...LIVE, section: 'help', columns, rows }), t = text(v)
    const at = (s) => v.lines.findIndex((l) => l.kind === 'title' && l.text === s)
    assert.ok(at('Diagnostics') >= 0 && at('Diagnostics') < at('Data sources') && at('Data sources') < at('Terms'), `${columns}x${rows} order`)
    assert.match(t, /No problems detected/)
    for (const m of METRICS) assert.ok(v.lines.some((l) => l.text.startsWith(`${m.label} · ${m.base} · ${m.source}`)), `${columns}x${rows} ${m.id}`)
    for (const g of GLOSSARY) for (const [k, label] of GLOSSARY_PARTS) assert.ok(v.lines.some((l) => l.text === `${label}: ${g[k]}`), `${g.title} ${k}`)
  }
  const bad = text(paneView({ ...PANE, ...LIVE, section: 'help', configWarnings: ['warn_percent must be between 1 and 99; using 60'] }))
  assert.match(bad, /^! option ignored: warn_percent/m); assert.match(bad, /Correct the option in \/config/)
  const plainEmpty = paneView({ ...PANE, section: 'help', plain: true })
  assert.ok(plainEmpty.lines.some((l) => l.kind === 'dim' && /^Context % \| UNAVAILABLE \| /.test(l.text)), 'unavailable sources are dim, ASCII separators in plain mode')
})
test('Full mode leads with one issue line only when something needs action, and still fits its rows', () => {
  const healthy = paneView({ ...PANE, ...LIVE })
  assert.ok(!healthy.lines.some((l) => l.text.startsWith('! ')))
  const many = Array.from({ length: 60 }, (_, k) => T(k + 1, k + 1))
  for (const [columns, rows] of [[48, 70], [48, 50], [100, 60], [40, 40]]) {
    const st = { ...PANE, ...LIVE, turns: many, ctx: { ...LIVE.ctx, at: 100 }, columns, rows }
    const v = paneView({ ...st, configWarnings: ['band_layout must be one of auto, compact, minimal; using auto'] }), without = paneView(st)
    assert.match(v.lines[0].text, /^! option ignored: band_layout .* · see Help$/, `${columns}x${rows}`); assert.equal(v.lines[0].level, 'warn')
    const turnRows = v.lines.filter((l) => l.kind === 'row' && /^\s*\d+\s/.test(l.text)).length
    // It fills the rows exactly, unless the turn table is already at its minimum of 5 rows (the docked pane then scrolls).
    assert.ok(v.neededRows === rows || turnRows === 5, `${columns}x${rows} needed ${v.neededRows}, ${turnRows} turn rows`)
    // The line costs at most its own rows: the turn table gives way, nothing else is dropped.
    assert.ok(v.neededRows - without.neededRows <= lineRows(v.lines[0], columns), `${columns}x${rows} extra`)
    assert.deepEqual(v.lines.slice(1).filter((l) => l.kind !== 'row').map((l) => l.text), without.lines.filter((l) => l.kind !== 'row').map((l) => l.text), `${columns}x${rows} same cards`)
  }
  assert.equal(paneView({ ...PANE, ...LIVE, turns: many, ctx: { ...LIVE.ctx, at: 100 }, configWarnings: ['x'], columns: 48, rows: 70 }).neededRows, 70)
  const two = paneView({ ...PANE, ...LIVE, ac: { state: 'unavailable', reason: 'r' }, configWarnings: ['x'] })
  assert.match(two.lines[0].text, /^! 2 issues: option ignored: x/)
  const info = paneView({ ...PANE, ...LIVE, hidden: true })
  assert.ok(!info.lines.some((l) => l.text.startsWith('! ')), 'an info diagnostic does not lead the dashboard')
})
test('Sections overview shows the issue line when there is room and drops it before any figure', () => {
  const st = { ...PANE, ...LIVE, configWarnings: ['x'], section: 'overview' }
  assert.match(text(paneView({ ...st, columns: 76, rows: 16 })), /^! option ignored: x/m)
  const tight = paneView({ ...st, columns: 76, rows: 11 })
  assert.ok(tight.lines.some((l) => l.text === 'Context'), 'figures stay'); assert.ok(tight.neededRows <= 11)
})
test('new Phase 3 modules make no engine calls and use no timers, network or storage', () => {
  for (const f of ['provenance.ts', 'diagnostics.ts', 'glossary.ts']) {
    const src = readFileSync(new URL('../hooks/' + f, import.meta.url), 'utf8')
    assert.ok(!/\$\.|fetch\(|setTimeout|setInterval|Date\.now|import .*node:|\.store\b/.test(src), f)
  }
})

test('Session card: "at least" only when every gap lowers the sum; a turn without an id is named as a possible repeat', () => {
  const line = (b) => paneView({ ...PANE, ...LIVE, budget: { ...LIVE.budget, ...b } }).lines.find((l) => l.text.startsWith('observed fresh tokens'))?.text
  assert.match(line({}), /^observed fresh tokens 15k \(input/)
  assert.match(line({ missing: 1 }), /^observed fresh tokens at least 15k \(input/)
  assert.match(line({ noId: 1 }), /^observed fresh tokens 15k \(may include a repeated turn\) \(input/)
  assert.match(line({ noId: 1, missing: 1 }), /^observed fresh tokens 15k \(may include a repeated turn\)/)
})

test('the wording of de-duplication limits matches budget.ts (Codex P3-R4 #1-#3; behaviour unchanged)', () => {
  // turn ids: an id evicted from the window and seen again is counted again, without raising noId
  const u = { input: 1, output: 1 }
  let b = emptyBudget(0)
  for (let k = 0; k <= ID_WINDOW; k++) b = addTurn(b, `id-${k}`, u).budget
  const again = addTurn(b, 'id-0', u)
  assert.equal(again.counted, true); assert.equal(again.budget.noId, 0); assert.equal(addTurn(b, `id-${ID_WINDOW}`, u).counted, false)
  assert.equal(ID_WINDOW, 200, 'the glossary and notes quote 200')
  const g = Object.fromEntries(GLOSSARY.map((x) => [x.title, x]))
  assert.match(g['Token alerts'].limits, /ids are remembered for the last 200 turns/)
  // compactions: only a repeat of the previous one, with both counts, less than 2 s later
  const c0 = addCompaction(emptyBudget(0), { at: 0, trigger: 'manual', before: 10, after: 2 }).budget
  assert.equal(addCompaction(c0, { at: 1999, trigger: 'manual', before: 10, after: 2 }).counted, false)
  assert.equal(addCompaction(c0, { at: 2000, trigger: 'manual', before: 10, after: 2 }).counted, true, 'at 2 s it counts')
  const nc = addCompaction(emptyBudget(0), { at: 0, trigger: 'manual' }).budget
  assert.equal(addCompaction(nc, { at: 10, trigger: 'manual' }).counted, true, 'without counts it always counts')
  assert.match(g['Compaction count'].calculation, /same trigger, same before and after counts, less than 2 s later\) counts once; events without both counts are always counted/)
  // the generic option fix does not promise defaults for a rejected handoff command
  const fix = D({ configWarnings: ['handoff_command must be a single-line slash command; handoff button disabled'] })[0].fix
  assert.match(fix, /the fallback each message names applies \(a default value, or the handoff button turned off\)/); assert.ok(!/defaults apply/.test(fix))
})

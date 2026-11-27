// Unit tests for the /guardian pane view model (M3 dashboard). Synthetic data; the figures in REAL come from the live T2-A run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { paneView, paneMode, bar, parseSection, paneLayoutOf, lineRows, PANE_SECTIONS } from '../hooks/pane-model.ts'
import { cellWidth } from '../hooks/view-model.ts'
import { DEFAULTS } from '../hooks/core.ts'
import { emptyBudget } from '../hooks/budget.ts'

const M = 1_000_000
const USAGE = (n, over = {}) => ({ n, at: 1, durationMs: 1500, aborted: false, usage: { input: 2, output: 4, cacheRead: 10_000, cacheWrite: 7_500, ...over } })
const BASE = { ctx: null, turns: [], series: [], limits: [], cost: null, compactions: [], hidden: false, ac: null, cfg: DEFAULTS, composition: null, columns: 100, rows: 40, section: 'overview', plain: false }
const AC = { state: 'on', threshold: 967_000, compactWindow: M, source: 'model-default', forWindow: M }
const STATES = {
  'no data': {},
  real: { ctx: { at: 5, tokens: 18_000, window: M, percent: 2 }, turns: [USAGE(1)], series: [2], ac: AC, cost: 0.0016, limits: [{ kind: 'five_hour', percentUsed: 48, resetsAt: '2026-10-23T22:40:00.000Z' }, { kind: 'seven_day', percentUsed: 38, resetsAt: '2026-10-29T14:00:00.000Z' }] },
  critical: { ctx: { at: 9, tokens: 850_000, window: M, percent: 85 }, turns: [USAGE(1), USAGE(2), { ...USAGE(3), aborted: true }, USAGE(4)], series: [10, 40, 85], ac: { ...AC, threshold: 900_000 }, cost: 3.5, hidden: true, compactions: [{ at: 2, trigger: 'manual', before: 170_000, after: 30_000 }] },
  'after compaction': { ctx: { at: 3, tokens: 120_000, window: 200_000, percent: 60 }, turns: [USAGE(1)], ac: { ...AC, forWindow: 200_000, threshold: 167_000, stale: true }, compactions: [{ at: 4, trigger: 'manual', before: 120_000, after: 10_000 }] },
  'no usage turn': { ctx: { at: 1, window: 200_000 }, turns: [{ n: 1, at: 1, durationMs: 1, aborted: true }], ac: { state: 'unavailable', reason: 'x' } },
}
const FULL_ORDER = ['Context', 'Auto-compaction', 'Last turn', 'Turns', 'Session', 'Limits', 'Compactions', 'Composition (estimate)']
const view = (state, over = {}) => paneView({ ...BASE, ...STATES[state], ...over })
const COLS = [10, 20, 28, 30, 36, 40, 46, 56, 76, 100, 160]
const ROWS = [4, 6, 8, 10, 11, 16, 21, 22, 24, 40]

test('mode selection follows the spec thresholds', () => {
  assert.equal(paneMode(48, 38), 'full'); assert.equal(paneMode(40, 22), 'full'); assert.equal(paneMode(39, 40), 'sections'); assert.equal(paneMode(76, 11), 'sections')
  assert.equal(paneMode(100, 21), 'sections'); assert.equal(paneMode(100, 10), 'sections'); assert.equal(paneMode(100, 9), 'strip'); assert.equal(paneMode(29, 40), 'strip'); assert.equal(paneMode(30, 10), 'sections')
})

test('bar: clamped, minimum fill, overflow marker, too small, ASCII variant', () => {
  assert.equal(bar(0, 100, 10, false), '░'.repeat(10))
  assert.equal(bar(2, 100, 10, false), '█' + '░'.repeat(9), 'any positive value fills at least one cell')
  assert.equal(bar(50, 100, 10, false), '█'.repeat(5) + '░'.repeat(5))
  assert.equal(bar(100, 100, 10, false), '█'.repeat(10))
  assert.equal(bar(150, 100, 10, false), '█'.repeat(9) + '▸', 'overflow marker in the last cell')
  assert.equal(bar(-5, 100, 10, false), '░'.repeat(10))
  assert.equal(bar(50, 100, 5, false), undefined, 'under 6 cells: the number is shown alone')
  assert.equal(bar(undefined, 100, 10, false), undefined); assert.equal(bar(NaN, 100, 10, false), undefined); assert.equal(bar(5, 0, 10, false), undefined)
  assert.equal(bar(50, 100, 10, true), '#'.repeat(5) + '-'.repeat(5)); assert.equal(bar(150, 100, 10, true), '#'.repeat(9) + '>')
})

test('parseSection and paneLayoutOf', () => {
  assert.equal(parseSection('tokens'), 'tokens'); assert.equal(parseSection('  Limits '), 'limits'); assert.equal(parseSection('session'), 'limits'); assert.equal(parseSection('compact'), 'compaction'); assert.equal(parseSection('ctx'), 'overview')
  for (const bad of ['', 'help me', undefined, null, 42, 'constructor', '__proto__', 'toString', 'helpx']) assert.equal(parseSection(bad), undefined, String(bad))
  assert.equal(parseSection('help'), 'help'); for (const k of ['diagnostics', 'Diag', 'sources', 'provenance', 'status']) assert.equal(parseSection(k), 'help', k); assert.equal(parseSection('Glossary'), 'help'); assert.equal(parseSection('?'), 'help'); assert.equal(parseSection('composition'), 'composition'); assert.equal(parseSection('mix'), 'composition')
  assert.equal(paneLayoutOf({ pane_layout: 'classic' }), 'classic'); assert.equal(paneLayoutOf({ pane_layout: 'auto' }), 'auto'); assert.equal(paneLayoutOf({ pane_layout: 'x' }), 'auto'); assert.equal(paneLayoutOf(undefined), 'auto')
})

test('every size x state x section: header fits, Prepare handoff is in the first action row, no unbreakable line overflows', () => {
  for (const state of Object.keys(STATES)) for (const columns of COLS) for (const rows of ROWS) for (const section of PANE_SECTIONS) {
    const v = view(state, { columns, rows, section }); const tag = `${state} ${columns}x${rows} ${section} (${v.mode})`
    assert.ok(cellWidth(v.header.text) <= v.columns, `header fits: ${tag}`)
    assert.ok(v.actions.length >= 1 && v.actions[0].some((a) => a.id === 'handoff'), `Prepare handoff in the first action row: ${tag}`)
    for (const row of v.actions.concat(v.picker ?? [])) assert.ok(row.reduce((n, b) => n + cellWidth(b.label) + 4, 0) + row.length - 1 <= Math.max(v.columns, cellWidth(row[0].label) + 4), `button row fits: ${tag}`)
    if (v.columns >= 20) for (const l of v.lines) if (l.kind === 'bar' || l.kind === 'row' || l.kind === 'head') assert.ok(cellWidth(l.text) <= v.columns, `${l.kind} fits: "${l.text}" ${tag}`)
    if (v.mode === 'sections' && v.neededRows > v.rows) assert.ok(v.lines.every((l) => l.prio === 1), `only essential lines remain when it cannot fit: ${tag}`)
    assert.ok(v.lines.length > 0, tag)
  }
})

test('sections mode at the sizes measured live (46-78 columns, 11 rows) fits every section without scrolling', () => {
  for (const state of ['no data', 'real', 'critical', 'after compaction']) for (const columns of [46, 50, 76, 78]) for (const section of PANE_SECTIONS.filter((s) => s !== 'help')) {   // Help is long by design: it scrolls
    const v = view(state, { columns, rows: 11, section })
    assert.equal(v.mode, 'sections')
    assert.ok(v.neededRows <= 11, `${state} ${columns} ${section}: needs ${v.neededRows}`)
    assert.ok(v.actions[0].some((a) => a.id === 'handoff'))
  }
})

test('the action row and header are the first two rows in every mode (clipping at the bottom cannot hide them)', () => {
  for (const [columns, rows] of [[100, 40], [76, 11], [28, 8], [30, 10]]) {
    const v = view('critical', { columns, rows }); assert.ok(v.header.text.length > 0); assert.ok(v.actions.length >= 1)
    assert.ok(v.neededRows - v.lines.reduce((n, l) => n + lineRows(l, v.columns), 0) <= 1 + 2 + (v.picker?.length ?? 0), 'header + actions + picker precede the content')
  }
})

test('full mode keeps the classic pane texts (so existing behaviour and tests carry over)', () => {
  const v = view('critical', { section: 'overview' }); const texts = v.lines.map((l) => l.text)
  assert.equal(v.mode, 'full')
  assert.ok(texts.includes('1 compaction · last manual: conversation 170k → 30k'))
  assert.ok(texts.includes('(conversation size as Claude Code counts it, not the full request)'))
  assert.ok(texts.some((t) => /^auto-compact at 900k tokens/.test(t)))
  assert.ok(texts.some((t) => /^trend /.test(t)))
  // vNext order: measured figures first, the long Composition estimate last (was Context, Auto-compaction, Composition, Last turn, Limits, Compactions, Session, Turns).
  assert.deepEqual(v.lines.filter((l) => l.kind === 'title').map((l) => l.text), FULL_ORDER)
  const real = view('real').lines.map((l) => l.text)
  assert.ok(real.includes('5-hour rate limit 48% used, resets 2026-10-23 22:40 UTC')); assert.ok(real.includes("session cost $0.00 (Claude Code's estimate)"))
  assert.ok(view('no data').lines.some((l) => l.text === 'rate limits: not reported by the API in this session'))
})

test('header: status word, CTX, tokens and AC; shortened from the right; never colour-only', () => {
  assert.equal(view('real', { columns: 100 }).header.text, 'OK · CTX 2% · 18k of 1.00M · AC ≈2%')
  assert.equal(view('real', { columns: 30 }).header.text, 'OK · CTX 2% · AC ≈2%')
  assert.equal(view('real', { columns: 16 }).header.text, 'OK · CTX 2%')
  assert.equal(view('critical', { columns: 100 }).header.text.startsWith('✖CRIT · CTX 85%'), true)
  assert.equal(view('no data', { columns: 100 }).header.text, '— · CTX — · waiting for the first response')
  assert.equal(view('real', { columns: 100, plain: true }).header.text, 'OK | CTX 2% | 18k of 1.00M | AC ~2%')
  assert.match(view('critical', { plain: true }).header.text, /^CRIT \| CTX 85%/)
  assert.equal(view('critical').header.level, 'critical')
})

test('stale figures are labelled after a compaction until the next response', () => {
  const stale = view('after compaction', { section: 'overview' }).lines.map((l) => l.text)
  assert.ok(stale.some((t) => /120k of 200k tokens · as of the last response, before the compaction/.test(t)))
  assert.ok(stale.some((t) => /threshold is re-read after the next response/.test(t)))
  const fresh = view('after compaction', { ctx: { at: 5, tokens: 20_000, window: 200_000, percent: 10 }, ac: { ...AC, forWindow: 200_000, threshold: 167_000 } }).lines.map((l) => l.text)
  assert.ok(!fresh.some((t) => /before the compaction/.test(t)) && !fresh.some((t) => /re-read after/.test(t)))
  assert.ok(view('real').lines.every((l) => !/before the compaction/.test(l.text)))
})

test('sections: each shows its own cards; the picker marks the selected one and shortens when narrow', () => {
  const titles = (v) => v.lines.filter((l) => l.kind === 'title').map((l) => l.text)
  assert.deepEqual(titles(view('real', { columns: 76, rows: 11, section: 'overview' })), ['Context', 'Auto-compaction'])
  assert.deepEqual(titles(view('real', { columns: 76, rows: 11, section: 'tokens' })), ['Last turn', 'Turns'])
  assert.deepEqual(titles(view('real', { columns: 76, rows: 11, section: 'limits' })), ['Limits', 'Session'])
  assert.deepEqual(titles(view('real', { columns: 76, rows: 11, section: 'compaction' })), ['Compactions', 'Auto-compaction'])
  const wide = view('real', { columns: 76, rows: 11, section: 'tokens' }).picker; assert.equal(wide.length, 1); assert.deepEqual(wide[0].map((c) => c.label), ['Overview', '•Tokens', 'Composition', 'Limits', 'Compaction', 'Help'])
  const narrow = view('real', { columns: 30, rows: 11, section: 'limits' }).picker; assert.ok(narrow.flat().every((c) => cellWidth(c.label) <= 4)); assert.equal(narrow.flat().filter((c) => c.selected).length, 1)
  assert.equal(view('real', { columns: 76, rows: 11, section: 'bogus' }).section, 'overview')
})

test('strip mode: header, actions and five facts (Phase 5: the session timer is the fifth)', () => {
  const v = view('critical', { columns: 28, rows: 8 }); assert.equal(v.mode, 'strip'); assert.equal(v.picker, null); assert.equal(v.lines.length, 5)
  assert.match(v.lines[4].text, /^time (—|\d{2}:\d{2}:\d{2}) · active \d{2}:\d{2}:\d{2}$/); assert.equal(v.lines[4].prio, 2)
  assert.ok(v.lines[0].text.startsWith('AC at 900k')); assert.match(v.lines[3].text, /1 compaction · cost \$3\.50 est\./)
  assert.equal(view('no data', { columns: 28, rows: 8 }).lines[1].text, 'no turns yet')
})

test('turn table collapses with width and keeps the newest row', () => {
  const wide = view('critical', { columns: 100, rows: 40 }).lines.filter((l) => l.kind === 'row'); assert.equal(wide.length, 4)
  const mid = view('critical', { columns: 76, rows: 11, section: 'tokens' }); assert.ok(mid.lines.some((l) => l.kind === 'row' && /^\s+4 /.test(l.text)), 'newest turn kept')
  const h40 = view('critical', { columns: 40, rows: 22, section: 'tokens' }).lines.find((l) => l.kind === 'head').text; assert.match(h40, /hit/); assert.doesNotMatch(h40, /c\.read/)
  const h30 = view('critical', { columns: 30, rows: 12, section: 'tokens' }).lines.find((l) => l.kind === 'head').text; assert.doesNotMatch(h30, /hit/)
  assert.ok(view('critical', { columns: 50, rows: 40 }).lines.filter((l) => l.kind === 'row').every((l) => cellWidth(l.text) <= 50), 'interrupted rows are shortened to fit')
})

test('plain (minimal) layout: bars and status are ASCII', () => {
  const v = view('critical', { plain: true, columns: 60 })
  for (const l of v.lines) if (l.kind === 'bar') assert.ok(/^[#\->]+ /.test(l.text) || !/[█░▸]/.test(l.text), l.text)
  assert.ok(!/[▲✖█░▸]/.test(v.header.text))
})

test('hidden band offers Show band next to Prepare handoff; handoff_command empty removes the handoff button', () => {
  const v = view('critical', { columns: 100 }); assert.deepEqual(v.actions.flat().map((a) => a.id), ['handoff', 'show-band', 'help'])
  assert.deepEqual(view('critical', { columns: 30, rows: 12 }).actions.map((r) => r.map((a) => a.id)), [['handoff'], ['show-band']], 'wraps to a second row when narrow')
  const none = view('critical', { cfg: { ...DEFAULTS, handoffCommand: '' }, hidden: false }); assert.deepEqual(none.actions.flat().map((a) => a.id), ['help'])
  assert.deepEqual(view('critical', { cfg: { ...DEFAULTS, handoffCommand: '' } }).actions.flat().map((a) => a.id), ['show-band', 'help'])
})

test('M5 budget lines: observed wording, strip fact only when reached, header and actions stay first at every size', async () => {
  const { emptyBudget, addTurn, addCompaction } = await import('../hooks/budget.ts')
  let b = addTurn(emptyBudget(1), 't1', { input: 100, output: 900, cacheRead: 50000, cacheWrite: 2000 }).budget
  b = addCompaction(b, { at: 1, trigger: 'manual', before: 9, after: 1 }).budget
  const budgetCfg = { contextTokens: 150000, sessionTokens: 2000, compactions: 1 }
  for (const flagsOn of [false, true]) for (const columns of COLS) for (const rows of ROWS) {
    const v = view('real', { columns, rows, budget: b, budgetCfg, budgetAlerts: { context: flagsOn, session: flagsOn, compactions: flagsOn } })
    assert.ok(v.header.text.length > 0); assert.ok(v.actions.flat().some((a) => a.id === 'handoff'), `${columns}x${rows}`)
  }
  const strip = (on) => view('real', { columns: 28, rows: 9, budget: b, budgetCfg, budgetAlerts: { context: on, session: on, compactions: on } })
  assert.equal(strip(true).mode, 'strip'); assert.ok(strip(true).lines.some((l) => l.text === 'alert reached: context tokens, session tokens, compactions'))
  assert.ok(!strip(false).lines.some((l) => /alert reached/.test(l.text)))
  const full = view('real', { budget: b, budgetCfg, budgetAlerts: { context: true, session: false, compactions: true } }).lines.map((l) => l.text).join('\n')
  assert.match(full, /token alert at 150k: reached \(measured context\)/); assert.match(full, /observed: 1 \(1 manual\) · alert at 1: reached/)
  assert.match(full, /observed fresh tokens 3\.0k \(input \+ cache write \+ output\) · alert at 2\.0k: not reached/); assert.match(full, /cache read 50k \(separate, not counted\)/)
  assert.ok(!/bill(?!ing)|cost.*fresh/i.test(full.replace('not billing', '')))
  const none = view('real', { budget: null }).lines.map((l) => l.text).join('\n'); assert.ok(!/observed|token alert|fresh/.test(none))
})

// ---- vNext Phase 2: Full-mode hierarchy (live capture: the docked pane at 120x40 had ~36 rows; the turn table sat below the fold) ----
const COMP = { at: 6, forWindow: M, rows: [{ name: 'System tools', tokens: 12_000, kind: 'used' }, { name: 'System prompt', tokens: 2_200, kind: 'used' }, { name: 'Free space', tokens: 900_000, kind: 'free' }] }
const BUDGET = { ...emptyBudget(1), turns: 4, input: 3_000, output: 160, compactions: { total: 1, manual: 1, auto: 0, other: 0 } }
const isTurnRow = (l) => l.kind === 'row' && /^\s*\d+\s/.test(l.text)
const titles = (v) => v.lines.filter((l) => l.kind === 'title').map((l) => l.text)

test('full mode: a requested section leads, the rest keep the default order; overview and help keep the default', () => {
  assert.deepEqual(titles(view('critical', { section: 'tokens' })), ['Last turn', 'Turns', 'Context', 'Auto-compaction', 'Session', 'Limits', 'Compactions', 'Composition (estimate)'])
  assert.deepEqual(titles(view('critical', { section: 'limits' })), ['Session', 'Limits', 'Context', 'Auto-compaction', 'Last turn', 'Turns', 'Compactions', 'Composition (estimate)'])
  assert.deepEqual(titles(view('critical', { section: 'composition' })).slice(0, 2), ['Composition (estimate)', 'Context'])
  assert.deepEqual(titles(view('critical', { section: 'compaction' }))[0], 'Compactions')
  assert.deepEqual(titles(view('critical', { section: 'overview' })), FULL_ORDER)
  assert.equal(view('critical', { section: 'help' }).header.text, 'Help · terms and estimates')
})

test('full mode: with room for everything, no line is dropped (both notes present)', () => {
  const t = view('critical', { rows: 400, composition: COMP }).lines.map((l) => l.text)
  assert.ok(t.some((x) => x.endsWith('Rows are kept for this session only.')))          // Phase 5: true with history on too (rows are never saved)
  assert.deepEqual(view('critical', { rows: 400, budget: BUDGET }).lines.filter((l) => l.note === true).map((l) => l.text.split(' ')[0]), ['in', 'active:'])   // the Turns legend and (Phase 5) what active means
  assert.ok(view('critical', { rows: 22, columns: 48, budget: BUDGET }).lines.some((l) => /counts only what Context Guardian saw/.test(l.text)), 'the M5 observed-only statement is never dropped')
})

test('full mode: overflow drops only note lines, never data, titles or bars, and keeps every turn row it promised', () => {
  for (const rows of [22, 24, 30, 36, 40]) {
    const big = view('critical', { rows, columns: 48, composition: COMP, budget: BUDGET })
    const roomy = view('critical', { rows: 400, columns: 48, composition: COMP, budget: BUDGET })
    const kept = new Set(big.lines.map((l) => l.text))
    // Every non-note line is kept, Composition category rows included; only turn-table rows are exempt (their count is sized to the pane).
    for (const l of roomy.lines) if (!l.note && !isTurnRow(l)) assert.ok(kept.has(l.text), `rows ${rows}: dropped data line ${l.text}`)
    assert.equal(big.lines.filter((l) => l.kind === 'row' && !isTurnRow(l)).length, 2, 'both Composition category rows stay')
    assert.ok(big.lines.every((l) => roomy.lines.some((r) => r.text === l.text)))
    assert.equal(big.lines.filter(isTurnRow).length, 4, 'all four turns stay (the table gets at least 5 rows)')
  }
})

test('full mode: when the turns fill the pane, the legend is reserved at its wrapped height, so no row is wasted (Codex P2-R1 #1)', () => {
  const many = Array.from({ length: 60 }, (_, k) => USAGE(k + 1))
  for (const [columns, rows] of [[48, 70], [48, 50], [100, 60], [40, 40]]) {
    const v = view('no data', { turns: many, columns, rows })
    assert.equal(v.neededRows, rows, `${columns}x${rows}: the pane is filled exactly`)
    assert.ok(v.lines.some((l) => l.note), `${columns}x${rows}: the legend is kept`)
  }
})

test('full mode: the turn table gets the rows the other cards leave (at least 5), never more turns than exist', () => {
  const many = Array.from({ length: 60 }, (_, k) => USAGE(k + 1))
  const turnRows = (v) => v.lines.filter((l) => l.kind === 'row' && /^\s*\d+\s/.test(l.text)).length
  assert.equal(turnRows(view('real', { turns: many, rows: 30 })), 5)
  assert.ok(turnRows(view('real', { turns: many, rows: 120 })) > 30)
  assert.equal(turnRows(view('real', { turns: [USAGE(1)], rows: 120 })), 1)
})

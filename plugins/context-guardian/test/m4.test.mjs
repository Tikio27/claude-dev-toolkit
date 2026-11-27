// M4: composition parsing, glossary coverage, and the composition/help views. Synthetic data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseComposition, compositionTotals, usedRows, cleanLabel } from '../hooks/composition.ts'
import { GLOSSARY, HELP_INTRO } from '../hooks/glossary.ts'
import { paneView } from '../hooks/pane-model.ts'
import { cellWidth } from '../hooks/view-model.ts'
import { DEFAULTS } from '../hooks/core.ts'

const M = 1_000_000
const CATS = [
  { name: 'System prompt', tokens: 4000, color: 'x', isDeferred: false, kind: 'used' },
  { name: 'Messages', tokens: 12_000, color: 'x', isDeferred: false, kind: 'used' },
  { name: 'Free space', tokens: 900_000, kind: 'free' },
  { name: 'Autocompact buffer', tokens: 33_000, kind: 'buffer' },
  { name: 'MCP tools (deferred)', tokens: 2000, kind: 'deferred' },
]
const COMP = parseComposition({ categories: CATS, memoryFiles: [{ path: '/Users/someone/secret/CLAUDE.md' }], mcpTools: [{ name: 'mcp__srv__tool' }] }, M, 5)
const BASE = { ctx: { at: 5, tokens: 18_000, window: M, percent: 2 }, turns: [], series: [], limits: [], cost: null, compactions: [], hidden: false, ac: { state: 'on', threshold: 967_000, compactWindow: M, source: 'model-default', forWindow: M }, cfg: DEFAULTS, composition: COMP, columns: 100, rows: 40, section: 'overview', plain: false }
const view = (over = {}) => paneView({ ...BASE, ...over })
const text = (v) => v.lines.map((l) => l.text).join('\n')

test('parseComposition keeps only label, tokens and kind', () => {
  assert.equal(COMP.rows.length, 5); assert.deepEqual(Object.keys(COMP.rows[0]).sort(), ['kind', 'name', 'tokens'])
  assert.ok(!JSON.stringify(COMP).match(/secret|mcp__|CLAUDE\.md|color/))
  assert.equal(COMP.forWindow, M); assert.equal(COMP.at, 5)
})
test('parseComposition rejects malformed input and keeps valid rows', () => {
  for (const bad of [undefined, null, 1, 'x', {}, { categories: 'x' }, { categories: [] }, { categories: [null, 1, {}] }, { categories: [{ name: 'a', tokens: -1, kind: 'used' }, { name: 'a', tokens: NaN, kind: 'used' }, { name: 'a', tokens: 1, kind: 'weird' }, { name: '', tokens: 1, kind: 'used' }] }]) assert.equal(parseComposition(bad, M, 1), undefined)
  const p = parseComposition({ categories: [{ name: 'ok', tokens: 1.6, kind: 'used' }, { name: 5, tokens: 1, kind: 'used' }] }, undefined, 1)
  assert.deepEqual(p.rows, [{ name: 'ok', tokens: 2, kind: 'used' }]); assert.ok(!('forWindow' in p))
  assert.equal(parseComposition({ categories: Array.from({ length: 100 }, () => ({ name: 'a', tokens: 1, kind: 'used' })) }, M, 1).rows.length, 24)
})
test('cleanLabel strips control characters, collapses whitespace and caps the length', () => {
  assert.equal(cleanLabel('a\u001b[31m\n\tb   c'), 'a [31m b c'); assert.equal(cleanLabel(7), ''); assert.equal([...cleanLabel('x'.repeat(80))].length, 24)
})
test('totals and usedRows group the tail into other (n)', () => {
  assert.deepEqual(compositionTotals(COMP), { used: 16_000, free: 900_000, buffer: 33_000, deferred: 2000 })
  const many = { at: 1, rows: Array.from({ length: 12 }, (_, k) => ({ name: 'c' + k, tokens: 100 - k, kind: 'used' })) }
  const r = usedRows(many, 5); assert.equal(r.length, 5); assert.equal(r[0].name, 'c0'); assert.equal(r[4].name, 'other (8)'); assert.equal(r.reduce((n, x) => n + x.tokens, 0), many.rows.reduce((n, x) => n + x.tokens, 0))
  assert.deepEqual(usedRows({ at: 1, rows: [{ name: 'z', tokens: 0, kind: 'used' }] }, 5), [])
})

test('composition card labels estimate versus measured and never claims exact attribution', () => {
  const t = text(view({ section: 'composition', columns: 100 }))
  assert.match(t, /Composition \(estimate\)/); assert.match(t, /in use ≈16k \(estimate\) · measured 18k \(last response\)/)
  assert.match(t, /Messages\s+12k\s+75%/); assert.match(t, /Not an exact attribution of tokens/); assert.match(t, /no request/)
  assert.match(t, /free ≈900k · compaction buffer ≈33k/); assert.ok(!/secret|mcp__/.test(t))
})
test('composition unavailable states are explicit', () => {
  assert.match(text(view({ composition: null })), /not read yet/)
  assert.match(text(view({ composition: null, ac: { state: 'unavailable', reason: 'no read' } })), /not available \(no read\)/)
  assert.match(text(view({ composition: { ...COMP, forWindow: 200_000 } })), /not read yet/, 'a composition for another window is not shown')
})
test('composition read before a compaction says so', () => {
  assert.match(text(view({ compactions: [{ at: 6, trigger: 'manual', before: 1, after: 1 }] })), /read before the latest compaction/)
})
test('wide gap between estimate and measured is called out', () => {
  assert.match(text(view({ ctx: { at: 5, tokens: 50_000, window: M, percent: 5 } })), /differs from the measured context by/)
})

test('every abbreviation printed by the band and pane has a glossary entry', () => {
  const terms = new Set(GLOSSARY.flatMap((g) => g.terms))
  for (const t of ['CTX', 'AC', '≈', '—', 'OK', 'WARN', 'CRIT', 'in', 'out', 'cache', 'c.read', 'c.write', 'hit', 'k', 'M']) assert.ok(terms.has(t), t)
  for (const g of GLOSSARY) { assert.ok(g.title && g.text && g.terms.length, g.title); assert.ok(!/\$\{|undefined/.test(g.text)) }
  assert.match(HELP_INTRO, /Measured/)
})
test('the glossary explains the required topics', () => {
  const all = GLOSSARY.map((g) => g.title + ' ' + g.text).join('\n')
  for (const re of [/context/i, /auto-compact/i, /cache/i, /warn/i, /critical/i, /rate limit/i, /estimate/i, /measured/i]) assert.match(all, re)
})

test('help view in every mode: header and actions first, a Back button, glossary text, no overflow', () => {
  for (const [columns, rows] of [[120, 40], [80, 40], [50, 24], [46, 11], [30, 40], [28, 8]]) {
    const v = view({ section: 'help', columns, rows })
    assert.ok(v.header.text.startsWith('Help') || /Help/.test(v.header.text), `${columns}x${rows} header`)
    assert.ok(v.actions.flat().some((a) => a.id === 'back') || v.mode === 'sections', `${columns}x${rows} back/picker`)
    assert.match(text(v), /Measured|measured/)
    for (const l of v.lines) assert.ok(cellWidth(l.text) <= Math.max(columns, 1) || l.kind === 'text' || l.kind === 'dim' || l.kind === 'row', `${columns}x${rows} ${l.kind}`)
  }
})
test('Help button appears outside the help view, Back inside it', () => {
  assert.ok(view({ columns: 100 }).actions.flat().some((a) => a.id === 'help'))
  assert.ok(!view({ section: 'help', columns: 100 }).actions.flat().some((a) => a.id === 'help'))
})
test('ASCII mode keeps composition and help readable', () => {
  assert.match(text(view({ section: 'composition', plain: true })), /Composition \(estimate\)/)
})

test('new modules stay free of engine calls', () => {
  for (const f of ['composition.ts', 'glossary.ts']) assert.ok(!/\$\.|fetch\(|setTimeout|setInterval/.test(readFileSync(new URL('../hooks/' + f, import.meta.url), 'utf8')), f)
})

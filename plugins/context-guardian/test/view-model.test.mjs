// Unit tests for the compact-band view model (Phase 1).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bandView, bandLayoutOf, cellWidth, itemWidth, rowWidth, hotkeyCellsFor, BAND_PRIORITY, BUTTON_CHROME, HOTKEY_PREFIX, TERMINAL_HOTKEY_CELLS,
} from '../hooks/view-model.ts'
import { DEFAULTS } from '../hooks/core.ts'

const cfg = DEFAULTS
const M = 1_000_000
const LAST = { n: 1, at: 0, durationMs: 1, aborted: false, usage: { input: 120, output: 62, cacheRead: 22853, cacheWrite: 19070 } }
const AC = { state: 'on', threshold: 67000, forWindow: M, compactWindow: 100000, source: 'env' }
const STATES = {
  'no data': { ctx: null, last: undefined, ac: null },
  'window only, no tokens': { ctx: { at: 0, window: M }, last: undefined, ac: null },
  ok: { ctx: { at: 0, tokens: 20000, window: M, percent: 2 }, last: LAST, ac: { ...AC, threshold: 967000, compactWindow: M } },
  warn: { ctx: { at: 0, tokens: 41925, window: M, percent: 4 }, last: LAST, ac: AC },
  critical: { ctx: { at: 0, tokens: 56000, window: M, percent: 6 }, last: LAST, ac: AC },
  'threshold unavailable': { ctx: { at: 0, tokens: 130000, window: 200000, percent: 65 }, last: LAST, ac: { state: 'unavailable', reason: 'x', forWindow: 200000 } },
  'auto-compaction off': { ctx: { at: 0, tokens: 30000, window: M, percent: 3 }, last: LAST, ac: { state: 'off', source: 'settings' } },
  'after /compact (stale reading kept)': { ctx: { at: 0, tokens: 21000, window: M, percent: 2 }, last: LAST, ac: { ...AC, stale: true } },
  'threshold for another window': { ctx: { at: 0, tokens: 150000, window: 200000, percent: 75 }, last: LAST, ac: { ...AC, threshold: 967000, forWindow: M } },
}
const WIDTHS = [1, 5, 10, 12, 16, 20, 25, 30, 35, 39, 40, 45, 50, 60, 70, 80, 90, 100, 110, 120, 140, 160, 200]
const LAYOUTS = ['auto', 'compact', 'minimal']

// Classify shown content into the priority ids (info parts are inside one Text).
function shownIds(view) {
  const ids = new Set()
  for (const it of view.items) {
    if (it.kind === 'button') ids.add(it.id)
    else if (it.id === 'status') ids.add(/OK/.test(it.text) ? 'ok' : 'status')
    else if (it.id === 'info') {
      for (const p of it.text.split(/ · | \| /)) {
        if (p.startsWith('cache ')) ids.add('cache')
        else if (/^in \S+ out /.test(p)) ids.add('turn')
        else if (p.includes('/')) ids.add('tokens')
        else if (p.startsWith('waiting')) ids.add('cache') // occupies the first info slot before any data
      }
    } else ids.add(it.id)
  }
  return ids
}

test('cell widths: band glyphs are one cell; wide and zero-width characters are counted', () => {
  assert.equal(cellWidth('CTX 4%'), 6)
  for (const g of ['≈', '▲', '✖', '·', '—', '│']) assert.equal(cellWidth(g), 1, g)
  assert.equal(cellWidth('漢字'), 4)
  assert.equal(cellWidth('🔊'), 2)
  assert.equal(cellWidth('é'), 1)
  assert.equal(itemWidth({ kind: 'button', id: 'details', label: 'Details', hotkey: 'd' }), 7 + BUTTON_CHROME + HOTKEY_PREFIX)
  assert.equal(itemWidth({ kind: 'button', id: 'hide', label: 'Hide' }), 4 + BUTTON_CHROME)
  assert.equal(rowWidth([{ kind: 'text', id: 'ctx', text: 'CTX 4%' }, { kind: 'button', id: 'hide', label: 'Hide' }]), 6 + 1 + 8)
  assert.equal(itemWidth({ kind: 'button', id: 'details', label: 'Details', hotkey: 'd' }, TERMINAL_HOTKEY_CELLS), 7 + BUTTON_CHROME)
  assert.equal(hotkeyCellsFor('terminal'), 0); assert.equal(hotkeyCellsFor('vscode'), HOTKEY_PREFIX); assert.equal(hotkeyCellsFor(undefined), HOTKEY_PREFIX)
})

test('width: every layout, state and width fits on one row (gaps and button chrome included)', () => {
  for (const hotkeyCells of [TERMINAL_HOTKEY_CELLS, HOTKEY_PREFIX]) for (const layout of LAYOUTS) for (const [name, s] of Object.entries(STATES)) for (const w of WIDTHS) {
    const v = bandView({ ...s, cfg, columns: w, layout, hotkeyCells })
    const where = `${layout} / ${name} / ${w} cols / hotkey ${hotkeyCells}`
    assert.equal(v.width, rowWidth(v.items, hotkeyCells), where)
    if (v.items.length > 1 || !v.overflow) assert.ok(v.width <= w, `${where}: width ${v.width}`)
    if (v.overflow) assert.equal(v.items.length, 1, `${where}: overflow keeps CTX only`)
    assert.equal(v.items[0].id, 'ctx', `${where}: CTX first`)
    for (const it of v.items) assert.ok(!/[\n\r]/.test(it.kind === 'text' ? it.text : it.label), where)
  }
})

test('priority: items are dropped strictly in priority order', () => {
  const rank = Object.fromEntries(BAND_PRIORITY.map((id, i) => [id, i]))
  for (const layout of LAYOUTS) for (const [name, s] of Object.entries(STATES)) {
    const full = shownIds(bandView({ ...s, cfg, columns: 10_000, layout }))
    for (const w of WIDTHS) {
      const shown = shownIds(bandView({ ...s, cfg, columns: w, layout }))
      const missing = [...full].filter((id) => !shown.has(id)).map((id) => rank[id])
      if (!missing.length) continue
      const firstMissing = Math.min(...missing)
      for (const id of shown) assert.ok(rank[id] < firstMissing, `${layout} / ${name} / ${w}: ${id} shown after a higher-priority item was dropped`)
    }
  }
})

test('data availability: no invented figures; estimates always marked; nothing called exact', () => {
  const nd = bandView({ ...STATES['no data'], cfg, columns: 120, layout: 'auto' })
  assert.equal(nd.items[0].text, 'CTX —')
  assert.ok(!nd.items.some((i) => i.id === 'ac' || i.id === 'status'))
  assert.match(nd.items.find((i) => i.id === 'info').text, /waiting for the first response/)
  assert.equal(bandView({ ...STATES['window only, no tokens'], cfg, columns: 120, layout: 'auto' }).items[0].text, 'CTX —')
  for (const layout of LAYOUTS) for (const s of Object.values(STATES)) {
    const v = bandView({ ...s, cfg, columns: 200, layout })
    const ac = v.items.find((i) => i.id === 'ac')
    if (ac && ac.text !== 'AC off') assert.match(ac.text, layout === 'minimal' ? /^AC ~\d+%$/ : /^AC ≈\d+%$/)
    for (const it of v.items) assert.ok(!/exact/i.test(it.kind === 'text' ? it.text : it.label))
  }
  // Missing threshold or a reading for another window: no AC figure; window basis decides status.
  assert.ok(!bandView({ ...STATES['threshold unavailable'], cfg, columns: 200, layout: 'auto' }).items.some((i) => i.id === 'ac'))
  const other = bandView({ ...STATES['threshold for another window'], cfg, columns: 200, layout: 'auto' })
  assert.ok(!other.items.some((i) => i.id === 'ac'))
  assert.equal(other.items.find((i) => i.id === 'status').text, '▲WARN')               // 75% of the window
  assert.equal(bandView({ ...STATES['auto-compaction off'], cfg, columns: 200, layout: 'auto' }).items.find((i) => i.id === 'ac').text, 'AC off')
  // After /compact the last valid reading stays in use until re-read.
  assert.equal(bandView({ ...STATES['after /compact (stale reading kept)'], cfg, columns: 200, layout: 'auto' }).items.find((i) => i.id === 'ac').text, 'AC ≈31%')
})

test('status and Handoff: words, not colour; Handoff only at warning or critical and when configured', () => {
  const at = (s, extra = {}) => bandView({ ...STATES[s], cfg: { ...cfg, ...extra }, columns: 200, layout: 'auto' })
  assert.equal(at('warn').items.find((i) => i.id === 'status').text, '▲WARN')
  assert.equal(at('critical').items.find((i) => i.id === 'status').text, '✖CRIT')
  assert.equal(at('ok').items.find((i) => i.id === 'status').text, 'OK')
  assert.ok(at('warn').items.some((i) => i.id === 'handoff'))
  assert.ok(!at('ok').items.some((i) => i.id === 'handoff'))
  assert.ok(!at('critical', { handoffCommand: '' }).items.some((i) => i.id === 'handoff'))
  // window basis: AC still shown but not coloured as an alert source
  assert.equal(at('critical', { alertBasis: 'window' }).items.find((i) => i.id === 'ac').level, 'unknown')
})

test('hotkeys: letters only (a bare digit in an empty prompt could reach band buttons)', () => {
  for (const layout of LAYOUTS) for (const s of Object.values(STATES)) {
    for (const it of bandView({ ...s, cfg, columns: 200, layout }).items) {
      if (it.kind === 'button' && it.hotkey) assert.match(it.hotkey, /^[a-z]$/)
    }
  }
  const hk = Object.fromEntries(bandView({ ...STATES.warn, cfg, columns: 200, layout: 'auto' }).items.filter((i) => i.kind === 'button').map((b) => [b.id, b.hotkey ?? null]))
  assert.deepEqual(hk, { handoff: 'h', details: 'd', hide: null })
})

test('layouts: compact shows essentials only; minimal is stable plain ASCII without colour or bold', () => {
  for (const s of Object.values(STATES)) for (const w of WIDTHS) {
    const c = bandView({ ...s, cfg, columns: w, layout: 'compact' })
    assert.ok(!c.items.some((i) => i.id === 'info' || i.id === 'hide' || (i.id === 'status' && i.text === 'OK')))
    const m = bandView({ ...s, cfg, columns: w, layout: 'minimal' })
    assert.equal(m.plain, true)
    for (const it of m.items) {
      assert.match(it.kind === 'text' ? it.text : it.label, /^[\x20-\x7e]*$/, 'ASCII only')
      if (it.kind === 'text') { assert.equal(it.bold, false); assert.equal(it.dim, false) }
    }
    // deterministic: same input, same output
    assert.deepEqual(bandView({ ...s, cfg, columns: w, layout: 'minimal' }), m)
  }
  assert.equal(bandLayoutOf({ band_layout: 'minimal' }), 'minimal')
  assert.equal(bandLayoutOf({ band_layout: 'compact' }), 'compact')
  assert.equal(bandLayoutOf({ band_layout: 'nope' }), 'auto')
  assert.equal(bandLayoutOf(undefined), 'auto')
})

test('static: the view model and renderer make no engine calls and use no timers or network', async () => {
  const { readFileSync } = await import('node:fs')
  const { join, dirname } = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks')
  for (const f of ['view-model.ts', 'ui.tsx', 'pane-model.ts', 'composition.ts', 'glossary.ts', 'budget.ts', 'limits.ts']) {
    const src = readFileSync(join(dir, f), 'utf8').replace(/\/\/.*$/gm, '')
    assert.ok(!/\$\./.test(src), `${f} must not reach the engine`)
    assert.ok(!/\b(fetch|setTimeout|setInterval|WebSocket|XMLHttpRequest)\b/.test(src), `${f}: no timers or network`)
  }
})

// vNext Phase 4: EN/ES localization and the read-only configuration guide. Synthetic data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EN, LANGS, langOf, messagesFor, missingKeys, localizeWarning, reasonText } from '../hooks/i18n.ts'
import { ES } from '../hooks/messages-es.ts'
import { GLOSSARY, glossaryFor } from '../hooks/glossary.ts'
import { GLOSSARY_ES } from '../hooks/glossary-es.ts'
import { paneView, PANE_SECTIONS, lineRows } from '../hooks/pane-model.ts'
import { bandView } from '../hooks/view-model.ts'
import { cellWidth } from '../hooks/view-model.ts'
import { DEFAULTS, HYSTERESIS, normalizeConfig, alertText, autoCompactLine, compactionLine, turnRow, tableHeader, TABLE_HEADER, bandModel } from '../hooks/core.ts'
import { BUDGET_DEFAULTS, RE_ARM, ID_WINDOW, normalizeBudget, budgetToastText, emptyBudget } from '../hooks/budget.ts'
import { diagnose } from '../hooks/diagnostics.ts'
import { metricStatuses, statusLine, METRICS } from '../hooks/provenance.ts'
import { setupPlan, optionRows, configCommands, OPTION_DEFAULTS } from '../hooks/onboarding.ts'

const M = 1_000_000
const AC = { state: 'on', threshold: 967_000, compactWindow: M, source: 'model-default', forWindow: M }
const T = (n, at, over = {}) => ({ n, at, durationMs: 5, aborted: false, usage: { input: 2, output: 4, cacheRead: 10_000, cacheWrite: 7_500 }, ...over })
const BASE = { ctx: null, turns: [], series: [], limits: [], cost: null, compactions: [], hidden: false, ac: null, cfg: DEFAULTS, composition: null, columns: 100, rows: 40, section: 'overview', plain: false }
const STATES = {
  empty: {},
  live: { ctx: { at: 15, tokens: 18_000, window: M, percent: 2 }, turns: [T(1, 10), T(2, 20)], series: [1, 2], ac: AC, cost: 0.01, limits: [{ kind: 'five_hour', percentUsed: 48, resetsAt: '2026-10-23T22:40:00.000Z' }, { kind: 'seven_day', percentUsed: 38 }],
    composition: { at: 15, forWindow: M, rows: [{ name: 'Messages', tokens: 15_000, kind: 'used' }, { name: 'System tools', tokens: 3_000, kind: 'used' }, { name: 'Free space', tokens: 900_000, kind: 'free' }] },
    budget: { ...emptyBudget(1), turns: 2, input: 4, cacheWrite: 15_000, output: 8, compactions: { total: 1, manual: 1, auto: 0, other: 0 } } },
  critical: { ctx: { at: 30, tokens: 850_000, window: M, percent: 85 }, turns: [T(1, 10), T(2, 20, { aborted: true }), T(3, 31)], series: [10, 85], ac: { ...AC, threshold: 900_000, stale: true }, cost: 3.5, hidden: true,
    compactions: [{ at: 25, trigger: 'manual', before: 170_000, after: 30_000 }], budget: { ...emptyBudget(1), turns: 3, missing: 1, noId: 1 }, budgetAlerts: { context: true, session: false, compactions: false },
    budgetCfg: { contextTokens: 800_000, sessionTokens: 2_000_000, compactions: 3 } },
}
const view = (state, over = {}) => paneView({ ...BASE, ...STATES[state], ...over })
const text = (v) => [v.header.text, ...v.actions.flat().map((a) => a.label), ...(v.picker ?? []).flat().map((c) => c.label), ...v.lines.map((l) => l.text)].join('\n')
const SIZES = [[120, 40], [80, 40], [30, 40]]

// ---- dictionaries -----------------------------------------------------------------------------------------------------
test('English is the default; only en and es are accepted', () => {
  assert.deepEqual(LANGS, ['en', 'es'])
  for (const v of [undefined, null, '', 'fr', 'EN', 42, true]) assert.equal(langOf({ language: v }), 'en', String(v))
  assert.equal(langOf(null), 'en'); assert.equal(langOf({ language: 'es' }), 'es')
  assert.equal(messagesFor('en'), EN, 'English is the dictionary itself')
})
test('coverage: Spanish translates every key except a fixed list of language-neutral symbols and names', () => {
  assert.deepEqual(missingKeys('es').sort(), ['band.ac', 'band.acOff', 'band.ctx', 'band.ctxNone', 'hist.offLine', 'metric.compactions.source', 'note.sep', 'pane.ac', 'pane.acOff', 'pane.ctx', 'pane.ctxNone', 'reg.title', 'source.env', 'status.crit', 'status.critPlain', 'status.ok', 'status.warn', 'status.warnPlain', 'table.n'])
  for (const k of Object.keys(ES)) { assert.ok(k in EN, `unknown key ${k}`); assert.equal(typeof ES[k], typeof EN[k], `${k} type`) }
})
test('fallback: a key Spanish leaves out is the English entry; every message renders without placeholders in both languages', () => {
  const es = messagesFor('es')
  for (const k of missingKeys('es')) assert.equal(es[k], EN[k], k)
  for (const lang of LANGS) {
    const m = messagesFor(lang)
    for (const [k, v] of Object.entries(m)) {
      const out = typeof v === 'function' ? [v(1, 1, 1, 1), v(2, 'x', '', 0), v(true, 'y', false, '')] : [v]
      for (const s of out) { assert.equal(typeof s, 'string', `${lang} ${k}`); assert.ok(!/undefined|NaN|\$\{|\[object/.test(s), `${lang} ${k}: ${s}`) }
    }
  }
})
test('stored English reasons and option warnings are shown in Spanish; anything unknown is shown as it is', () => {
  const es = messagesFor('es')
  for (const r of ['no breakdown reported', 'auto-compaction status not reported', 'no threshold reported', 'threshold above its compaction window', 'threshold above the model window', 'breakdown could not be read']) {
    assert.equal(reasonText(r, EN), r); assert.notEqual(reasonText(r, es), r, r)
  }
  assert.equal(reasonText('something new', es), 'something new')
  const warnings = [
    ...normalizeConfig({ warn_percent: 150 }).warnings, ...normalizeConfig({ warn_percent: 90, critical_percent: 80 }).warnings, ...normalizeConfig({ history_turns: 0 }).warnings,
    ...normalizeConfig({ handoff_command: 'rm' }).warnings, ...normalizeConfig({ alert_basis: 'x' }).warnings, ...normalizeBudget({ alert_compactions: 500 }).warnings,
  ]
  assert.equal(warnings.length, 6)
  for (const w of warnings) { assert.equal(localizeWarning(w, EN), w); const s = localizeWarning(w, es); assert.notEqual(s, w, w); assert.match(s, /debe|se usa|desactivado/, s) }
  assert.equal(localizeWarning('a brand-new warning', es), 'a brand-new warning')
})

// ---- English unchanged ---------------------------------------------------------------------------------------------------
test('English text functions are unchanged when called with or without the English messages', () => {
  const ctx = { at: 0, tokens: 850_000, window: M, percent: 85 }
  for (const kind of ['warn', 'critical']) assert.equal(alertText(kind, ctx, DEFAULTS, AC, EN), alertText(kind, ctx, DEFAULTS, AC))
  assert.equal(autoCompactLine(ctx, AC, EN), autoCompactLine(ctx, AC)); assert.equal(tableHeader(EN), TABLE_HEADER)
  assert.equal(turnRow(T(1, 1, { aborted: true }), EN), turnRow(T(1, 1, { aborted: true })))
  assert.equal(compactionLine([{ trigger: 'manual', before: 1, after: 1 }], EN), compactionLine([{ trigger: 'manual', before: 1, after: 1 }]))
  assert.deepEqual(bandModel(ctx, undefined, DEFAULTS, AC, EN), bandModel(ctx, undefined, DEFAULTS, AC))
  assert.equal(budgetToastText(['context'], { contextTokens: 1, sessionTokens: 0, compactions: 0 }, null, 5, '/h', EN), budgetToastText(['context'], { contextTokens: 1, sessionTokens: 0, compactions: 0 }, null, 5, '/h'))
  for (const s of Object.keys(STATES)) assert.deepEqual(view(s, { lang: 'en' }), view(s), `${s}: lang en equals no lang`)
  for (const s of metricStatuses({ ...BASE, ...STATES.live })) assert.equal(s.label, METRICS.find((x) => x.id === s.id).label, 'registry labels are the English messages')
})
test('Spanish replaces the visible words of every card, the band, alerts, notices, provenance and diagnostics', () => {
  const es = messagesFor('es')
  const v = view('live', { lang: 'es', columns: 120 }), t = text(v)
  for (const w of ['Contexto', 'Autocompactación', 'Último turno', 'Turnos', 'Sesión', 'Límites', 'Compactaciones', 'Composición (estimación)', 'Preparar relevo', 'Ayuda']) assert.ok(t.includes(w), w)
  for (const w of ['Last turn', 'Prepare handoff', 'rate limit', 'session cost', 'waiting for']) assert.ok(!t.includes(w), `English left: ${w}`)
  assert.match(t, /límite de uso de 5 horas: 48% usado, se reinicia 2026-10-23 22:40 UTC/)
  const b = bandView({ ctx: STATES.critical.ctx, last: undefined, ac: AC, cfg: DEFAULTS, columns: 160, layout: 'auto', m: es })
  assert.deepEqual(b.items.filter((i) => i.kind === 'button').map((i) => [i.label, i.hotkey ?? null]), [['Relevo', 'h'], ['Detalle', 'd'], ['Ocultar', null]], 'labels translated, hotkeys unchanged')
  assert.ok(b.items.some((i) => i.kind === 'text' && i.text === '✖CRIT'), 'status codes are language-neutral')
  assert.match(alertText('critical', STATES.critical.ctx, DEFAULTS, { ...AC, threshold: 900_000 }, es), /^Autocompactación al ≈94% .*Considera un relevo ahora: \/session-handoff:handoff o \/compact\. Nada se ejecuta automáticamente\.$/)
  assert.match(alertText('warn', { at: 0, tokens: 120_000, window: 200_000, percent: 60 }, { ...DEFAULTS, alertBasis: 'window' }, null, es), /^Contexto al 60% \(120k de 200k\)\. Planea un relevo pronto/)
  assert.match(budgetToastText(['compactions'], { contextTokens: 0, sessionTokens: 0, compactions: 3 }, { ...emptyBudget(0), compactions: { total: 3, manual: 3, auto: 0, other: 0 } }, undefined, '/h', es), /^Context Guardian: 3 compactaciones observadas en esta sesión \(alerta en 3\)\. Considera un relevo \(\/h\)/)
  assert.equal(statusLine(metricStatuses({ ...BASE, ...STATES.live }, es).find((s) => s.id === 'context'), false, es), 'Contexto % · OBSERVADO · session.measure o la lectura de uso al inicio (última respuesta de la API) · actual')
  const d = diagnose({ ...BASE, ...STATES.critical, cfg: DEFAULTS, configWarnings: normalizeConfig({ warn_percent: 150 }).warnings }, es)
  assert.match(d[0].text, /^opción ignorada: warn_percent debe estar entre 1 y 99; se usa 60$/); assert.match(d[0].fix, /^Corrige la opción en \/config/)
  for (const x of d) assert.ok(!/\b(the|is|are|was)\b/.test(x.text + ' ' + x.fix), `English left in diagnostic ${x.id}: ${x.text}`)
})

// ---- glossary -------------------------------------------------------------------------------------------------------------
test('Spanish glossary: same entries and classes, six parts each, and it explains every abbreviation the Spanish screens print', () => {
  assert.equal(glossaryFor('es'), GLOSSARY_ES); assert.equal(glossaryFor('en'), GLOSSARY)
  assert.equal(GLOSSARY_ES.length, GLOSSARY.length)
  GLOSSARY_ES.forEach((g, k) => {
    assert.deepEqual(g.classes, GLOSSARY[k].classes, g.title)
    for (const f of ['title', 'text', 'source', 'calculation', 'reading', 'limits', 'example']) assert.ok(typeof g[f] === 'string' && g[f].length > 3 && !/undefined|\$\{/.test(g[f]), `${g.title}.${f}`)
  })
  const terms = new Set(GLOSSARY_ES.flatMap((g) => g.terms))
  for (const t of ['CTX', 'AC', 'AC off', '≈', '—', 'OK', 'WARN', 'CRIT', 'ent', 'sal', 'e/s', 'caché', 'c.lect', 'c.escr', 'tasa', 'k', 'M', 'tiempo', 'int.', 'tendencia', 'OBSERVADO', 'DERIVADO', 'ESTIMADO', 'NO DISPONIBLE', '!']) assert.ok(terms.has(t), t)
  for (const h of ['in', 'out', 'read', 'write', 'hit', 'time']) assert.ok(GLOSSARY_ES.some((g) => g.terms.includes(messagesFor('es')[`table.${h}`])), `table heading ${h}`)
})
test('figures quoted in the Spanish glossary match the code', () => {
  const g = Object.fromEntries(GLOSSARY_ES.map((x) => [x.title, x]))
  assert.match(g['Umbrales y estado'].source, new RegExp(`predeterminados ${DEFAULTS.warnPercent}% y ${DEFAULTS.criticalPercent}%`))
  assert.match(g['Umbrales y estado'].calculation, new RegExp(`baja de su umbral menos ${HYSTERESIS} puntos`))
  assert.match(g['Alertas de tokens'].calculation, new RegExp(`cerca de un ${Math.round((1 - RE_ARM) * 100)}%`)); assert.match(g['Alertas de tokens'].limits, new RegExp(`últimos ${ID_WINDOW} turnos`))
  assert.match(g['Conteo de compactaciones'].limits, new RegExp(`predeterminada en ${BUDGET_DEFAULTS.compactions}\\)`)); assert.match(g['Conteo de compactaciones'].calculation, /menos de 2 s después/)
  assert.match(g['Tendencia'].limits, /hasta 200 mediciones/); assert.match(g['Preparar relevo'].source, new RegExp(DEFAULTS.handoffCommand))
})

// ---- layouts --------------------------------------------------------------------------------------------------------------
test('layouts in both languages at 120x40, 80x40 and 30x40: header and actions first and within width, fixed-width lines fit, the turn table aligns', () => {
  for (const lang of LANGS) for (const [columns, rows] of SIZES) for (const state of Object.keys(STATES)) for (const section of [...PANE_SECTIONS, 'setup']) {
    const v = view(state, { lang, columns, rows, section, setup: section === 'setup' ? { rows: optionRows(ROWS), commands: ['session-handoff:handoff'] } : undefined })
    const id = `${lang} ${columns}x${rows} ${state} ${section}`
    assert.ok(cellWidth(v.header.text) <= columns, `${id} header ${v.header.text}`)
    for (const row of v.actions) assert.ok(row.reduce((n, a) => n + cellWidth(a.label) + 4, 0) + row.length - 1 <= columns, `${id} actions`)
    for (const row of v.picker ?? []) assert.ok(row.reduce((n, c) => n + cellWidth(c.label) + 4, 0) + row.length - 1 <= columns, `${id} picker`)
    for (const l of v.lines) if (l.kind === 'title' || l.kind === 'bar' || l.kind === 'head') assert.ok(cellWidth(l.text) <= columns, `${id} ${l.kind}: ${l.text}`)
    const head = v.lines.find((l) => l.kind === 'head'); const firstRow = v.lines.find((l) => l.kind === 'row' && /^\s*\d+\s/.test(l.text))
    if (head && firstRow) assert.equal(cellWidth(firstRow.text.replace(/ (interrupted|interrumpido|int\.)$/, '')), cellWidth(head.text), `${id} table columns align`)
    if (v.mode === 'sections' && section !== 'help' && section !== 'setup') assert.ok(v.neededRows <= rows, `${id} fits (${v.neededRows})`)
    assert.ok(!/undefined|\$\{|\b(card|pane|setup|diag|note|metric)\.[a-zA-Z]/.test(text(v)), `${id}: a key leaked`)
  }
})
test('band parity: at every width, layout, state and surface, the Spanish band keeps every item the English band shows (no control or figure is lost)', () => {
  const es = messagesFor('es')
  const last = { n: 2, at: 2, durationMs: 1, aborted: false, usage: { input: 5000, output: 40, cacheRead: 9000, cacheWrite: 10 } }
  const ctxs = { ok: { at: 1, tokens: 5000, window: M, percent: 1 }, warn: { at: 1, tokens: 640_000, window: M, percent: 64 }, crit: { at: 1, tokens: 900_000, window: M, percent: 90 }, none: null }
  const acs = [AC, { state: 'off' }, null]
  let checked = 0
  for (const hotkeyCells of [3, 0]) for (const layout of ['auto', 'compact', 'minimal']) for (const ctx of Object.values(ctxs)) for (const ac of acs) for (const lt of [last, undefined]) for (let columns = 16; columns <= 100; columns++) {   // above ~90 columns both bands show everything
    const vEn = bandView({ ctx, last: lt, ac, cfg: DEFAULTS, columns, layout, hotkeyCells, m: EN }), vEs = bandView({ ctx, last: lt, ac, cfg: DEFAULTS, columns, layout, hotkeyCells, m: es })
    const en = vEn.items, sp = vEs.items
    assert.ok(vEs.width <= columns || sp.length === 1, `${layout} ${columns}: width ${vEs.width}`)
    const parts = (l) => { const i = l.find((x) => x.id === 'info'); return i ? i.text.split(/ · | \| /).length : 0 }
    for (const it of en) if (it.id !== 'info') assert.ok(sp.some((x) => x.id === it.id), `${layout} ${columns} ${ctx?.percent} ${ac?.state}: Spanish lacks ${it.id}`)
    assert.ok(parts(sp) >= parts(en), `${layout} ${columns}: fewer figures in Spanish`)

    checked++
  }
  assert.ok(checked > 6_000)
  // the short Hide form is used only when the full word does not fit; English never changes (its short form is the same word)
  assert.equal(EN['band.hideShort'], EN['band.hide'])
  const tight = bandView({ ctx: ctxs.ok, last: undefined, ac: AC, cfg: DEFAULTS, columns: 48, layout: 'auto', hotkeyCells: 3, m: es }).items.find((x) => x.id === 'hide')
  const roomy = bandView({ ctx: ctxs.ok, last: undefined, ac: AC, cfg: DEFAULTS, columns: 120, layout: 'auto', hotkeyCells: 3, m: es }).items.find((x) => x.id === 'hide')
  assert.equal(roomy.label, 'Ocultar'); assert.ok(tight === undefined || tight.label === '×')
})
test('Spanish band stays within its width from 30 to 160 columns, CTX always first', () => {
  const es = messagesFor('es')
  for (const columns of [30, 40, 60, 80, 120, 160]) for (const s of ['empty', 'live', 'critical']) {
    const st = STATES[s]
    const b = bandView({ ctx: st.ctx ?? null, last: st.turns?.[st.turns.length - 1], ac: st.ac ?? null, cfg: DEFAULTS, columns, layout: 'auto', m: es })
    assert.ok(b.width <= columns || b.items.length === 1, `${s} ${columns}: ${b.width}`); assert.match(b.items[0].text, /^CTX/)
  }
})

// ---- configuration guide -----------------------------------------------------------------------------------------------------
const ROWS = Object.entries(OPTION_DEFAULTS).map(([f, v]) => ({ key: `context-guardian.${f}`, label: f, kind: 'text', value: v, provider: { plugin: 'context-guardian@inline', tier: 'user' }, isLocked: false }))
const rows = (over = {}, locked = []) => optionRows([...ROWS.map((r) => { const f = r.key.split('.')[1]; return { ...r, ...(f in over ? { value: over[f] } : {}), isLocked: locked.includes(f) } }), { key: 'theme', value: 'dark', isLocked: false }])
const plan = (over, opt = {}) => setupPlan({ rows: rows(over, opt.locked), commands: opt.commands === undefined ? ['session-handoff:handoff', 'guardian'] : opt.commands, ac: opt.ac ?? AC })
test('the option defaults the guide uses are the manifest defaults (language included)', () => {
  const manifest = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).userConfig
  assert.deepEqual(Object.fromEntries(Object.entries(manifest).map(([k, v]) => [k, v.default])), { ...OPTION_DEFAULTS })
  assert.deepEqual(manifest.language.options, ['en', 'es'])
})
test('guide: defaults and valid custom values need nothing; only invalid or non-working values get a recommendation', () => {
  assert.equal(plan({}).changes.length, 0)
  const custom = plan({ warn_percent: 70, critical_percent: 85, band_layout: 'minimal', history_turns: 1, language: 'es' })
  assert.equal(custom.changes.length, 0, 'valid choices are kept even when they differ from the defaults')
  assert.deepEqual(custom.reviews.filter((r) => r.status === 'custom').map((r) => r.field).sort(), ['band_layout', 'critical_percent', 'history_turns', 'language', 'warn_percent'])
  assert.ok(!custom.reviews.some((r) => r.field === 'theme'), 'other rows are ignored')
  const pair = plan({ warn_percent: 90, critical_percent: 80 })
  assert.deepEqual(pair.changes.map((c) => [c.field, c.current, c.recommended, c.reason]), [['warn_percent', 90, 60, 'threshold-pair']], 'critical is already the default')
  assert.deepEqual(plan({ handoff_command: 'rm -rf /' }).changes.map((c) => [c.recommended, c.reason]), [['/session-handoff:handoff', 'handoff-invalid']])
  assert.deepEqual(plan({ handoff_command: 'rm -rf /' }, { commands: ['guardian'] }).changes.map((c) => [c.recommended, c.reason]), [['', 'handoff-invalid']], 'no handoff command in this session: turn the button off')
  assert.deepEqual(plan({ handoff_command: '/nope' }).changes.map((c) => [c.recommended, c.reason]), [['/session-handoff:handoff', 'handoff-missing']])
  assert.equal(plan({ handoff_command: '/nope' }, { commands: null }).changes.length, 0, 'commands unknown: a valid command is kept')
  assert.deepEqual(plan({}, { ac: { state: 'off', source: 'settings' } }).changes.map((c) => [c.field, c.recommended, c.reason]), [['alert_basis', 'window', 'basis-ac-off']])
  assert.equal(plan({ alert_basis: 'window' }, { ac: { state: 'off' } }).changes.length, 0)
})
test('guide: locked rows are reported, never recommended for change; an unreadable read makes no recommendation; repeating it is idempotent', () => {
  const p = plan({ warn_percent: 90, critical_percent: 80 }, { locked: ['warn_percent'] })
  assert.deepEqual(p.changes.map((c) => [c.field, c.recommended]), [['critical_percent', 91]], 'the editable counterpart is fixed around the locked value (Codex P4-R1 #2)')
  assert.deepEqual(p.locked.map((r) => [r.field, r.scope]), [['warn_percent', 'locked']])
  assert.deepEqual(setupPlan({ rows: null, commands: null, ac: null }), { reviews: [], changes: [], locked: [], lockedProblems: [], conflicts: [], readable: false })
  const a = plan({ warn_percent: 90, critical_percent: 80, handoff_command: 'x y' }), b = plan({ warn_percent: 90, critical_percent: 80, handoff_command: 'x y' })
  assert.deepEqual(a, b, 'same input, same plan')
  const applied = Object.fromEntries(a.changes.map((c) => [c.field, c.recommended]))
  assert.equal(plan({ warn_percent: 90, critical_percent: 80, handoff_command: 'x y', ...applied }).changes.length, 0, 'after the recommended values, nothing more is recommended')
})
test('guide: /config lines use the row key Claude Code reports and the verified syntax (empty text is key=, never quotes)', () => {
  const p = setupPlan({ rows: optionRows([{ key: 'context-guardian.handoff_command', value: 'rm', isLocked: false }, { key: 'context-guardian.warn_percent', value: 90, isLocked: false }, { key: 'context-guardian.critical_percent', value: 80, isLocked: false }]), commands: ['guardian'], ac: null })
  assert.deepEqual(configCommands(p), ['/config context-guardian.warn_percent=60', '/config context-guardian.handoff_command='])
  for (const c of configCommands(p)) assert.ok(!c.includes('"'), c)
})
test('guide view, both languages: read-only wording, scope for every project, default and lock notes, Close only, no Apply anywhere', () => {
  for (const lang of LANGS) {
    const m = messagesFor(lang)
    const v = view('live', { lang, section: 'setup', setup: { rows: rows({ warn_percent: 90, critical_percent: 80 }, ['history_turns']), commands: ['session-handoff:handoff'] } })
    const t = text(v)
    assert.equal(v.header.text, m['pane.setupHeader'])
    assert.deepEqual(v.actions.flat().map((a) => a.id), ['handoff', 'cancel']); assert.equal(v.actions.flat()[1].label, lang === 'en' ? 'Close' : 'Cerrar')
    assert.ok(t.includes(m['setup.scope']) && t.includes(m['setup.defaultNote']) && t.includes(m['setup.lockedNote']) && t.includes(m['setup.intro']))
    assert.match(m['setup.scope'], lang === 'en' ? /every project/ : /todos los proyectos/)
    assert.ok(t.includes('/config context-guardian.warn_percent=60'))
    assert.match(t, lang === 'en' ? /history_turns = 50 · managed \(locked\)/ : /history_turns = 50 · administrado \(bloqueado\)/)
    assert.equal(text(view('live', { lang, section: 'setup' })).includes(m['setup.notRead']), true)
    assert.equal(text(view('live', { lang, section: 'setup', setup: { rows: null, commands: null } })).includes(m['setup.unreadable']), true)
  }
  for (const [k, v] of [...Object.entries(EN), ...Object.entries(ES)]) if (typeof v === 'string' && /^(pane|band|picker)\./.test(k)) assert.ok(!/apply|aplicar/i.test(v), `${k}: ${v}`)
})
test('new Phase 4 modules make no engine calls and never write configuration', () => {
  for (const f of ['i18n.ts', 'messages-en.ts', 'messages-es.ts', 'glossary-es.ts', 'onboarding.ts']) {
    const src = readFileSync(new URL('../hooks/' + f, import.meta.url), 'utf8').replace(/(^|\s)\/\/[^\n]*/g, '$1').replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(!/\$\.|fetch\(|setTimeout|setInterval|Date\.now|from 'node:|\.store\b/.test(src), f)
  }
  const reg = readFileSync(new URL('../hooks/register.tsx', import.meta.url), 'utf8').replace(/\/\/[^\n]*/g, '')
  assert.ok(!/config\.set|command\.run\(/.test(reg), 'the hooks module never calls $.config.set or runs a command')
})

// ---- Codex P4-R1 corrections -------------------------------------------------------------------------------------------------
test('guide: values Context Guardian rejects at load get the default recommended; valid custom values are kept', () => {
  const p = plan({ history_turns: 1.5, alert_context_tokens: 500, alert_compactions: 2.5, alert_session_tokens: 1000 })
  assert.deepEqual(p.changes.map((c) => [c.field, c.current, c.recommended, c.reason]), [['history_turns', 1.5, 50, 'rejected'], ['alert_context_tokens', 500, 0, 'rejected'], ['alert_compactions', 2.5, 3, 'rejected']])
  assert.equal(p.reviews.find((r) => r.field === 'alert_session_tokens').status, 'custom', '1,000 is accepted')
  assert.equal(plan({ history_turns: 1.5, alert_context_tokens: 500, alert_compactions: 2.5, history: 1, ...Object.fromEntries(p.changes.map((c) => [c.field, c.recommended])) }).changes.length, 0, 'idempotent')
})
test('guide: the warn/critical pair is solved with managed values held fixed and with the smallest change; an unfixable managed pair is a conflict, never "valid"', () => {
  const after = (over, locked) => { const p = plan(over, { locked }); return plan({ ...over, ...Object.fromEntries(p.changes.map((c) => [c.field, c.recommended])) }, { locked }) }
  for (const [over, locked, want] of [
    [{ warn_percent: 90, critical_percent: 70 }, ['warn_percent'], [['critical_percent', 91]]],
    [{ warn_percent: 70, critical_percent: 50 }, ['critical_percent'], [['warn_percent', 49]]],
    [{ warn_percent: 85, critical_percent: 85 }, [], [['warn_percent', 60]]],                       // the custom critical is kept
    [{ warn_percent: 70, critical_percent: 50 }, [], [['warn_percent', 49]]],                        // Codex P4-R2 #2: one field, the critical kept
    [{ warn_percent: 70, critical_percent: 1 }, [], [['critical_percent', 80]]],                     // warn cannot go below 1: raise the critical
    [{ warn_percent: 99, critical_percent: 1 }, [], [['warn_percent', 60], ['critical_percent', 80]]], // neither alone works
  ]) {
    const p = plan(over, { locked })
    assert.deepEqual(p.changes.map((c) => [c.field, c.recommended]), want, JSON.stringify(over)); assert.equal(p.conflicts.length, 0)
    const again = after(over, locked); assert.equal(again.changes.length + again.conflicts.length, 0, `${JSON.stringify(over)}: valid after applying`)
  }
  for (const [over, locked] of [[{ warn_percent: 90, critical_percent: 80 }, ['warn_percent', 'critical_percent']], [{ warn_percent: 99, critical_percent: 50 }, ['warn_percent']], [{ warn_percent: 70, critical_percent: 1 }, ['critical_percent']]]) {
    const p = plan(over, { locked })
    assert.equal(p.changes.filter((c) => /percent/.test(c.field)).length, 0); assert.deepEqual(p.conflicts.map((k) => k.code), ['locked-pair'], JSON.stringify(over))
  }
  for (const lang of LANGS) {
    const t = text(view('live', { lang, section: 'setup', setup: { rows: rows({ warn_percent: 90, critical_percent: 80 }, ['warn_percent', 'critical_percent']), commands: ['session-handoff:handoff'] } }))
    assert.ok(t.includes(messagesFor(lang)['setup.noActionable']) && !t.includes(messagesFor(lang)['setup.changes'](0)), `${lang}: a conflict is not "nothing to change"`)
    assert.match(t, /warn_percent 90 .*critical_percent 80/)
  }
})
test('guide: every /config line stays complete (wrapping, never truncated) at 30 and 48 columns in both languages', () => {
  for (const lang of LANGS) for (const columns of [30, 48, 100]) {
    const st = { rows: rows({ warn_percent: 90, critical_percent: 80, handoff_command: 'rm -rf' }), commands: ['session-handoff:handoff'] }
    const v = view('live', { lang, section: 'setup', columns, rows: 40, setup: st })
    const cmds = configCommands(setupPlan({ ...st, ac: AC }))
    assert.deepEqual(cmds, ['/config context-guardian.warn_percent=60', '/config context-guardian.handoff_command=/session-handoff:handoff'])
    for (const c of cmds) { const l = v.lines.find((x) => x.text === `  ${c}`); assert.ok(l && l.kind === 'text', `${lang} ${columns}: ${c}`); assert.ok(lineRows(l, columns) >= Math.ceil(cellWidth(l.text) / columns)) }
  }
})
test('interrupted turn rows choose the full word, the short form or the compact row by the localized width (English unchanged)', () => {
  const st = { ...STATES.live, turns: [T(1, 10, { aborted: true })] }
  const row = (lang, columns) => paneView({ ...BASE, ...st, lang, columns, rows: 60 }).lines.find((l) => l.kind === 'row' && /^\s*1\s/.test(l.text)).text
  assert.match(row('en', 57), / interrupted$/); assert.match(row('en', 56), / int\.$/); assert.match(row('en', 50), / int\.$/); assert.ok(!/ interrupted| int\.$/.test(row('en', 49)) || cellWidth(row('en', 49)) < 46, 'compact below 50')
  assert.match(row('es', 58), / interrumpido$/); assert.match(row('es', 57), / int\.$/, 'Spanish word does not fit at 57: short form, not a truncated word')
  for (const lang of LANGS) for (let c = 40; c <= 70; c++) { const r = paneView({ ...BASE, ...st, lang, columns: c, rows: 60 }).lines.find((l) => l.kind === 'row' && /^\s*1\s/.test(l.text)); assert.ok(cellWidth(r.text) <= c, `${lang} ${c}: ${r.text}`) }
})

test('guide: a managed option with a problem keeps its own reason and is never summed up as "valid" (Codex P4-R2 #1)', () => {
  for (const [over, locked, field, reason] of [[{ history_turns: 1.5 }, ['history_turns'], 'history_turns', 'rejected'], [{ alert_context_tokens: 500 }, ['alert_context_tokens'], 'alert_context_tokens', 'rejected'], [{ handoff_command: 'rm -rf' }, ['handoff_command'], 'handoff_command', 'handoff-invalid'], [{ handoff_command: '/nope' }, ['handoff_command'], 'handoff_command', 'handoff-missing']]) {
    const p = plan(over, { locked })
    assert.equal(p.changes.length, 0); assert.deepEqual(p.lockedProblems.map((r) => [r.field, r.reason]), [[field, reason]], JSON.stringify(over))
    for (const lang of LANGS) {
      const m = messagesFor(lang), t = text(view('live', { lang, section: 'setup', setup: { rows: rows(over, locked), commands: ['session-handoff:handoff'] } }))
      assert.ok(t.includes(m['setup.noActionable']) && !t.includes(m['setup.changes'](0)), `${lang} ${field}: never "nothing to change"`)
      assert.ok(t.includes(`  ${m[`setup.reason.${reason}`]} ${m['setup.reason.locked-problem']}`), `${lang} ${field}: own reason and the managed note`)
    }
  }
})
test('Spanish plurals render as whole words (Codex P4-R2 #3)', () => {
  const es = messagesFor('es')
  assert.equal(es['diag.usageMissing'](1, false), '1 turno no informó uso y no suma nada a los totales de tokens')
  assert.equal(es['diag.usageMissing'](2, false), '2 turnos no informaron uso y no suman nada a los totales de tokens')
  assert.equal(es['diag.noId'](2).slice(0, 25), '2 turnos no traían id, as')
  assert.equal(es['diag.noContext'](2), '2 turnos completados, pero Claude Code no informó cifras de contexto')
  assert.equal(es['note.freshNoId'](2), '2 sin id podrían incluir una repetición'); assert.equal(es['note.freshMissing'](2), '2 turnos sin uso no suman nada')
  for (const [k, v] of Object.entries(es)) if (typeof v === 'function') for (const n of [1, 2]) { const s = v(n, n, n, n); assert.ok(!/[áéíóú][a-z]*(aron|ieron)\b|\b\w+óa\w*/.test(s), `${k}(${n}): ${s}`) }
})

test('rc.3: compaction count wording is singular for 1 and plural otherwise, in English and Spanish', () => {
  const b = (n) => ({ ...emptyBudget(0), compactions: { total: n, manual: n, auto: 0, other: 0 } })
  const cfg = (n) => ({ contextTokens: 0, sessionTokens: 0, compactions: n })
  const es = messagesFor('es')
  assert.match(budgetToastText(['compactions'], cfg(1), b(1), undefined, '/h'), /^Context Guardian: 1 compaction observed this session \(alert at 1\)\. /)
  assert.match(budgetToastText(['compactions'], cfg(3), b(3), undefined, '/h'), /^Context Guardian: 3 compactions observed this session \(alert at 3\)\. /)
  assert.match(budgetToastText(['compactions'], cfg(1), b(1), undefined, '/h', es), /^Context Guardian: 1 compactación observada en esta sesión \(alerta en 1\)\. /)
  assert.match(budgetToastText(['compactions'], cfg(3), b(3), undefined, '/h', es), /^Context Guardian: 3 compactaciones observadas en esta sesión \(alerta en 3\)\. /)
  assert.ok(!/1 compactions|1 compactaciones/.test(budgetToastText(['compactions'], cfg(1), b(1), undefined, '/h') + budgetToastText(['compactions'], cfg(1), b(1), undefined, '/h', es)))
})

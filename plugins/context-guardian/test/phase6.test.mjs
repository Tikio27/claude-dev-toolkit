// vNext Phase 6: history export (JSON and CSV), its escaping, privacy and size, and the History view's export actions. Pure modules;
// synthetic data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { csvCell, toCsv, toJson, buildExport, exportRow, exportRecords, parseExportArgs, EXPORT_FIELDS, EXPORT_FORMAT, EXPORT_VERSION } from '../hooks/export.ts'
import { recordFor, upsert, emptyDoc, projectIdOf, prune, parseHistory, MAX_RECORDS, MAX_BYTES, HISTORY_VERSION } from '../hooks/history.ts'
import { emptyBudget } from '../hooks/budget.ts'
import { paneView } from '../hooks/pane-model.ts'
import { cellWidth } from '../hooks/view-model.ts'
import { DEFAULTS } from '../hooks/core.ts'
import { LANGS, messagesFor } from '../hooks/i18n.ts'

const NOW = 1_793_000_000_000, DAY = 86_400_000
const SALT = '0123456789abcdef0123456789abcdef'
const CWD = '/Users/someone/proyecto secreto, "v2"', OTHER_CWD = '/Users/someone/other'
const SID = 'session-0b7e-SECRET'
const budget = (over = {}) => ({ ...emptyBudget(NOW - 3_600_000), turns: 3, input: 10, cacheWrite: 20, output: 30, cacheRead: 40, activeMs: 90_000, ...over })
const docWith = (n = 3) => {
  let d = emptyDoc(SALT)
  for (let i = 0; i < n; i++) d = upsert(d, recordFor({ salt: SALT, sessionId: `${SID}-${i}`, cwd: CWD, budget: budget({ since: NOW - (i + 2) * 3_600_000 }), now: NOW - i * 1000, ...(i % 2 ? { end: 'exit' } : {}) }))
  d = upsert(d, recordFor({ salt: SALT, sessionId: 'other-session', cwd: OTHER_CWD, budget: budget(), now: NOW }))
  return d
}
const input = (doc, over = {}) => ({ doc, project: projectIdOf(SALT, CWD), now: NOW, days: 30, skipped: 0, otherProjects: 1, ...over })
/** A strict RFC 4180 reader: a field is either unquoted (no quote, comma, CR or LF inside) or wholly quoted (quotes doubled inside, nothing
 *  after the closing quote but a comma or CRLF); records end with CRLF; a bare CR or LF outside quotes, or an unterminated quote, throws. */
function csvRows(s) {
  const rows = []; let row = [], cell = '', state = 'start', i = 0
  const end = () => { row.push(cell); cell = ''; state = 'start' }
  while (i < s.length) {
    const c = s[i]
    if (state === 'quoted') { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i += 2; continue } state = 'after'; i++; continue } cell += c; i++; continue }
    if (c === ',') { end(); i++; continue }
    if (c === '\r') { if (s[i + 1] !== '\n') throw new Error(`bare CR at ${i}`); end(); rows.push(row); row = []; i += 2; continue }
    if (c === '\n') throw new Error(`bare LF at ${i}`)
    if (state === 'after') throw new Error(`text after a closing quote at ${i}`)
    if (c === '"') { if (state !== 'start') throw new Error(`quote inside an unquoted field at ${i}`); state = 'quoted'; i++; continue }
    cell += c; state = 'plain'; i++
  }
  if (state === 'quoted') throw new Error('unterminated quoted field')
  if (cell !== '' || row.length || state === 'after') throw new Error('last record not ended with CRLF')
  return rows
}

test('CSV cells: RFC 4180 quoting (comma, quote, CR, LF), a formula-like text gets an apostrophe, numbers are never altered', () => {
  assert.equal(csvCell('plain'), 'plain'); assert.equal(csvCell(''), '')
  assert.equal(csvCell('a,b'), '"a,b"'); assert.equal(csvCell('say "hi"'), '"say ""hi"""'); assert.equal(csvCell('l1\nl2'), '"l1\nl2"'); assert.equal(csvCell('l1\r\nl2'), '"l1\r\nl2"')
  for (const s of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) assert.ok(csvCell(s).replace(/^"/, '').startsWith("'"), JSON.stringify(s))
  assert.equal(csvCell('=HYPERLINK("x","y")'), `"'=HYPERLINK(""x"",""y"")"`)
  assert.equal(csvCell(0), '0'); assert.equal(csvCell(12345), '12345'); assert.equal(csvCell(-1), '-1'); assert.equal(csvCell(NaN), ''); assert.equal(csvCell(Infinity), '')
  // a round trip through a strict reader gives the (guarded) text back
  for (const s of ['a,b', 'q"q', 'x\r\ny', '","']) assert.deepEqual(csvRows(csvCell(s) + '\r\n'), [[s]])
  // the reader is strict: malformed CSV is rejected, so the round trips above prove the quoting
  for (const bad of ['a"b\r\n', '"a"b\r\n', '"abc\r\n', 'a\nb\r\n', 'a\rb\r\n', 'a,b']) assert.throws(() => csvRows(bad), JSON.stringify(bad))
  // a date after year 9999 is an ISO extended year ('+010000-…'): as a CSV text cell it gets the apostrophe (JSON keeps it as is)
  const far = Date.UTC(10000, 0, 1), d = docWith(0), farRec = { ...docWith(1).records[0], startedAt: far, savedAt: far }
  const c = csvRows(toCsv(input({ ...d, records: [farRec] })).text)[1], j = JSON.parse(toJson(input({ ...d, records: [farRec] })).text).records[0]
  assert.equal(j.started_at, '+010000-01-01T00:00:00.000Z'); assert.equal(c[3], "'+010000-01-01T00:00:00.000Z"); assert.equal(c[3].slice(1), j.started_at)
})

test('CSV export: header, schema column, CRLF, this project only, oldest first; it parses back to exactly the JSON records', () => {
  const doc = docWith(3), csv = toCsv(input(doc)), json = JSON.parse(toJson(input(doc)).text)
  assert.ok(csv.text.endsWith('\r\n')); assert.ok(!/[^\r]\n/.test(csv.text), 'CRLF line ends only')
  const rows = csvRows(csv.text)
  assert.deepEqual(rows[0], ['history_schema', ...EXPORT_FIELDS.map((f) => f.name)])
  assert.equal(csv.count, 3); assert.equal(rows.length, 4)
  const asJson = rows.slice(1).map((r) => Object.fromEntries(EXPORT_FIELDS.map((f, k) => [f.name, /_ms$|_tokens$|^turns$|^compactions$/.test(f.name) ? Number(r[k + 1]) : r[k + 1]])))
  assert.deepEqual(asJson, json.records)
  assert.ok(rows.slice(1).every((r) => r[0] === String(HISTORY_VERSION)))
  const starts = json.records.map((r) => Date.parse(r.started_at)); assert.deepEqual(starts, [...starts].sort((a, b) => a - b))
  assert.ok(json.records.every((r) => r.project_id === projectIdOf(SALT, CWD)))
})

test('JSON export: format, versions, scope, counts, a definition for every field, ISO 8601 UTC times, end empty while not ended', () => {
  const doc = docWith(2), j = JSON.parse(toJson(input(doc, { skipped: 4, days: 14 })).text)
  assert.equal(j.format, EXPORT_FORMAT); assert.equal(j.export_version, EXPORT_VERSION); assert.equal(j.history_schema, HISTORY_VERSION)
  assert.equal(j.exported_at, new Date(NOW).toISOString()); assert.equal(j.scope, 'this project'); assert.equal(j.retention_days, 14)
  assert.equal(j.record_count, 2); assert.equal(j.skipped_invalid, 4); assert.equal(j.other_project_records, 1)
  assert.deepEqual(Object.keys(j.fields), EXPORT_FIELDS.map((f) => f.name))
  for (const [k, d] of Object.entries(j.fields)) assert.ok(typeof d === 'string' && d.length > 20, k)
  assert.deepEqual(Object.keys(exportRow(doc.records[0])), EXPORT_FIELDS.map((f) => f.name), 'every exported field is defined, and only those')
  assert.ok(j.records.every((r) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.started_at) && /Z$/.test(r.saved_at)))
  assert.deepEqual(j.records.map((r) => r.end), ['exit', ''])                // the newest (i = 0) has not ended
  assert.match(j.fields.active_ms, /Not keyboard or human activity/)
  assert.match(j.fields.record_id, /Not the session id/); assert.match(j.fields.project_id, /Not the path/)
})

test('privacy: no salt, raw session id, path, prompt, response or model name in either format; the stored ids are passed on unchanged', () => {
  const doc = docWith(3)
  for (const f of ['json', 'csv']) {
    const t = buildExport(f, input(doc)).text
    for (const s of [SALT, SID, 'other-session', 'proyecto secreto', '/Users/someone', 'claude-', 'private']) assert.ok(!t.includes(s), `${f}: ${s}`)
    for (const r of exportRecords(doc, projectIdOf(SALT, CWD))) assert.ok(t.includes(r.id) && t.includes(r.project), f)
    assert.ok(!t.includes(projectIdOf(SALT, OTHER_CWD)), `${f}: another project's id`)
  }
})

test('empty, filtered and bounded: no record of this project exports zero rows; the largest possible history stays far below the clipboard sizes verified live', () => {
  const doc = docWith(0)
  assert.equal(toCsv(input(doc)).count, 0); assert.equal(csvRows(toCsv(input(doc)).text).length, 1, 'header only')
  assert.equal(JSON.parse(toJson(input(doc)).text).records.length, 0)
  // MAX_RECORDS records of this project with the largest counts: the store's 256 KiB bound applies first (prune), then the export
  let big = emptyDoc(SALT)
  for (let i = 0; i < MAX_RECORDS + 20; i++) big = upsert(big, recordFor({ salt: SALT, sessionId: `s${i}`, cwd: CWD, budget: budget({ since: NOW - (i + 1) * 60_000, turns: 999_999, input: Number.MAX_SAFE_INTEGER, cacheWrite: Number.MAX_SAFE_INTEGER, output: Number.MAX_SAFE_INTEGER, cacheRead: Number.MAX_SAFE_INTEGER }), now: NOW, end: 'other' }))
  const kept = prune(big, NOW, 365).doc
  assert.ok(JSON.stringify(kept).length <= MAX_BYTES)
  for (const f of ['json', 'csv']) { const n = buildExport(f, input(kept)).text.length; assert.ok(n < 600_000, `${f} ${n}`) }
  // validation is the store's own: a record parseHistory drops is never exported
  const raw = { v: 1, salt: SALT, records: [...docWith(1).records, { id: 'x', project: projectIdOf(SALT, CWD) }, { ...docWith(1).records[0], savedAt: -5 }] }
  const r = parseHistory(raw)
  assert.equal(r.status, 'repaired'); assert.equal(toCsv(input(r.doc)).count, 1)
})

test('command words: export / exportar, JSON by default, csv or json named; anything else is not an export', () => {
  assert.equal(parseExportArgs(['export']), 'json'); assert.equal(parseExportArgs(['export', 'json']), 'json'); assert.equal(parseExportArgs(['EXPORT', 'CSV']), 'csv')
  assert.equal(parseExportArgs(['exportar', 'csv']), 'csv')
  for (const w of [[], ['clear'], ['export', 'xml'], ['exports'], ['export', '../file.csv']]) assert.equal(parseExportArgs(w), null, w.join(' '))
})

const H = (status, extra = {}) => ({ status, summary: { count: 2, elapsedMs: 1000, activeMs: 500, turns: 4, fresh: 10, compactions: 0, recent: [], otherProjects: 0 }, total: 3, ...extra })
const BASE = { ctx: null, turns: [], series: [], limits: [], cost: null, compactions: [], hidden: false, ac: null, cfg: DEFAULTS, budget: emptyBudget(NOW - 60_000), now: NOW }

test('History view: Copy JSON and Copy CSV only when something readable is saved, never while Clear history asks; small boxes never grow for them', () => {
  for (const lang of LANGS) for (const [columns, rows] of [[120, 40], [80, 40], [100, 12], [46, 11], [76, 11], [30, 40], [28, 8]]) {
    const v = (h, over = {}) => paneView({ ...BASE, lang, columns, rows, section: 'history', history: h, historyEnabled: true, ...over })
    const ids = (x) => x.actions.flat().map((a) => a.id)
    for (const s of ['ok', 'repaired', 'off', 'empty']) {
      const x = v(H(s), s === 'off' ? { historyEnabled: false } : {}), id = `${lang} ${columns}x${rows} ${s}`
      // the same pane with a history that cannot be exported (malformed: Clear history only) is the size it would be without export
      const plain = v(H('malformed'), s === 'off' ? { historyEnabled: false } : {})
      if (x.mode !== 'full') assert.equal(x.actions.length, plain.actions.length, `${id}: no extra row of buttons`)
      if (x.mode === 'sections') assert.ok(x.neededRows <= Math.max(rows, plain.neededRows), `${id}: export adds no row (${x.neededRows} vs ${plain.neededRows})`)
      for (const row of x.actions) assert.ok(row.reduce((n, a) => n + cellWidth(a.label) + 4, 0) + row.length - 1 <= columns, `${id} actions fit`)
      const shown = ids(x).includes('history-json')
      assert.equal(ids(x).includes('history-csv'), shown, id)
      if (x.mode === 'full') assert.ok(shown, `${id}: Full mode always offers export`)
      const t = x.lines.map((l) => l.text).join('\n')
      // without the buttons the view names the command (a full Sections box may drop that hint to fit; Help names it too)
      if (!shown && x.mode !== 'sections') assert.ok(t.includes('/guardian history export json'), `${id}: the command is named when the buttons do not fit`)
      if (shown) assert.ok(ids(x).indexOf('history-csv') < ids(x).indexOf('history-clear'), `${id}: export before Clear history`)
    }
    for (const s of ['newer', 'malformed', 'unreadable']) assert.ok(!ids(v(H(s))).includes('history-json'), `${lang} ${columns}x${rows} ${s}`)
    assert.ok(!ids(v(H('ok', { total: 0 }))).includes('history-json'), 'nothing saved')
    assert.deepEqual(ids(v(H('ok'), { historyConfirm: true })).filter((x) => x.startsWith('history-')), ['history-delete', 'history-keep'])
    assert.ok(!ids(paneView({ ...BASE, lang, columns, rows, section: 'overview', history: H('ok'), historyEnabled: true })).includes('history-json'), 'only in the History view')
  }
})

test('the export outcome in both languages, every status: counts and format only, never the exported text; shown in the History view', () => {
  const cases = [['copied', 'csv', 3, 2048, 0, undefined], ['copied', 'json', 1, 512, 2, undefined], ['nothing', 'csv', 0, 0, 1, undefined], ['newer', 'json', 0, 0, 0, undefined], ['malformed', 'csv', 0, 0, 0, undefined], ['unreadable', 'json', 0, 0, 0, undefined],
    ['failed', 'csv', 3, 0, 0, 'no-surface'], ['failed', 'csv', 3, 0, 0, 'no-clipboard'], ['failed', 'json', 3, 0, 0, 'refused'], ['failed', 'json', 3, 0, 0, 'error']]
  for (const lang of LANGS) {
    const m = messagesFor(lang), seen = new Set()
    for (const c of cases) { const s = m['hist.exportOutcome'](...c); assert.ok(!/undefined|NaN|\$\{|\[object/.test(s), `${lang} ${c}: ${s}`); seen.add(s) }
    assert.equal(seen.size, cases.length, `${lang}: every outcome reads differently`)
    assert.match(m['hist.exportOutcome']('copied', 'csv', 3, 2048, 0), lang === 'en' ? /^Copied 3 records of this project as CSV \(2\.0 KB\)/ : /^Se copiaron 3 registros de este proyecto como CSV \(2\.0 KB\)/)
    const v = paneView({ ...BASE, lang, columns: 100, rows: 40, section: 'history', history: H('ok'), historyEnabled: true, historyExport: { status: 'copied', format: 'json', count: 2, chars: 900, skipped: 0 } })
    assert.ok(v.lines.some((l) => l.text === m['hist.exportOutcome']('copied', 'json', 2, 900, 0)), lang)
  }
})

test('Help names the export command in both languages (it works at any pane size)', () => {
  for (const lang of LANGS) {
    const t = paneView({ ...BASE, lang, columns: 100, rows: 400, section: 'help' }).lines.map((l) => l.text).join('\n')
    assert.ok(t.includes('/guardian history export json|csv'), lang)
  }
})

test('the export module is pure: no engine calls, timers, network, files or storage of its own', () => {
  const src = readFileSync(new URL('../hooks/export.ts', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.ok(!/\$\.|\bfetch\(|setTimeout|setInterval|localStorage|indexedDB|\brequire\(|from 'node:|\bprocess\./.test(src))
})

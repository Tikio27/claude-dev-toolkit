// Failure and recovery check: injects faults into throwaway copies of
// Context Guardian and runs a real headless Claude Code session with each.
// The session must still answer; the engine must report and contain the fault.
//   node scripts/guardian-faults.mjs
import { spawnSync } from 'node:child_process'
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const MOD = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'context-guardian')
const base = realpathSync(mkdtempSync(join(tmpdir(), 'guardian-faults-')))
const work = join(base, 'work'); mkdirSync(work)

const FAULTS = {
  'hooks throw (measure, turn.complete, band render)': (s) => s
    .replace("on('turn.complete', async ($, e, next) => {", "on('turn.complete', async ($, e, next) => {\n    throw new Error('injected fault')")
    .replace("on('session.measure', async ($, e, next) => {", "on('session.measure', async ($, e, next) => {\n    throw new Error('injected fault')")
    .replace("on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {", "on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {\n    throw new Error('injected fault')"),
  'module does not compile': (s) => `${s}\nexport const broken = (on) => { this is not valid`,
  'hook hangs (20 s busy loop in turn.complete)': (s) => s
    .replace("on('turn.complete', async ($, e, next) => {", "on('turn.complete', async ($, e, next) => {\n    const until = Date.now() + 20000; while (Date.now() < until) { /* injected hang */ }"),
}

console.log('| Fault | Session answered | is_error | Wall s | What the engine logged about the mod |')
console.log('|---|---|---|---|---|')
for (const [name, inject] of Object.entries(FAULTS)) {
  const dir = mkdtempSync(join(base, 'mod-'))
  cpSync(MOD, dir, { recursive: true, filter: (p) => !p.includes(`${MOD}/test`) })
  const file = join(dir, 'hooks', 'register.tsx')
  const src = readFileSync(file, 'utf8')
  const out = inject(src)
  if (out === src) throw new Error(`fault "${name}" did not apply`)
  writeFileSync(file, out)
  const debug = join(dir, 'debug.log')
  const t0 = Date.now()
  const r = spawnSync('claude', ['-p', '--output-format', 'json', '--plugin-dir', dir, '--setting-sources', 'project', '--strict-mcp-config',
    '--no-session-persistence', '--max-budget-usd', '0.3', '--debug-file', debug], { cwd: work, input: 'Reply with exactly: OK', encoding: 'utf8', timeout: 180_000 })
  const wall = ((Date.now() - t0) / 1000).toFixed(1)
  let j = {}; try { j = JSON.parse(r.stdout) } catch { /* no JSON */ }
  const log = readFileSync(debug, 'utf8').split('\n')
  const notes = [...new Set(log.filter((l) => /context-guardian/.test(l) && /(fail|error|threw|skipped|did not load|budget|expired|timed out|caught|kept)/i.test(l))
    .map((l) => l.replace(/^\S+ \[\w+\] /, '').slice(0, 140)))].slice(0, 3)
  console.log(`| ${name} | ${j.result ?? `(no result; exit ${r.status})`} | ${j.is_error} | ${wall} | ${notes.join('<br>') || '—'} |`)
}
console.log(`\nWork dir: ${base}`)

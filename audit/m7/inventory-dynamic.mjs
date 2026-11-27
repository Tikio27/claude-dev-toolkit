// M7 audit: runs the real Session Handoff CLI through a traced sandbox and reports the distinct operations it performed, by category.
import { mkdtempSync, readFileSync, rmSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { sandbox, sampleRepo, SAMPLE_NOTES, cleanup, CLI } from '../../plugins/session-handoff/test/helpers.mjs'
const PRE = join(dirname(fileURLToPath(import.meta.url)), 'trace-preload.mjs')
const sb = sandbox(); const repo = sampleRepo(sb); const trace = join(sb.base, 'trace.jsonl'); const store = join(sb.base, 'store')
const base = { ...sb.env, SESSION_HANDOFF_DIR: store, M7_TRACE: trace, NODE_OPTIONS: `--import ${PRE}` }
const notes = 'task: audit trace\nstatus: running\nnext: none\n'
const cmds = [['create', '--notes', '-', '--cwd', repo], ['resume', '--cwd', repo], ['list', '--cwd', repo], ['snapshot', '--cwd', repo], ['snapshot', '--cwd', repo, '--json'], ['prune', '--cwd', repo, '--keep', '5'], ['create', '--notes', '-', '--cwd', repo, '--dry-run']]
const seen = new Map()
const norm = (s) => String(s).replace(sb.base, '<SANDBOX>').replace(/handoff-test-[A-Za-z0-9]+/g, '<SANDBOX>').replace(/\/(private\/)?var\/folders\/[^ "]+/g, '<TMP>').replace(process.env.HOME || '@@', '~').replace(/^(\/(usr|opt|bin)[^ ]*)$/, '<SYSTEM PATH>')
for (const c of cmds) {
  const r = spawnSync(process.execPath, [CLI, ...c], { env: base, input: c[0] === 'create' ? notes : undefined, encoding: 'utf8' })
  if (r.status !== 0) console.error('command failed', c[0], r.stderr.slice(0, 200))
  for (const line of readFileSync(trace, 'utf8').split('\n').filter(Boolean)) { const e = JSON.parse(line); if (e.kind === 'exit') continue
    const key = [c[0], e.kind, e.op, e.cmd ? e.cmd + ' ' + (e.args || []).join(' ') : norm(e.path ?? e.target ?? e.host ?? e.ms ?? ''), e.mode ?? '', e.flag ?? ''].join('|'); seen.set(key, (seen.get(key) || 0) + 1) }
  rmSync(trace, { force: true })
}
const byKind = {}
for (const [k, n] of seen) { const [cmd, kind, op, what, mode, flag] = k.split('|'); (byKind[kind] ||= []).push({ cmd, op, what: what.replace(/ --no-optional-locks -c core\.quotepath=off/, ''), mode, flag, n }) }
console.log('DISTINCT OPERATIONS BY CATEGORY (command | operation | target):')
for (const kind of ['fs.write', 'fs.read', 'process', 'network', 'dns', 'timer']) { const rows = byKind[kind] || []; console.log(`\n## ${kind}: ${rows.length} distinct`); for (const r of rows) console.log(`  ${r.cmd.padEnd(8)} ${r.op.padEnd(14)} ${r.what.slice(0, 110)}${r.mode ? '  mode=' + Number(r.mode).toString(8) : ''}${r.flag ? ' flag=' + r.flag : ''}`) }
console.log('\nstore on disk after the run:'); for (const f of readdirSync(store, { recursive: true })) { const p = join(store, f); console.log(' ', norm(p).replace('<SANDBOX>/store', '<store>'), (statSync(p).mode & 0o777).toString(8)) }
console.log('store dir mode:', (statSync(store).mode & 0o777).toString(8)); cleanup(sb)

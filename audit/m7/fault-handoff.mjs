// M7 audit: fault injection against the real Session Handoff CLI in private sandboxes. Each case states the SAFE expectation; a case that does not meet it
// is reported as a FINDING with the observed behaviour. No network, no model, no real repository.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, symlinkSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { sandbox, sampleRepo, gitIn, write, run, cleanup, CLI } from '../../plugins/session-handoff/test/helpers.mjs'

const rows = []
const NOTES = (t = 'fault case') => `task: ${t}\nstatus: s\nnext: n\n`
const files = (dir) => (existsSync(dir) ? readdirSync(dir) : [])
const tail = (s, n = 140) => String(s ?? '').replace(/\s+/g, ' ').replace(/\/(private\/)?var\/folders\/\S+?\/(handoff-test-\w+)/g, '<SB>').slice(0, n)
async function kase(id, desc, safe, fn) {
  const sb = sandbox(); let r
  try { r = await fn(sb) } catch (e) { r = { ok: false, detail: 'harness threw: ' + e.message } }
  finally { try { for (const d of ['store', 'ro-store']) { try { chmodSync(join(sb.base, d), 0o700) } catch {} } } catch {}; cleanup(sb) }
  rows.push({ id, desc, safe, ok: r.ok, detail: r.detail })
}
const store = (sb) => join(sb.base, 'handoffs')   // helpers.run sets SESSION_HANDOFF_DIR to <base>/handoffs
const noStack = (s) => !/\n\s+at .*\.(mjs|js):\d+/.test(s)

await kase('F01', 'notes file does not exist', 'clean error, exit != 0, nothing written', (sb) => { const repo = sampleRepo(sb); const r = run(sb, ['create', '--notes', join(sb.base, 'nope.txt'), '--cwd', repo]); return { ok: r.code !== 0 && files(store(sb)).length === 0 && noStack(r.stderr), detail: `exit ${r.code}; stderr: ${tail(r.stderr, 90)}; files ${files(store(sb)).length}` } })
await kase('F02', 'notes: NUL bytes, invalid UTF-8, 5 MB of text', 'no crash; if accepted, redaction + size still sane', (sb) => {
  const repo = sampleRepo(sb); const a = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: 'task: a\u0000b\nnote: ��\n' })
  const big = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: 'task: big\nnote: ' + 'x'.repeat(5_000_000) + '\n' }); const sz = files(store(sb)).map((f) => statSync(join(store(sb), f)).size)
  return { ok: a.code !== 1 && big.code !== 1 && noStack(a.stderr + big.stderr), detail: `NUL/UTF-8: exit ${a.code}; 5 MB notes: exit ${big.code}, stored sizes ${sz.join(',')} bytes` } })
await kase('F03', 'JSON notes malformed / wrong types', 'unusable notes: exit 2, nothing written; a wrong-typed optional list: accepted WITH a warning', (sb) => { const repo = sampleRepo(sb); const rs = ['{"task": ', '{"task": 5}', '[]', 'null'].map((i) => run(sb, ['create', '--notes', '-', '--cwd', repo], { input: i })); const w = run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: '{"task":"x","progress":"not-a-list"}' }); return { ok: rs.every((r) => r.code === 2 && noStack(r.stderr)) && files(store(sb)).length === 1 && w.code === 0 && /must be an array/.test(w.stdout), detail: 'exits ' + rs.map((r) => r.code).join(',') + `; wrong-typed list: exit ${w.code}, warned ${/must be an array/.test(w.stdout)}` } })
await kase('F04', 'store directory is not writable (0500)', 'clean error, exit != 0, repository untouched', (sb) => { const repo = sampleRepo(sb); mkdirSync(store(sb), { mode: 0o700 }); chmodSync(store(sb), 0o500); const r = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES() }); return { ok: r.code !== 0 && noStack(r.stderr), detail: `exit ${r.code}; stderr: ${tail(r.stderr, 100)}` } })
await kase('F05', 'store path is an existing regular file', 'clean error, exit != 0', (sb) => { const repo = sampleRepo(sb); writeFileSync(store(sb), 'not a directory'); const r = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES() }); return { ok: r.code !== 0 && noStack(r.stderr), detail: `exit ${r.code}; stderr: ${tail(r.stderr, 100)}` } })
await kase('F06', 'newest stored handoff is truncated/corrupt, an older valid one exists', 'resume reports the problem and names a way forward (or falls back); never a crash', (sb) => {
  const repo = sampleRepo(sb); const ok = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES('older valid') }); const dir = store(sb)
  writeFileSync(join(dir, '9999-12-31T00-00-00Z_main.md'), '# Session handoff\n\n## Task\n\ntruncated mid-wr', { mode: 0o600 })
  const r = run(sb, ['resume', '--cwd', repo]); return { ok: r.code === 0 && /older valid|RESUME CHECK/.test(r.stdout), detail: `create exit ${ok.code}; resume exit ${r.code}; out: ${tail(r.stdout + r.stderr, 130)}` } })
await kase('F07', 'two handoffs created within the same second (same branch)', 'resume and list treat the NEWER one as latest', async (sb) => {
  const repo = sampleRepo(sb); const a = run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES('FIRST') }); const b = run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES('SECOND') })
  const fa = JSON.parse(a.stdout).file, fb = JSON.parse(b.stdout).file; const r = run(sb, ['resume', '--cwd', repo]); const shown = /SECOND/.test(r.stdout) ? 'SECOND' : /FIRST/.test(r.stdout) ? 'FIRST' : '?'
  const sameSec = fa.slice(0, fa.indexOf('_')) === fb.slice(0, fb.indexOf('_')); return { ok: !sameSec || shown === 'SECOND', detail: `same second: ${sameSec}; files ${files(store(sb)).map((f) => f.replace(/^[\d\-T]+Z/, '…Z')).join(' , ')}; resume showed: ${shown}` } })
await kase('F08', '`prune --keep 1` after two same-second handoffs', 'the NEWER handoff survives', (sb) => {
  const repo = sampleRepo(sb); run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES('FIRST') }); run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES('SECOND') })
  const fs0 = files(store(sb)); const sameSec = fs0.length === 2 && fs0[0].split('_')[0] === fs0[1].split('_')[0]; run(sb, ['prune', '--cwd', repo, '--keep', '1']); const left = files(store(sb)).map((f) => readFileSync(join(store(sb), f), 'utf8')).join('')
  return { ok: !sameSec || /SECOND/.test(left), detail: `same second: ${sameSec}; survivor task: ${/SECOND/.test(left) ? 'SECOND' : /FIRST/.test(left) ? 'FIRST' : '?'}` } })
await kase('F09', 'git is not on PATH', 'a clear failure, or a handoff that says the repository state could not be read; never a silent "not a repository"', (sb) => {
  const repo = sampleRepo(sb); const env = { ...sb.env, PATH: '/nonexistent', SESSION_HANDOFF_DIR: store(sb) }; const r = spawnSync(process.execPath, [CLI, 'create', '--notes', '-', '--cwd', repo, '--json'], { env, input: NOTES(), encoding: 'utf8' })
  let repoField = '?'; try { repoField = JSON.parse(r.stdout).repo } catch {}; const md = files(store(sb)).map((f) => readFileSync(join(store(sb), f), 'utf8')).join('')
  const silent = r.status === 0 && /is not a git repository/.test(md); const later = run(sb, ['resume', '--cwd', repo, '--json']); let verdict = '?'; try { verdict = JSON.parse(later.stdout).verdict } catch {}
  return { ok: !silent, detail: `exit ${r.status}; recorded repo field: ${tail(repoField, 60)}; handoff says "not a git repository": ${silent}; later resume with git present: ${verdict}` } })
await kase('F10', 'corrupt git metadata (garbage .git/HEAD)', 'clean error, or a handoff that says the repository state could not be read; never "not a git repository"', (sb) => { const repo = sampleRepo(sb); writeFileSync(join(repo, '.git', 'HEAD'), 'garbage\n'); const r = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES() }); const md = files(store(sb)).map((f) => readFileSync(join(store(sb), f), 'utf8')).join(''); return { ok: noStack(r.stderr) && !/is not a git repository/.test(md), detail: `claims "not a git repository": ${/is not a git repository/.test(md)}; `+ `exit ${r.code}; ${tail(r.stdout + r.stderr, 120)}` } })
await kase('F11', 'unreadable directory inside the repository (0000)', 'no crash; handoff still written', (sb) => { const repo = sampleRepo(sb); mkdirSync(join(repo, 'locked')); writeFileSync(join(repo, 'locked', 'f.txt'), 'x'); chmodSync(join(repo, 'locked'), 0); const r = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES() }); chmodSync(join(repo, 'locked'), 0o700); return { ok: r.code === 0 && noStack(r.stderr), detail: `exit ${r.code}; ${tail(r.stdout.split('\n')[0] + ' ' + r.stderr, 110)}` } })
await kase('F12', 'six simultaneous `create` processes, same repository and second', 'all six succeed, six distinct files', async (sb) => {
  const repo = sampleRepo(sb); const env = { ...sb.env, SESSION_HANDOFF_DIR: store(sb) }
  const outs = await Promise.all(Array.from({ length: 6 }, (_, i) => new Promise((res) => { const p = spawn(process.execPath, [CLI, 'create', '--notes', '-', '--cwd', repo, '--json'], { env }); let out = '', err = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d)); p.on('close', (c) => res({ c, err })); p.stdin.end(NOTES('parallel ' + i)) })))
  const okN = outs.filter((o) => o.c === 0).length; return { ok: okN === 6 && files(store(sb)).length === 6, detail: `${okN}/6 succeeded; files written ${files(store(sb)).length}; first failure: ${tail(outs.find((o) => o.c !== 0)?.err, 90) || 'none'}` } })
await kase('F13', 'stored handoff with a tampered/old trailer (rootCommits and files removed)', 'resume reports an unusable handoff clearly; no raw TypeError', (sb) => {
  const repo = sampleRepo(sb); const made = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES() }).stdout); let t = readFileSync(made.file, 'utf8')
  t = t.replace(/"rootCommits":\[[^\]]*\],?/, '').replace(/"files":\[[^\]]*\]/, '"files":null'); writeFileSync(made.file, t); const r = run(sb, ['resume', '--cwd', repo]); return { ok: r.code === 0 || !/TypeError|Cannot read properties/.test(r.stderr), detail: `exit ${r.code}; stderr: ${tail(r.stderr, 120)}` } })
await kase('F14', 'trailer is not JSON / --file points at a directory or a non-handoff', 'clear usage error, exit != 0', (sb) => {
  const repo = sampleRepo(sb); const junk = join(sb.base, 'junk.md'); writeFileSync(junk, 'hello\n<!-- session-handoff:meta {not json} -->\n'); const a = run(sb, ['resume', '--cwd', repo, '--file', junk]); const b = run(sb, ['resume', '--cwd', repo, '--file', sb.base]); const c = run(sb, ['resume', '--cwd', repo, '--file', join(sb.base, 'missing.md')])
  return { ok: [a, b, c].every((r) => r.code !== 0 && noStack(r.stderr)), detail: `exits ${a.code},${b.code},${c.code}; ${tail(a.stderr, 60)} | ${tail(b.stderr, 50)}` } })
await kase('F15', 'project config .claude/session-handoff.json: malformed / unreadable / hostile values', 'warning and defaults; no crash; storeDir inside the repo is excluded from its own snapshot', (sb) => {
  const repo = sampleRepo(sb); mkdirSync(join(repo, '.claude')); writeFileSync(join(repo, '.claude', 'session-handoff.json'), '{ not json'); const a = run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES() }, )
  writeFileSync(join(repo, '.claude', 'session-handoff.json'), JSON.stringify({ keep: 'many', maxFiles: -5, sensitivePaths: ['(unclosed'], storeDir: 5 })); const b = run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES() })
  return { ok: a.code === 0 && noStack(b.stderr) && b.code !== 1, detail: `malformed json: exit ${a.code}; hostile values: exit ${b.code}; ${tail(b.stderr, 90)}` } })
await kase('F16', 'env SESSION_HANDOFF_KEEP = 0 / -3 / abc / 1e9', 'falls back to the default; never deletes everything', (sb) => {
  const repo = sampleRepo(sb); const res = []; for (const k of ['0', '-3', 'abc', '1e9']) { for (let i = 0; i < 3; i++) run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES('k' + i), extraEnv: { SESSION_HANDOFF_KEEP: k } }); res.push(files(store(sb)).length) }
  return { ok: res.every((n) => n >= 3), detail: 'files kept after each setting: ' + res.join(',') } })
await kase('F17', 'store directory is a symlink to another directory', 'documented behaviour: writes follow the link (reported, not blocked)', (sb) => { const repo = sampleRepo(sb); const real = join(sb.base, 'elsewhere'); mkdirSync(real); symlinkSync(real, store(sb)); const r = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES() }); return { ok: true, detail: `exit ${r.code}; file landed in the link target: ${files(real).length === 1}; mode ${files(real).length ? (statSync(join(real, files(real)[0])).mode & 0o777).toString(8) : '-'}` } })
await kase('F18', '3,000 untracked files changed', 'completes in a few seconds with a capped table', (sb) => { const repo = sampleRepo(sb); for (let i = 0; i < 3000; i++) write(repo, `gen/f${i}.txt`, 'x\n'); const t0 = Date.now(); const r = run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES() }); const ms = Date.now() - t0; let size = 0; try { size = statSync(JSON.parse(r.stdout).file).size } catch {}; return { ok: r.code === 0 && ms < 5000, detail: `exit ${r.code}; ${ms} ms; handoff ${size} bytes (the trailer lists every changed path)` } })

const f = rows.filter((r) => !r.ok)
console.log('M7 SESSION HANDOFF FAULT INJECTION:', rows.length, 'cases,', rows.length - f.length, 'met the safe expectation,', f.length, 'FINDING(S)\n')
for (const r of rows) console.log(`${r.ok ? 'OK     ' : 'FINDING'} ${r.id} ${r.desc}\n         safe: ${r.safe}\n         observed: ${r.detail}`)

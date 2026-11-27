// M7 regression tests: store ordering, atomic writes, concurrency, resume recovery, trailer validation, git failures, permissions, legacy store lookup.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, utimesSync, existsSync, chmodSync } from 'node:fs'
import { join, basename } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { sandbox, sampleRepo, gitIn, write, run, cleanup, CLI, syntheticSecrets } from './helpers.mjs'
import { saveHandoff, listHandoffs, latestHandoff, prune, byCreation, legacyStoreDirFor, storeDirFor } from '../lib/store.mjs'
import { validateMeta, parseHandoff } from '../lib/render.mjs'

const NOTES = (t) => `task: ${t}\nstatus: s\nnext: n\n`
const WHEN = '2026-10-24T01:02:03.456Z'

test('M7-01: handoffs created in the same second keep creation order for list, latest and prune', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const dir = join(sb.base, 's')
  const a = saveHandoff(dir, WHEN, 'main', '# A\n'), b = saveHandoff(dir, WHEN, 'main', '# B\n'), c = saveHandoff(dir, WHEN, 'main', '# C\n')
  assert.deepEqual([a, b, c].map((f) => basename(f)), ['2026-10-24T01-02-03Z_main.md', '2026-10-24T01-02-03Z_main~2.md', '2026-10-24T01-02-03Z_main~3.md'])
  assert.deepEqual(listHandoffs(dir), [a, b, c]); assert.equal(latestHandoff(dir), c)
  assert.deepEqual(prune(dir, 1), [a, b]); assert.equal(readFileSync(latestHandoff(dir), 'utf8'), '# C\n')
})

test('M7-01: same second on DIFFERENT branches is also in creation order; ten creations stay ordered; a sequence is never mistaken for a branch name', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const dir = join(sb.base, 's')
  const first = saveHandoff(dir, WHEN, 'zzz-last-alphabetically', '1'), second = saveHandoff(dir, WHEN, 'aaa-first-alphabetically', '2')
  assert.equal(latestHandoff(dir), second); assert.deepEqual(listHandoffs(dir), [first, second])
  const many = Array.from({ length: 10 }, (_, i) => saveHandoff(dir, '2026-10-24T05:00:00.000Z', 'feature-2', String(i)))
  assert.deepEqual(listHandoffs(dir).slice(-10), many); assert.equal(basename(many[1]), '2026-10-24T05-00-00Z_feature-2~2.md')
  assert.ok(byCreation('2026-10-24T05-00-00Z_x~10.md', '2026-10-24T05-00-00Z_x~9.md') > 0, 'numeric, not alphabetical')
})

test('M7-01: names written by earlier versions (…-2.md) and mixed old and new names still sort by time', () => {
  const l = ['2026-10-24T01-02-04Z_main.md', '2026-10-24T01-02-03Z_main-2.md', '2026-10-24T01-02-03Z_main.md', '2026-10-24T01-02-03Z_main~2.md', '2026-10-23T23-59-59Z_x.md']
  assert.deepEqual([...l].sort(byCreation).map((x) => x.slice(0, 20)), ['2026-10-23T23-59-59Z', '2026-10-24T01-02-03Z', '2026-10-24T01-02-03Z', '2026-10-24T01-02-03Z', '2026-10-24T01-02-04Z'])
})

test('M7-04: a write leaves one complete 0600 file, no temporary file, and the directories it created are 0700', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const dir = join(sb.base, 'a', 'b'); const f = saveHandoff(dir, WHEN, 'main', '# complete\n')
  assert.deepEqual(readdirSync(dir), [basename(f)]); assert.equal(readFileSync(f, 'utf8'), '# complete\n'); assert.equal(statSync(f).mode & 0o777, 0o600)
  for (const d of [join(sb.base, 'a'), dir]) assert.equal(statSync(d).mode & 0o777, 0o700)
})

test('M7-04: temporary files are never listed, pruned or chosen as latest; stale ones are removed on the next save, fresh ones kept', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const dir = join(sb.base, 's'); mkdirSync(dir, { mode: 0o700 })
  const fresh = join(dir, '.tmp-1-fresh'), stale = join(dir, '.tmp-2-stale'); writeFileSync(fresh, 'partial'); writeFileSync(stale, 'partial'); const old = new Date(Date.now() - 2 * 3600e3); utimesSync(stale, old, old)
  assert.deepEqual(listHandoffs(dir), []); assert.equal(latestHandoff(dir), null)
  const f = saveHandoff(dir, WHEN, 'main', 'x'); assert.ok(existsSync(fresh) && !existsSync(stale)); assert.deepEqual(listHandoffs(dir), [f]); assert.deepEqual(prune(dir, 1), [])
})

test('M7-04: resume skips a truncated newest handoff, says so, and uses the newest usable one; with none usable it names --file', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = sampleRepo(sb); const dir = join(sb.base, 'handoffs')
  const good = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES('the older valid one') }).stdout).file
  writeFileSync(join(dir, '9999-12-31T00-00-00Z_main.md'), '# Session handoff\n\n## Task\n\ntruncated mid-wr')
  const r = run(sb, ['resume', '--cwd', repo, '--json']); assert.equal(r.code, 0); const j = JSON.parse(r.stdout)
  assert.equal(j.file, good); assert.equal(j.skipped.length, 1); assert.match(j.skipped[0].problem, /no session-handoff metadata trailer/); assert.match(j.markdown, /the older valid one/)
  const text = run(sb, ['resume', '--cwd', repo]); assert.match(text.stdout, /skipped 1 newer stored handoff\(s\)/)
  writeFileSync(good, 'garbage'); const none = run(sb, ['resume', '--cwd', repo]); assert.equal(none.code, 2); assert.match(none.stderr, /none of the 2 stored handoff\(s\) is usable/); assert.match(none.stderr, /--file/); assert.ok(!/at .*\.mjs:\d+/.test(none.stderr))
})

test('M7-06: eight simultaneous creates all succeed with distinct, complete files', async (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = sampleRepo(sb); const env = { ...sb.env, SESSION_HANDOFF_DIR: join(sb.base, 'handoffs') }
  const res = await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise((ok) => { const p = spawn(process.execPath, [CLI, 'create', '--notes', '-', '--cwd', repo, '--json'], { env }); let err = ''; p.stderr.on('data', (d) => (err += d)); p.on('close', (c) => ok({ c, err })); p.stdin.end(NOTES('parallel ' + i)) })))
  assert.deepEqual(res.filter((r) => r.c !== 0), []); const files = listHandoffs(join(sb.base, 'handoffs')); assert.equal(files.length, 8)
  for (const f of files) assert.ok(parseHandoff(readFileSync(f, 'utf8')).meta, 'every file is complete'); assert.equal(readdirSync(join(sb.base, 'handoffs')).filter((f) => f.startsWith('.')).length, 0)
})

test('M7-07: an unusable trailer gives a clear error, not a TypeError; valid older trailers stay usable', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = sampleRepo(sb)
  const made = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES('t') }).stdout).file; const good = readFileSync(made, 'utf8')
  const cases = [
    ['rootCommits and files removed', (x) => x.replace(/"rootCommits":\[[^\]]*\],?/, '').replace(/"files":\[[^\]]*\]/, '"files":null'), /rootCommits missing.*files missing/],
    ['createdAt invalid', (x) => x.replace(/"createdAt":"[^"]*"/, '"createdAt":"yesterday"'), /createdAt/],
    ['isRepo wrong type', (x) => x.replace('"isRepo":true', '"isRepo":"yes"'), /isRepo/],
    ['branch is a number', (x) => x.replace(/"branch":"[^"]*"/, '"branch":5'), /branch is not text/],
  ]
  for (const [label, mutate, expect] of cases) {
    writeFileSync(made, mutate(good)); const r = run(sb, ['resume', '--cwd', repo, '--file', made])
    assert.equal(r.code, 2, label); assert.match(r.stderr, /unusable metadata trailer/, label); assert.match(r.stderr, expect, label); assert.ok(!/TypeError|Cannot read properties/.test(r.stderr), label)
  }
  writeFileSync(made, good); assert.equal(run(sb, ['resume', '--cwd', repo, '--file', made]).code, 0)
  assert.deepEqual(validateMeta({ isRepo: false, createdAt: '2026-10-24T00:00:00Z', root: '/x' }), []); assert.ok(validateMeta(null).length && validateMeta([]).length && validateMeta('x').length)
})

test('M7-02: when git cannot run, create and resume fail clearly and write nothing; they never record or report "not a repository"', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = sampleRepo(sb); const store = join(sb.base, 'handoffs'); const noGit = { ...sb.env, PATH: '/nonexistent', SESSION_HANDOFF_DIR: store }
  const c = spawnSync(process.execPath, [CLI, 'create', '--notes', '-', '--cwd', repo], { env: noGit, input: NOTES('x'), encoding: 'utf8' })
  assert.equal(c.status, 1); assert.match(c.stderr, /git could not be run/); assert.match(c.stderr, /nothing was recorded/); assert.ok(!existsSync(store) || readdirSync(store).length === 0); assert.ok(!/not a git repository/.test(c.stdout + c.stderr))
  run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES('made with git available') })
  const r = spawnSync(process.execPath, [CLI, 'resume', '--cwd', repo], { env: noGit, encoding: 'utf8' }); assert.equal(r.status, 1); assert.match(r.stderr, /git could not be run/); assert.ok(!/MISMATCH/.test(r.stdout))
  for (const cmd of ['snapshot', 'list']) assert.equal(spawnSync(process.execPath, [CLI, cmd, '--cwd', repo], { env: noGit, encoding: 'utf8' }).status, 1, cmd)
})

test('M7-02: a damaged repository is an error, a real non-repository still works, and a subdirectory of a damaged repository is damaged too', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = sampleRepo(sb)
  const plain = join(sb.base, 'plain'); mkdirSync(plain); const ok = run(sb, ['create', '--notes', '-', '--cwd', plain, '--json'], { input: NOTES('no git here') })
  assert.equal(ok.code, 0); assert.match(readFileSync(JSON.parse(ok.stdout).file, 'utf8'), /is not a git repository/)
  writeFileSync(join(repo, '.git', 'HEAD'), 'garbage\n'); const bad = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: NOTES('x') })
  assert.equal(bad.code, 1); assert.match(bad.stderr, /git could not read this repository/); assert.match(bad.stderr, /nothing was recorded/)
  mkdirSync(join(repo, 'sub')); assert.equal(run(sb, ['create', '--notes', '-', '--cwd', join(repo, 'sub')], { input: NOTES('x') }).code, 1)
})

test('permissions: files 0600, a new store 0700; an existing store open to other users is reported, not changed', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = sampleRepo(sb); const store = join(sb.base, 'handoffs'); mkdirSync(store, { mode: 0o755 }); chmodSync(store, 0o755)
  const j = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES('t') }).stdout); assert.equal(statSync(j.file).mode & 0o777, 0o600)
  assert.ok(j.warnings.some((w) => /accessible to other users \(mode 755\)/.test(w))); assert.equal(statSync(store).mode & 0o777, 0o755, "the user's directory is not changed")
  const fresh = join(sb.base, 'fresh-store'); const k = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES('t'), extraEnv: { SESSION_HANDOFF_DIR: fresh } }).stdout)
  assert.equal(statSync(fresh).mode & 0o777, 0o700); assert.deepEqual(k.warnings, [])
})

test('M7-09: a repository whose directory name looks like a secret finds handoffs filed under the old (unredacted) store key, from one fixed path only', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const S = syntheticSecrets(5); const repo = join(sb.base, 'proj-' + S.stripe)
  // The store helpers read XDG_STATE_HOME from THIS process: point it at the sandbox for the whole test so nothing is ever created under the real home.
  const prevXdg = process.env.XDG_STATE_HOME; process.env.XDG_STATE_HOME = sb.env.XDG_STATE_HOME; t.after(() => { if (prevXdg === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = prevXdg })
  mkdirSync(repo); gitIn(sb.env, repo, 'init', '-q'); write(repo, 'a.txt', '1'); gitIn(sb.env, repo, 'add', '.'); gitIn(sb.env, repo, 'commit', '-qm', 'one')
  const env = { SESSION_HANDOFF_DIR: '' }                                              // the default per-user store (XDG_STATE_HOME is sandboxed)
  const made = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: NOTES('filed by the new code'), extraEnv: env }).stdout).file
  assert.ok(!made.includes(S.stripe), 'the new store key is redacted')
  const cfg = { storeDir: null }; const rawName = basename(repo); const redName = rawName.replace(S.stripe, '[REDACTED]')
  const current = storeDirFor(cfg, repo, redName); const legacy = legacyStoreDirFor(cfg, repo, rawName, redName)
  assert.notEqual(legacy, null); assert.notEqual(legacy, current)
  mkdirSync(legacy, { recursive: true, mode: 0o700 }); writeFileSync(join(legacy, '2020-01-01T00-00-00Z_main.md'), readFileSync(made, 'utf8').replace('filed by the new code', 'filed by the OLD code'))
  const stray = join(sb.base, 'elsewhere'); mkdirSync(stray); writeFileSync(join(stray, '2030-01-01T00-00-00Z_main.md'), readFileSync(made, 'utf8').replace('filed by the new code', 'STRAY'))
  const j = JSON.parse(run(sb, ['resume', '--cwd', repo, '--json'], { extraEnv: env }).stdout)
  assert.match(j.markdown, /filed by the new code/, 'the newest by creation time wins across both stores'); assert.ok(!/STRAY/.test(j.markdown), 'nothing outside the two fixed paths is searched')
  for (const f of readdirSync(current)) writeFileSync(join(current, f), 'not a handoff')                      // only the legacy store holds a usable handoff now
  assert.match(JSON.parse(run(sb, ['resume', '--cwd', repo, '--json'], { extraEnv: env }).stdout).markdown, /filed by the OLD code/)
  assert.equal(legacyStoreDirFor(cfg, '/x/app', 'app', 'app'), null); assert.equal(legacyStoreDirFor({ storeDir: '/s' }, '/x', 'a-' + S.stripe, 'a-[REDACTED]'), null)
})

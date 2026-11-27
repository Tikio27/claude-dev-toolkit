// M7 (digest Option C): identity of a branch or path that redaction altered. Never CURRENT when it cannot be verified; older handoffs compare as before;
// M6 handoffs that carry digest fields are read (the fields are ignored); nothing derived from the raw name is stored.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareState } from '../lib/compare.mjs'
import { sandbox, sampleRepo, gitIn, write, run, cleanup, syntheticSecrets } from './helpers.mjs'

const S = syntheticSecrets(9); const SECRET_BRANCH = 'rotate-' + S.stripe, OTHER_SECRET = 'rotate-' + S.stripe2
const base = { createdAt: new Date().toISOString(), isRepo: true, rootCommits: ['r'], head: 'h', fingerprint: 'f', operation: null, files: [], name: 'app' }
const snap = (root, branch) => ({ isRepo: true, root, branch, head: 'h', rootCommits: ['r'], fingerprint: 'f', operation: null, files: [] })
const cmp = (meta, s) => compareState({ ...base, ...meta }, s, {})

test('handoffs written before M6 (raw values, no marker) compare exactly, including secret-shaped raw names', () => {
  assert.equal(cmp({ root: '/w/app', branch: 'main' }, snap('/w/app', 'main')).verdict, 'CURRENT')
  assert.equal(cmp({ root: '/w/app', branch: 'main' }, snap('/w/app', 'dev')).verdict, 'STALE')
  assert.equal(cmp({ root: '/w/app', branch: 'main' }, snap('/w/other', 'main')).verdict, 'DRIFTED')
  assert.equal(cmp({ root: '/w/app', branch: SECRET_BRANCH }, snap('/w/app', SECRET_BRANCH)).verdict, 'CURRENT')
  assert.equal(cmp({ root: '/w/app', branch: SECRET_BRANCH }, snap('/w/app', OTHER_SECRET)).verdict, 'STALE')
  assert.equal(cmp({ root: '/w/app', branch: SECRET_BRANCH }, snap('/w/app', 'main')).verdict, 'STALE')
  assert.equal(cmp({ root: '/w/app', branch: 'main' }, snap('/w/app', 'main')).unverified, false)
})

test('a branch stored redacted: unchanged secret-shaped names are UNVERIFIED (DRIFTED), different or ordinary names are decided', () => {
  const meta = { root: '/w/app', branch: 'rotate-[REDACTED]' }
  for (const now of [SECRET_BRANCH, OTHER_SECRET]) { const r = cmp(meta, snap('/w/app', now)); assert.equal(r.verdict, 'DRIFTED'); assert.equal(r.unverified, true); assert.ok(r.checks.some((c) => c.id === 'branch' && c.level === 'warn' && /UNVERIFIED/.test(c.message))); assert.ok(!r.checks.some((c) => c.id === 'branch' && c.level === 'ok')) }
  const r = cmp(meta, snap('/w/app', 'main')); assert.equal(r.verdict, 'STALE'); assert.equal(r.unverified, false)
  const d = cmp(meta, snap('/w/app', 'rotate-something-else')); assert.equal(d.verdict, 'STALE', 'a name the redactor does not alter cannot be the stored one')
})

test('M6 handoffs that carry branchId/rootId: the digest fields are ignored, the result is the same conservative one', () => {
  const m6 = { root: '/w/app', branch: 'rotate-[REDACTED]', branchId: createHash('sha256').update(SECRET_BRANCH).digest('hex').slice(0, 8), rootId: undefined }
  const r = cmp(m6, snap('/w/app', SECRET_BRANCH)); assert.equal(r.verdict, 'DRIFTED'); assert.equal(r.unverified, true)
  assert.equal(cmp(m6, snap('/w/app', 'main')).verdict, 'STALE')
})

test('a path stored redacted: unchanged is UNVERIFIED, an ordinary new path is a verified difference; non-repository handoffs never match on an unverifiable root', () => {
  const meta = { root: '/w/proj-[REDACTED]', branch: 'main' }
  const same = cmp(meta, snap('/w/proj-' + S.stripe, 'main')); assert.equal(same.verdict, 'DRIFTED'); assert.equal(same.unverified, true); assert.ok(same.checks.some((c) => c.id === 'root' && /UNVERIFIED/.test(c.message)))
  const moved = cmp(meta, snap('/w/renamed', 'main')); assert.equal(moved.verdict, 'DRIFTED'); assert.equal(moved.unverified, false); assert.ok(moved.checks.some((c) => c.id === 'root' && /different path/.test(c.message)))
  const nonRepo = { ...base, isRepo: false, root: '/w/proj-[REDACTED]' }; const nr = compareState(nonRepo, { isRepo: false, root: '/w/proj-' + S.stripe }, {}); assert.equal(nr.verdict, 'DRIFTED'); assert.equal(nr.unverified, true)
  assert.equal(compareState({ ...base, isRepo: false, root: '/w/plain' }, { isRepo: false, root: '/w/plain' }, {}).verdict, 'CURRENT'); assert.equal(compareState({ ...base, isRepo: false, root: '/w/plain' }, { isRepo: false, root: '/w/else' }, {}).verdict, 'MISMATCH')
})

test('end to end: a repository and a branch that look like secrets are never CURRENT; the stored file holds nothing derived from the raw name', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = join(sb.base, 'proj-' + S.stripe); mkdirSync(repo)
  gitIn(sb.env, repo, 'init', '-q'); write(repo, 'a.txt', '1\n'); gitIn(sb.env, repo, 'add', '.'); gitIn(sb.env, repo, 'commit', '-qm', 'one'); gitIn(sb.env, repo, 'checkout', '-q', '-b', SECRET_BRANCH)
  const made = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: 'task: t\n' }).stdout); const text = readFileSync(made.file, 'utf8')
  for (const raw of [SECRET_BRANCH, 'proj-' + S.stripe, repo]) { for (const len of [8, 16, 32]) assert.ok(!text.includes(createHash('sha256').update(raw).digest('hex').slice(0, len)), `no sha256 prefix of the raw value (${len})`) }
  assert.ok(!/branchId|rootId/.test(text))
  const r = JSON.parse(run(sb, ['resume', '--cwd', repo, '--json']).stdout); assert.equal(r.verdict, 'DRIFTED'); assert.equal(r.unverified, true)
  assert.ok(r.checks.filter((c) => /UNVERIFIED/.test(c.message)).length >= 2, 'both the branch and the path are reported as unverified')
  const plain = sampleRepo(sb); run(sb, ['create', '--notes', '-', '--cwd', plain], { input: 'task: ordinary\n' }); assert.equal(JSON.parse(run(sb, ['resume', '--cwd', plain, '--json']).stdout).verdict, 'CURRENT')
})

test('the store gains no key file or other persistent secret: only handoff files', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = sampleRepo(sb); const store = join(sb.base, 'handoffs')
  run(sb, ['create', '--notes', '-', '--cwd', repo], { input: 'task: a\n' }); run(sb, ['create', '--notes', '-', '--cwd', repo], { input: 'task: b\n' })
  const files = JSON.parse(run(sb, ['list', '--cwd', repo, '--json']).stdout); assert.equal(files.length, 2); assert.ok(files.every((f) => /\.md$/.test(f)))
})

// Tests for scripts/release-check.mjs. They use disposable git repositories with stub package scripts and a
// stub `claude` executable, so they never launch Claude Code, never touch ~/.claude and make no network calls.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import * as rc from '../scripts/release-check.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = fs.readFileSync(path.join(here, 'fixtures', 'validate-ok.txt'), 'utf8')

const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p))
const rmTmp = (d) => fs.rmSync(d, { recursive: true, force: true })

// ---- pure helpers ----

test('parseArgs: modes, validation and conflicts', () => {
  assert.equal(rc.parseArgs([]).options.mode, 'in-place')
  assert.equal(rc.parseArgs(['--snapshot']).options.mode, 'snapshot')
  const r = rc.parseArgs(['--ref', 'HEAD~1'])
  assert.equal(r.options.mode, 'ref')
  assert.ok(rc.parseArgs(['--ref']).error)
  assert.ok(rc.parseArgs(['--ref', '--upload-pack=evil']).error, 'option-like refs are rejected')
  assert.ok(rc.parseArgs(['--snapshot', '--ref', 'HEAD']).error)
  assert.ok(rc.parseArgs(['--ref', 'HEAD', '--snapshot']).error)
  assert.ok(rc.parseArgs(['--bogus']).error)
  assert.ok(rc.parseArgs(['--report-dir']).error)
})

test('versionAtLeast', () => {
  assert.ok(rc.versionAtLeast('v24.21.0', [22, 18]))
  assert.ok(rc.versionAtLeast('22.18.0', [22, 18]))
  assert.ok(!rc.versionAtLeast('22.17.9', [22, 18]))
  assert.ok(!rc.versionAtLeast('garbage', [22, 18]))
})

test('parseCounts reads both runners and tolerates missing output', () => {
  assert.deepEqual(rc.parseCounts('node', 'ℹ tests 43\nℹ pass 43\nℹ fail 0\n'), { pass: 43, fail: 0 })
  assert.deepEqual(rc.parseCounts('host', '\n 31 pass\n 0 fail\nRan 31 tests'), { pass: 31, fail: 0 })
  assert.deepEqual(rc.parseCounts('node', 'nothing'), { pass: undefined, fail: undefined })
})

test('sourceLabel: only a committed ref is ever a clean clone', () => {
  assert.equal(rc.sourceLabel('ref', false).cleanClone, true)
  for (const mode of ['in-place', 'snapshot']) for (const dirty of [true, false]) {
    const l = rc.sourceLabel(mode, dirty)
    assert.equal(l.cleanClone, false)
    assert.match(l.note, /Not a clean clone|Not valid for final/)
  }
  assert.match(rc.sourceLabel('snapshot', true).note, /INCLUDING uncommitted/)
})

test('sanitize removes home paths, the user name, e-mail addresses and token-like strings', () => {
  const text = `${os.homedir()}/x by ${os.userInfo().username} a@b.example sk-abcdefghijklmnopqrstuvwxyz ghp_abcdefghijklmnopqrstuvwx`
  const out = rc.sanitize(text)
  assert.ok(!out.includes(os.homedir()))
  assert.ok(!out.includes('a@b.example'))
  assert.ok(!/sk-abcdef|ghp_abcdef/.test(out))
  assert.match(out, /<email>/)
})

// ---- validator output judgement ----

test('judgeValidate accepts the real validator output with only documented warnings', () => {
  const j = rc.judgeValidate(FIXTURE, 0)
  assert.deepEqual(j.problems, [])
  assert.equal(j.targets, 3)
  assert.ok(j.acceptedWarnings['author-missing'] >= 3)
  assert.ok(j.acceptedWarnings['license-missing'] >= 1)
})

// Claude Code 2.1.332's validator: a "Provides:" section, a type check per hooks module (TS5097 from the host config), and
// the marketplace pass validating the hooks again (the call list appears twice, identically).
const FIXTURE_332 = fs.readFileSync(path.join(here, 'fixtures', 'validate-ok-2.1.332.txt'), 'utf8')
test('judgeValidate accepts the 2.1.332 validator output, and still fails closed on what matters', () => {
  const j = rc.judgeValidate(FIXTURE_332, 0)
  assert.deepEqual(j.problems, [])
  assert.equal(j.targets, 3)
  assert.ok(j.acceptedWarnings['ts5097-host-config'] >= 40)
  const ts = FIXTURE_332.replace("line 14, column 30: error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.", "line 14, column 30: error TS2322: Type 'x' is not assignable to type 'y'.")
  assert.ok(rc.judgeValidate(ts, 0).problems.some((p) => /unlisted warning: line 14, column 30: error TS2322/.test(p)), 'any other TypeScript error fails')
  const lastCalls = FIXTURE_332.lastIndexOf('./register.tsx calls: ')
  const differ = FIXTURE_332.slice(0, lastCalls) + FIXTURE_332.slice(lastCalls).replace('./register.tsx calls: ', './register.tsx calls: $.fetch.get, ')
  assert.ok(rc.judgeValidate(differ, 0).problems.some((p) => /call list/.test(p)), 'two different call lists fail')
  const stray = FIXTURE_332.replace('/repo/plugins/context-guardian/hooks/core.ts', '/repo/plugins/other/hooks/core.ts')
  assert.ok(rc.judgeValidate(stray, 0).problems.some((p) => /unexpected validator structure/.test(p)), 'a hooks module outside Context Guardian fails')
  const skill = FIXTURE_332.replace('skills: session-handoff:resume', 'skills: session-handoff:other')
  assert.ok(rc.judgeValidate(skill, 0).problems.some((p) => /unlisted informational entry/.test(p)), 'an unexpected provided skill fails')
})

test('judgeValidate accepts the 0.2.1 output (icons, extensionless imports: a clean directory check, no TS5097), and still fails closed', () => {
  const clean = fs.readFileSync(path.join(here, 'fixtures', 'validate-ok-2.1.332-icons.txt'), 'utf8')
  const j = rc.judgeValidate(clean, 0)
  assert.deepEqual(j.problems, [])
  assert.equal(j.targets, 3)
  assert.equal(j.acceptedWarnings['ts5097-host-config'] ?? 0, 0)
  const warned = clean.replace('✔ These checks found nothing to report', '⚠ Found 1 plugin directory warning:\n\n  ❯ something new (NEW_CODE)')
  assert.ok(rc.judgeValidate(warned, 0).problems.some((p) => /unlisted directory-warning: something new/.test(p)), 'a new directory warning still fails')
  const stray = clean.replace('✔ These checks found nothing to report', '✔ These checks found nothing to report\n  ❯ an entry after the clean line')
  assert.ok(rc.judgeValidate(stray, 0).problems.length > 0, 'an entry listed under the clean line is not accepted')
})

test('judgeValidate fails on an unlisted warning, a nonzero exit, a failed target or an extra engine call', () => {
  const warn = FIXTURE + '\n⚠ Found 1 warning:\n\n  ❯ surprise: something new\n'
  assert.ok(rc.judgeValidate(warn, 0).problems.some((p) => /unlisted warning/.test(p)))
  assert.ok(rc.judgeValidate(FIXTURE, 1).problems.some((p) => /exited 1/.test(p)))
  assert.ok(rc.judgeValidate(FIXTURE.replace('✔ Validation passed with warnings', '✘ Validation failed'), 0).problems.length > 0)
  const calls = FIXTURE.replace('$.clock.now,', '$.clock.now, $.fetch.get,')
  assert.ok(rc.judgeValidate(calls, 0).problems.some((p) => /outside the allowed set: \$\.fetch\.get/.test(p)))
  assert.ok(rc.judgeValidate(FIXTURE.replace(/register\.tsx calls:/g, 'register.tsx calls (hidden):'), 0).problems.some((p) => /call list/.test(p)))
})

test('judgeValidate does not let an unlisted finding hide in another category', () => {
  const dirProblem = FIXTURE + '\n✘ Found 1 problem the plugin directory refuses a submission for:\n\n  ❯ SECRET_SCAN: new problem\n'
  assert.ok(rc.judgeValidate(dirProblem, 0).problems.some((p) => /unlisted directory-problem/.test(p)))
  const advice = FIXTURE + '\nℹ Advice (does not change the verdict):\n\n  ❯ something else entirely\n'
  assert.ok(rc.judgeValidate(advice, 0).problems.some((p) => /unlisted advice/.test(p)))
})

// ---- M-1: the validator parser fails closed ----

const failsWith = (text, re) => {
  const p = rc.judgeValidate(text, 0).problems
  assert.ok(p.length > 0, 'expected a problem, got none')
  if (re) assert.ok(p.some((x) => re.test(x)), `expected ${re} in: ${p.join(' | ')}`)
}

test('M-1: valid Claude Code 2.1.309 output passes, whatever the install path', () => {
  assert.deepEqual(rc.judgeValidate(FIXTURE, 0).problems, [])
  assert.deepEqual(rc.judgeValidate(FIXTURE.split('/repo/').join('/some/where/else/'), 0).problems, [])
})

test('M-1: a renamed warning header cannot hide findings', () => {
  failsWith(FIXTURE.replace(/⚠ Found 1 warning:/g, '⚠ Detected 1 warning:'), /unrecognized validator line|unlisted informational/)
  failsWith(FIXTURE.replace(/⚠ Found 2 warnings:/, '⚠ Detected 2 warnings:'), /unrecognized validator line/)
  failsWith(FIXTURE.replace(/✘ Found 1 problem the plugin directory refuses/g, '✘ Detected 1 problem the plugin directory refuses'), /unrecognized validator line/)
})

test('M-1: a renamed advice or about header cannot hide findings', () => {
  failsWith(FIXTURE.replace(/ℹ Advice \(does not change the verdict\):/g, 'ℹ Hints:'), /unrecognized validator line/)
  // The informational lines are allowlisted individually by text, so renaming their header hides nothing;
  // an unknown line in that section is what must fail.
  assert.deepEqual(rc.judgeValidate(FIXTURE.replace(/About these checks:/g, 'Notes on these checks:'), 0).problems, [])
  failsWith(FIXTURE.replace(/About these checks:\n/, 'About these checks:\n\n  ❯ A new advisory the tool has never seen\n'), /unlisted informational/)
})

test('M-1: an unknown informational entry fails instead of passing as info', () => {
  failsWith(FIXTURE.replace('Validating marketplace manifest', '  ❯ ./register.tsx surprise: new thing\nValidating marketplace manifest'), /unlisted informational/)
  failsWith(FIXTURE + '\n  ❯ stray entry after everything\n', /unlisted informational/)
  failsWith(FIXTURE.replace(/(  ❯ types \.\/types\/index\.d\.ts declares on)/, '  ❯ types ./types/index.d.ts changed wording\n$1'), /unlisted/)
})

test('M-1: a finding count that disagrees with the listed findings fails (truncated block)', () => {
  failsWith(FIXTURE.replace('Found 2 warnings:', 'Found 3 warnings:'), /announces 3 finding\(s\) but 2/)
  failsWith(FIXTURE.replace('Found 1 warning:', 'Found 2 warnings:'), /announces 2/)
})

test('M-1: missing validation sections fail', () => {
  const i = FIXTURE.indexOf('Validating marketplace manifest')
  failsWith(FIXTURE.slice(0, i), /unexpected validator structure/)
  const j = FIXTURE.indexOf('Validating hooks')
  failsWith(FIXTURE.slice(0, j) + FIXTURE.slice(FIXTURE.indexOf('Plugin directory checks for', j)), /unexpected validator structure/)
})

test('M-1: a missing success result fails', () => {
  const k = FIXTURE.lastIndexOf('✔ Validation passed with warnings')
  failsWith(FIXTURE.slice(0, k) + FIXTURE.slice(k + '✔ Validation passed with warnings'.length), /unexpected validator structure/)
  failsWith(FIXTURE.replace('✔ Validation passed with warnings', '✘ Validation failed'), /unexpected validator structure/)
})

test('M-1: a duplicate success result or a duplicated section fails', () => {
  failsWith(FIXTURE + '\n✔ Validation passed with warnings\n', /unexpected validator structure/)
  failsWith(FIXTURE + '\n' + FIXTURE, /unexpected validator structure/)
})

test('M-1: truncated, empty and whitespace-only output fails', () => {
  failsWith(FIXTURE.slice(0, Math.floor(FIXTURE.length / 2)), /unexpected validator structure/)
  failsWith(FIXTURE.split('\n').slice(0, -6).join('\n'), /unexpected validator structure/)
  failsWith('', /empty/)
  failsWith('   \n\n', /empty/)
})

test('M-1: unrecognized structural markers fail, but prose and Fix lines are ignored', () => {
  failsWith(FIXTURE + '\n⚠ Something entirely new happened\n', /unrecognized validator line/)
  failsWith(FIXTURE + '\nℹ New section:\n', /unrecognized validator line/)
  assert.deepEqual(rc.judgeValidate(FIXTURE + '\nsome new prose line without a marker\n', 0).problems, [])
})

test('M-1: the call-list assertion cannot be satisfied twice or by a reworded line', () => {
  failsWith(FIXTURE.replace(/(  ❯ \.\/register\.tsx calls: .*)/, '$1\n$1'), /found 2 time/)
})

// ---- filesystem helpers ----

test('treeDigest and diffDigests detect added, modified and removed files and flag generated ignored files', () => {
  const root = mk('rc-digest-')
  try {
    git(root, ['init', '-q'])
    fs.mkdirSync(path.join(root, 'plugins/p/.claude-plugin/types'), { recursive: true })
    fs.writeFileSync(path.join(root, '.gitignore'), 'plugins/*/.claude-plugin/types/\nignored.txt\n')
    fs.writeFileSync(path.join(root, 'a.txt'), 'a')
    fs.writeFileSync(path.join(root, 'ignored.txt'), 'i')
    fs.writeFileSync(path.join(root, 'plugins/p/.claude-plugin/types/x.d.ts'), 'x')
    git(root, ['add', '.gitignore', 'a.txt'])
    const before = rc.treeDigest(root)
    fs.writeFileSync(path.join(root, 'a.txt'), 'changed')
    fs.writeFileSync(path.join(root, 'new.txt'), 'n')
    fs.writeFileSync(path.join(root, 'ignored.txt'), 'changed')
    fs.writeFileSync(path.join(root, 'plugins/p/.claude-plugin/types/x.d.ts'), 'y')
    const changes = rc.diffDigests(before, rc.treeDigest(root))
    const by = Object.fromEntries(changes.map((c) => [c.path, c]))
    assert.equal(by['a.txt'].change, 'modified')
    assert.equal(by['new.txt'].change, 'added')
    assert.equal(by['ignored.txt'].generated, false, 'an ignored file outside the generated list is a real change')
    assert.equal(by['plugins/p/.claude-plugin/types/x.d.ts'].generated, true)
    assert.equal(rc.diffDigests(before, before).length, 0)
  } finally { rmTmp(root) }
})

test('writeReport never overwrites and refuses a directory inside a forbidden location', () => {
  const dir = mk('rc-report-')
  try {
    const f = rc.writeReport(dir, 'r.json', { a: 1 })
    assert.equal(fs.statSync(f).mode & 0o777, 0o600)
    assert.throws(() => rc.writeReport(dir, 'r.json', { a: 2 }), /EEXIST/)
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { a: 1 })
    assert.throws(() => rc.writeReport(path.join(dir, 'sub'), 'r.json', {}, [dir]), /outside the source repository/)
  } finally { rmTmp(dir) }
})

test('safeRemoveTemp only removes directories this tool created', () => {
  const foreign = mk('rc-foreign-')
  const own = mk(rc.TEMP_PREFIX)
  const unmarked = mk(rc.TEMP_PREFIX)
  try {
    assert.throws(() => rc.safeRemoveTemp(foreign), /refusing/)
    assert.throws(() => rc.safeRemoveTemp(unmarked), /refusing/, 'right prefix but no marker')
    fs.writeFileSync(path.join(own, rc.TEMP_MARKER), 'x')
    rc.safeRemoveTemp(own)
    assert.ok(!fs.existsSync(own))
    assert.ok(fs.existsSync(foreign) && fs.existsSync(unmarked))
  } finally { rmTmp(foreign); rmTmp(unmarked); rmTmp(own) }
})

// ---- end-to-end against a disposable repository with stub scripts and a stub `claude` ----

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

function fixtureRepo() {
  const root = fs.realpathSync(mk('rc-repo-'))
  git(root, ['init', '-q', '-b', 'main'])
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fake', private: true, scripts: { test: 'node t.mjs', 'test:mod': 'node m.mjs', validate: 'node v.mjs' } }))
  fs.writeFileSync(path.join(root, 't.mjs'), `import fs from 'node:fs'
if (process.env.FAKE_TOUCH) fs.writeFileSync('touched.txt', 'x')
console.log('ℹ pass 2\\nℹ fail ' + (process.env.FAKE_FAIL ? 1 : 0))
process.exit(process.env.FAKE_FAIL ? 1 : 0)\n`)
  fs.writeFileSync(path.join(root, 'm.mjs'), "console.log(' 3 pass\\n 0 fail')\n")
  fs.writeFileSync(path.join(root, 'validate-ok.txt'), FIXTURE)
  fs.writeFileSync(path.join(root, 'v.mjs'), `import fs from 'node:fs'
let out = fs.readFileSync('validate-ok.txt', 'utf8')
if (process.env.FAKE_WARNING) out += '\\n⚠ Found 1 warning:\\n\\n  ❯ surprise: new warning\\n'
console.log(out)\n`)
  git(root, ['add', '.'])
  git(root, ['commit', '-q', '-m', 'init'])
  return root
}

function withEnv(extra, fn) {
  const bin = mk('rc-bin-')
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "9.9.9 (Claude Code)"\n', { mode: 0o755 })
  const saved = { ...process.env }
  Object.assign(process.env, { PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }, extra)
  try { return fn() } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
    rmTmp(bin)
  }
}

function runMain(root, args, extraEnv = {}) {
  const reports = mk('rc-reports-')
  const log = [], err = []
  const code = withEnv(extraEnv, () => rc.main(['--root', root, '--report-dir', reports, ...args], { log: (m) => log.push(m), err: (m) => err.push(m) }))
  const files = fs.readdirSync(reports)
  const report = files.length ? JSON.parse(fs.readFileSync(path.join(reports, files[0]), 'utf8')) : null
  return { code, log: log.join('\n'), err: err.join('\n'), report, files, reports }
}

test('in-place run on a committed tree passes, is labelled in-place and leaves the source untouched', () => {
  const root = fixtureRepo()
  const before = rc.treeDigest(root).overall
  const r = runMain(root, [])
  try {
    assert.equal(r.code, 0, r.log)
    assert.equal(r.report.result, 'PASS')
    assert.equal(r.report.source.label, 'working-tree-in-place')
    assert.equal(r.report.source.cleanClone, false)
    assert.equal(r.report.env.claude, '9.9.9')
    assert.deepEqual(r.report.steps.map((s) => [s.name, s.exit, s.pass]), [['npm test', 0, 2], ['npm run test:mod', 0, 3], ['npm run validate', 0, undefined]])
    assert.equal(r.report.integrity.sourceTreeUnchanged, true)
    assert.equal(rc.treeDigest(root).overall, before)
    assert.match(r.log, /NOT a clean clone/)
    assert.match(r.log, /Not a release-readiness verdict/)
  } finally { rmTmp(root); rmTmp(r.reports) }
})

test('report is written outside the repository, sanitized, and contains no home path or user name', () => {
  const root = fixtureRepo()
  const r = runMain(root, ['--snapshot'])
  try {
    assert.equal(r.files.length, 1)
    const text = JSON.stringify(r.report)
    assert.ok(!text.includes(os.homedir()))
    assert.ok(!text.includes(root))
    assert.ok(!text.includes(os.userInfo().username))
    assert.ok(!fs.readdirSync(root).some((f) => f.startsWith('release-check_')))
  } finally { rmTmp(root); rmTmp(r.reports) }
})

test('snapshot of an uncommitted tree is labelled as such and never as a clean clone', () => {
  const root = fixtureRepo()
  fs.writeFileSync(path.join(root, 'untracked.txt'), 'u')
  const r = runMain(root, ['--snapshot'])
  try {
    assert.equal(r.code, 0, r.log)
    assert.equal(r.report.source.label, 'working-tree-snapshot')
    assert.equal(r.report.source.cleanClone, false)
    assert.equal(r.report.source.dirty, true)
    assert.match(r.report.source.note, /INCLUDING uncommitted/)
    assert.equal(r.report.source.snapshot.skipped, 0)
    assert.equal(r.report.source.snapshot.files, 6)
  } finally { rmTmp(root); rmTmp(r.reports) }
})

test('--ref runs on a clean clone of the committed revision and ignores uncommitted changes', () => {
  const root = fixtureRepo()
  fs.writeFileSync(path.join(root, 'untracked.txt'), 'u')
  const r = runMain(root, ['--ref', 'HEAD'])
  try {
    assert.equal(r.code, 0, r.log)
    assert.equal(r.report.source.label, 'clean-clone')
    assert.equal(r.report.source.cleanClone, true)
    assert.equal(r.report.source.commit, git(root, ['rev-parse', 'HEAD']))
  } finally { rmTmp(root); rmTmp(r.reports) }
})

test('--ref with an unknown revision is refused (exit 2) and writes no report', () => {
  const root = fixtureRepo()
  const r = runMain(root, ['--ref', 'no-such-rev'])
  try {
    assert.equal(r.code, 2)
    assert.equal(r.files.length, 0)
    assert.match(r.err, /does not resolve/)
  } finally { rmTmp(root); rmTmp(r.reports) }
})

test('a failing test step gives exit 1, still writes the report, and keeps a sanitized excerpt', () => {
  const root = fixtureRepo()
  const r = runMain(root, [], { FAKE_FAIL: '1' })
  try {
    assert.equal(r.code, 1)
    assert.equal(r.report.result, 'FAIL')
    assert.equal(r.report.steps[0].exit, 1)
    assert.ok(r.report.steps[0].excerpt.includes('ℹ fail 1'))
  } finally { rmTmp(root); rmTmp(r.reports) }
})

test('an unlisted validator warning fails the run', () => {
  const root = fixtureRepo()
  const r = runMain(root, [], { FAKE_WARNING: '1' })
  try {
    assert.equal(r.code, 1)
    assert.ok(r.report.validate.problems.some((p) => /unlisted warning/.test(p)))
  } finally { rmTmp(root); rmTmp(r.reports) }
})

test('files created in the source tree by a step fail the integrity check; the same step in a snapshot does not touch the source', () => {
  const root = fixtureRepo()
  const inPlace = runMain(root, [], { FAKE_TOUCH: '1' })
  try {
    assert.equal(inPlace.code, 1)
    assert.equal(inPlace.report.integrity.sourceTreeUnchanged, false)
    assert.ok(inPlace.report.integrity.unexpectedChanges.some((c) => /touched\.txt/.test(c)))
    fs.rmSync(path.join(root, 'touched.txt'))
    const snap = runMain(root, ['--snapshot'], { FAKE_TOUCH: '1' })
    try {
      assert.equal(snap.code, 0, snap.log)
      assert.ok(!fs.existsSync(path.join(root, 'touched.txt')))
    } finally { rmTmp(snap.reports) }
  } finally { rmTmp(root); rmTmp(inPlace.reports) }
})

test('a report directory inside the repository is refused (exit 2)', () => {
  const root = fixtureRepo()
  const log = [], err = []
  const code = withEnv({}, () => rc.main(['--root', root, '--report-dir', path.join(root, 'reports')], { log: (m) => log.push(m), err: (m) => err.push(m) }))
  try {
    assert.equal(code, 2)
    assert.match(err.join('\n'), /outside the source repository/)
  } finally { rmTmp(root) }
})

test('the work directory is removed after a snapshot run, and kept with --keep', () => {
  const root = fixtureRepo()
  const count = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(rc.TEMP_PREFIX)).length
  const base = count()
  const a = runMain(root, ['--snapshot'])
  assert.equal(count(), base)
  const b = runMain(root, ['--snapshot', '--keep'])
  try {
    assert.equal(count(), base + 1)
    const kept = /kept work directory: (.+)/.exec(b.log)[1]
    rc.safeRemoveTemp(kept)
    assert.equal(count(), base)
  } finally { rmTmp(root); rmTmp(a.reports); rmTmp(b.reports) }
})

test('vNext Phase 4: the allowed engine calls gained exactly three local reads; writes and command execution are never allowed', () => {
  const before4 = ['$.clock.now', '$.command.register', '$.prompt.fill', '$.prompt.read', '$.session.usage', '$.state.get', '$.state.set', '$.ui.open', '$.ui.resolve', '$.ui.toast']
  const phase5 = ['$.clock.after', '$.clock.every', '$.store.delete', '$.store.get', '$.store.set', '$.ui.panes'], phase6 = ['$.ui.copy']
  assert.deepEqual(rc.ALLOWED_CALLS.filter((c) => !before4.includes(c) && !phase5.includes(c) && !phase6.includes(c)), ['$.command.list', '$.config.list', '$.session.id'])
  for (const c of rc.NEVER_ALLOWED) assert.ok(!rc.ALLOWED_CALLS.includes(c), c)
  assert.ok(rc.NEVER_ALLOWED.includes('$.config.set') && rc.NEVER_ALLOWED.includes('$.command.run'))
})

test('vNext Phase 5: exactly six local calls were added (timers, the pane list, three store operations); no model, network, file, process or store listing', () => {
  const before5 = ['$.clock.now', '$.command.list', '$.command.register', '$.config.list', '$.prompt.fill', '$.prompt.read', '$.session.id', '$.session.usage', '$.state.get', '$.state.set', '$.ui.open', '$.ui.resolve', '$.ui.toast']
  assert.deepEqual(rc.ALLOWED_CALLS.filter((c) => !before5.includes(c) && c !== '$.ui.copy'), ['$.clock.after', '$.clock.every', '$.store.delete', '$.store.get', '$.store.set', '$.ui.panes'])
  for (const c of ['$.config.set', '$.command.run', '$.prompt.submit', '$.model.complete', '$.http.fetch', '$.fs.read', '$.fs.write', '$.process.spawn', '$.process.run', '$.store.keys', '$.clock.sleep']) {
    assert.ok(rc.NEVER_ALLOWED.includes(c), `${c} is never allowed`); assert.ok(!rc.ALLOWED_CALLS.includes(c), c)
  }
  assert.ok(!rc.ALLOWED_CALLS.some((c) => /^\$\.(model|http|fs|process|agent|tool)\./.test(c)))
})

test('vNext Phase 6: exactly one local call was added ($.ui.copy, the export to the clipboard); files, processes and the network stay out', () => {
  const before6 = ['$.clock.after', '$.clock.every', '$.clock.now', '$.command.list', '$.command.register', '$.config.list', '$.prompt.fill', '$.prompt.read', '$.session.id', '$.session.usage', '$.state.get', '$.state.set', '$.store.delete', '$.store.get', '$.store.set', '$.ui.open', '$.ui.panes', '$.ui.resolve', '$.ui.toast']
  assert.deepEqual(rc.ALLOWED_CALLS.filter((c) => !before6.includes(c)), ['$.ui.copy'])
  assert.deepEqual(before6.filter((c) => !rc.ALLOWED_CALLS.includes(c)), [])
  for (const c of ['$.fs.write', '$.fs.read', '$.process.spawn', '$.process.run', '$.http.fetch', '$.store.keys', '$.config.set', '$.command.run']) assert.ok(rc.NEVER_ALLOWED.includes(c) && !rc.ALLOWED_CALLS.includes(c), c)
})

test('vNext Phase 5: the validator call list is split on top-level commas only (a call made "via" several functions is one call)', () => {
  assert.deepEqual(rc.splitCalls('$.clock.after (via startSaving), $.clock.every (via ensureClock, startSaving), $.clock.now, $.store.get (via readHistoryDoc)'),
    ['$.clock.after', '$.clock.every', '$.clock.now', '$.store.get'])
  assert.deepEqual(rc.splitCalls('$.a.b'), ['$.a.b']); assert.deepEqual(rc.splitCalls(''), [])
  assert.deepEqual(rc.splitCalls('$.model.complete (via x, y), $.ui.toast'), ['$.model.complete', '$.ui.toast'], 'a forbidden call behind several callers is still seen')
})

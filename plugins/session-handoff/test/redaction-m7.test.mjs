// M7-03 regression: labelled credential names the earlier keyword list missed, in several contexts; benign text untouched; end-to-end surfaces clean.
// Synthetic values only, generated at run time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { redactText } from '../lib/redact.mjs'
import { sandbox, sampleRepo, gitIn, run, cleanup, syntheticSecrets, scanSurfaces } from './helpers.mjs'

const S = syntheticSecrets(21); const V = S.password + S.apikey.slice(0, 6)        // 24 characters, no spaces
const SPACED = `${S.password.slice(0, 7)} ${S.password2.slice(0, 7)} ${S.password3.slice(0, 7)}`
const R = (x) => redactText(x).text
const LABELS = ['passphrase', 'pass_phrase', 'AccountKey', 'account_key', 'SharedAccessSignature', 'signing_key', 'encryption_key', 'master_key', 'ssh_key', 'db_pass', 'DB_PASS', 'ADMIN-PASS', 'pass', 'pw', 'otp', 'session_id', 'sessionid', 'session_key', 'connection_string', 'ConnectionString']
const hides = (text, secret, label) => { const out = R(text); assert.ok(!out.includes(secret), `${label}: value survived in ${JSON.stringify(text.replace(secret, '<V>'))}`); return out }

test('M7-03: each missing label hides its value and keeps the label, unquoted, quoted, JSON-like, shell and flag forms', () => {
  for (const l of LABELS) {
    for (const [ctx, text] of [['name=value', `${l}=${V}`], ['name: value', `${l}: ${V}`], ['double quoted', `${l}="${V}"`], ['single quoted', `${l}='${V}'`], ['JSON-like', `{"${l}": "${V}", "other": "keep"}`], ['shell export', `export ${l}=${V}`], ['CLI flag', `--${l}=${V}`], ['in a sentence', `set ${l}=${V} then retry`]]) {
      const out = hides(text, V, `${l} / ${ctx}`); assert.ok(out.toLowerCase().includes(l.toLowerCase()), `${l} / ${ctx}: label kept`)
    }
  }
})
test('M7-03: quoted values containing spaces are hidden (passphrases are often sentences)', () => {
  for (const l of ['passphrase', 'password', 'secret', 'token', 'AccountKey']) for (const q of ['"', "'"]) { const out = hides(`${l}: ${q}${SPACED}${q}`, S.password.slice(0, 7), l); for (const part of SPACED.split(' ')) assert.ok(!out.includes(part)) }
  hides(`{"passphrase": "${SPACED}"}`, S.password2.slice(0, 7), 'JSON passphrase')
})
test('M7-03: cloud and web forms: Azure keys and connection strings, signed URLs, cookies', () => {
  const key = S.apikey + S.apikey.slice(0, 8) + '=='
  assert.equal(R(`DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=${key};EndpointSuffix=core.windows.net`), 'DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=[REDACTED];EndpointSuffix=core.windows.net')
  hides(`connection_string=Server=db.invalid;User Id=app;Pw=${V};Encrypt=true`, V, 'connection string, unlabelled inner password'); hides(`ConnectionString: "Server=db.invalid;Database=x;Password=${V}"`, V, 'quoted connection string')
  assert.equal(R(`GET https://store.invalid/c/b?sv=2020-08-04&sig=${V}%2Bx&se=2030-01-01`), 'GET https://store.invalid/c/b?sv=2020-08-04&sig=[REDACTED]&se=2030-01-01')
  hides(`https://s3.invalid/b/k?X-Amz-Algorithm=AWS4&X-Amz-Credential=${S.aws}%2Fs3&X-Amz-Signature=${V}`, V, 'pre-signed URL'); hides(`Server=db;Password=${V};`, V, 'DSN Password=')
  assert.equal(R(`Cookie: sid=${V}; theme=dark`), 'Cookie: [REDACTED]'); assert.equal(R(`set-cookie: session=${V}; HttpOnly; Secure`), 'set-cookie: [REDACTED]')
})
test('M7-03: multiline contexts: several labelled lines, YAML block scalars, neighbours untouched', () => {
  const doc = [`name: service`, `passphrase: ${V}`, `note: not a secret`, `signing_key = ${V}`, `connection_string=Server=x;Password=${V}`, `next: step`].join('\n')
  const out = hides(doc, V, 'multiline'); for (const keep of ['name: service', 'note: not a secret', 'next: step']) assert.ok(out.includes(keep), keep)
  const yaml = `deploy:\n  passphrase: |\n    ${SPACED}\n    second line ${V}\n  after: kept\n`; const y = R(yaml)
  for (const part of [...SPACED.split(' '), V]) assert.ok(!y.includes(part)); assert.ok(y.includes('after: kept') && y.includes('passphrase: |'))
})
test('M7-03: benign text, locations and identifiers are not redacted', () => {
  for (const t of ['the password reset flow works', 'compass=northwest bypass=something passed=1000000 pass=140 fail=0', 'hotpot=cheese-fondue', 'token count: 5', 'session started at 10:30', 'ssh_key_path=/home/me/.ssh/id_ed25519', 'signing_key_name=release-signing-2024', 'password_file=/run/secrets/db_password', 'token_url=https://auth.example.invalid/oauth/token',
    'passphrase_version=2024-10-01', 'Pass 12 of 14 checks', 'the pw field is required', 'cookie policy accepted', 'pass: 120 fail: 0', 'See docs/secret-management.md for the process', 'sessionStorage keeps things']) assert.equal(R(t), t, t)
})
test('M7-03: re-running the redaction does not change the result or double count', () => {
  const t = `a: 1\npassphrase: ${V}\nCookie: ${V}\nconnection_string=Server=x;Password=${V}\n?sig=${V}`; const once = redactText(t); const twice = redactText(once.text)
  assert.equal(twice.text, once.text); assert.equal(twice.count, 0); assert.ok(once.count >= 4)
})
test('M7-03 documented limits: forms that are still NOT recognised (this test pins them; update the README if one is added)', () => {
  const unsupported = [`--passphrase ${V}`, `pin: ${V.slice(0, 6)}`, `key=${V}`, `auth=${V}`, `session=${V}`, `salt=${V}`, `my password is ${V} for staging`, `the key is ${V}`]
  for (const t of unsupported) assert.ok(R(t).includes(V.slice(0, 6)), `now covered, update the documentation: ${t.replace(V, '<V>')}`)
})
test('M7-03 end to end: no value in the stored handoff, create/resume/snapshot output, warnings or errors', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = sampleRepo(sb)
  const notes = [`task: rotate credentials`, `status: passphrase=${V} was used`, `progress: AccountKey=${V}==`, `decision: keep signing_key: "${SPACED}" out | because connection_string=Server=x;Password=${V}`, `next: curl -H 'Cookie: sid=${V}' https://x.invalid/?sig=${V}`, `note: DB_PASS=${V}`, `this line has no colon but mentions passphrase=${V}`].join('\n') + '\n'
  const needles = [V, ...SPACED.split(' ')].map((needle, i) => ({ label: 'v' + i, needle }))
  const made = run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: notes }); assert.equal(made.code, 0)
  const bad = run(sb, ['create', '--notes', '-', '--cwd', repo], { input: `status: passphrase=${V}\n` })        // missing task: an error message that quotes input
  const surfaces = { file: readFileSync(JSON.parse(made.stdout).file, 'utf8'), create: made.stdout + made.stderr, error: bad.stdout + bad.stderr, resume: run(sb, ['resume', '--cwd', repo]).stdout, snapshot: run(sb, ['snapshot', '--cwd', repo, '--json']).stdout }
  assert.deepEqual(scanSurfaces(surfaces, needles).filter((f) => f.check.startsWith('exact')), [])
})

test('M7-13: redaction stays fast on long runs of name characters (it was quadratic: 160,000 "a-a-…" characters took 48 s)', () => {
  // 40,000 characters took 3 s with the quadratic patterns (6 s once the M7-03 patterns were added) and about 0.05 s now; the bound leaves ~30x headroom.
  // Release readiness (WS4): measured as this process's own CPU time (process.cpuUsage), not wall-clock time, with the same 1,500 ms bound. The
  // property guarded is the algorithm's cost; wall-clock time also counts the time other test processes hold the CPU (the parallel suite pushed one
  // run to 2,050 ms). Checked against the quadratic redact.mjs of f47ab25: 1,723-3,154 ms of CPU on these inputs (still fails); now 42-222 ms.
  for (const [label, text] of [['hyphens', 'a-'.repeat(20_000)], ['dots', 'ab.'.repeat(13_300)], ['underscores', 'x_'.repeat(20_000)], ['near-miss labels', 'pass-'.repeat(8_000) + '='], ['url-scheme-like', 'a+'.repeat(20_000)], ['quotes and labels', 'token="x" '.repeat(4_000)]]) {
    const c0 = process.cpuUsage(); redactText(text); const c = process.cpuUsage(c0); const ms = (c.user + c.system) / 1000
    assert.ok(ms < 1500, `${label}: ${Math.round(ms)} ms of CPU for ${text.length} characters`)
  }
})

test('M7-13: label length is bounded at 64 characters either side of the keyword (documented limit, pinned)', () => {
  assert.equal(R(`${'a'.repeat(50)}_password=${V}`), `${'a'.repeat(50)}_password=[REDACTED]`)
  assert.ok(R(`${'a'.repeat(100)}_password=${V}`).includes(V), 'a name with more than 64 characters before the keyword is not recognised')
  assert.ok(!R(`password${'x'.repeat(40)}=${V}`).includes(V))
})

test('M7-13 end to end: a repository with a 60,000-character hyphenated commit subject does not stall create, resume or snapshot', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb)); const repo = sampleRepo(sb)
  gitIn(sb.env, repo, 'add', 'src/math.js'); gitIn(sb.env, repo, 'commit', '-qm', 'a-'.repeat(30_000))
  const t0 = Date.now(); const made = run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: 'task: hostile subject\n' }); const r = run(sb, ['resume', '--cwd', repo]); const s = run(sb, ['snapshot', '--cwd', repo])
  assert.equal(made.code, 0); assert.equal(r.code, 0); assert.equal(s.code, 0); assert.ok(Date.now() - t0 < 15_000, `took ${Date.now() - t0} ms`)
})

// M7 audit: privacy and retention of Session Handoff, redaction coverage on a synthetic corpus, and offline guessing of the identity digest.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { sandbox, sampleRepo, gitIn, write, run, cleanup, syntheticSecrets } from '../../plugins/session-handoff/test/helpers.mjs'
import { redactText } from '../../plugins/session-handoff/lib/redact.mjs'
// M6's digest (removed in M7 by decision, kept here only to reproduce the guessing demonstration):
const identityDigest = (raw) => (redactText(raw).text === raw ? undefined : createHash('sha256').update(raw).digest('hex').slice(0, 8))

// ---------------- A. what a stored handoff contains ----------------
{
  const sb = sandbox(); const home = join(sb.base, 'home', 'alice'); mkdirSync(home, { recursive: true })
  const repo = join(home, 'payments-service'); mkdirSync(repo); gitIn(sb.env, repo, 'init', '-q'); write(repo, 'src/a.js', 'x\n'); gitIn(sb.env, repo, 'add', '.'); gitIn(sb.env, repo, 'commit', '-qm', 'fix: customer jane.doe@example.invalid refund bug')
  gitIn(sb.env, repo, 'remote', 'add', 'origin', 'https://git.example.invalid/org/payments-service.git'); write(repo, 'src/a.js', 'y\n'); write(repo, 'notes/private-customer-list.csv', 'a,b\n'); write(repo, '.env', 'K=V\n')
  const made = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', repo, '--json'], { input: 'task: audit\nnote: free text from the session\n' }).stdout); const md = readFileSync(made.file, 'utf8')
  const has = (label, re) => console.log(`  ${re.test(md) ? 'STORED    ' : 'not stored'}  ${label}`)
  console.log('A. WHAT A STORED HANDOFF CONTAINS (synthetic repo under a fake home /home/alice):')
  has('absolute repository path (includes the OS user name)', /home\/alice\/payments-service/); has('repository and branch name', /payments-service[^\n]*main|Branch \| `main`/)
  has('full HEAD commit id', /[0-9a-f]{40}/); has('last 5 commit subjects (author-written text, may contain names/emails)', /customer jane\.doe@example\.invalid refund bug/); has('git remote URLs', /git\.example\.invalid/)
  has('names of changed files (incl. sensitive-looking ones)', /private-customer-list\.csv/); has('contents of changed files', /\ny\n|^y$/m); has('the model-written notes', /free text from the session/)
  has('environment variables / OS user name outside paths', /\balice\b(?!\/)/); has('machine hostname', new RegExp(process.env.HOSTNAME || '@@@'))
  console.log('  commit-subject email survives redaction (no PII pattern in the redactor):', /jane\.doe@example\.invalid/.test(md))
  console.log('  size', md.length, 'bytes; file mode', (statSync(made.file).mode & 0o777).toString(8)); cleanup(sb)
}
// ---------------- B. retention and permissions ----------------
{
  const sb = sandbox(); const repo = sampleRepo(sb); const deep = join(sb.base, 'a', 'b', 'c')
  for (let i = 0; i < 25; i++) run(sb, ['create', '--notes', '-', '--cwd', repo], { input: `task: n${i}\n`, extraEnv: { SESSION_HANDOFF_DIR: deep } })
  const left = readdirSync(deep); const modes = ['a', 'a/b', 'a/b/c'].map((d) => `${d}=${(statSync(join(sb.base, d)).mode & 0o777).toString(8)}`)
  console.log('\nB. RETENTION: 25 creates with the default keep ->', left.length, 'files remain (count-based only; no age-based expiry; deleted files are unlinked, not wiped)'); console.log('   directories created on the way (umask', (process.umask(0o022) && 0).toString(8) || '', '):', modes.join(' '), '| files', [...new Set(left.map((f) => (statSync(join(deep, f)).mode & 0o777).toString(8)))].join(','))
  cleanup(sb)
}
// ---------------- C. redaction coverage ----------------
{
  const S = syntheticSecrets(11); const R = (s) => redactText(s).text
  const rnd = (n, a = 'abcdef0123456789') => Array.from({ length: n }, (_, i) => a[(i * 7 + 3 * n + i * i) % a.length]).join('')
  const AZ1 = rnd(44, 'ABCDEFGHIJKLmnopqrstuvwxyz0123456789+/'), AZ2 = rnd(40, 'ABCDEFghijkl0123456789+/')
  const corpus = [
    // [group, label, text, must-hide-substring]  group L = labelled/format-based (should be caught), U = unlabelled/prose (documented limit)
    ['L', 'GitHub token', `use ${S.github} now`, S.github], ['L', 'AWS access key id', `key ${S.aws}`, S.aws], ['L', 'Stripe live key', `${S.stripe}`, S.stripe], ['L', 'Slack token', `${S.slack}`, S.slack], ['L', 'Anthropic key', `${S.anthropic}`, S.anthropic],
    ['L', 'JWT', `${S.jwt}`, S.jwt], ['L', 'PEM private key block', S.pem, S.pemBody], ['L', 'password= assignment', `DB_PASSWORD=${S.password}`, S.password], ['L', 'api_key: value', `api_key: ${S.apikey}`, S.apikey],
    ['L', 'Bearer header', `Authorization: Bearer ${S.bearer}`, S.bearer], ['L', 'URL with credentials', `postgres://app:${S.urlPass}@db.example.invalid/x`, S.urlPass], ['L', 'JSON "secret" field', `{"client_secret": "${S.password2}"}`, S.password2],
    ['L', 'export TOKEN=', `export GITHUB_TOKEN=${S.password3}`, S.password3],
    ['L', 'Azure storage AccountKey=', `DefaultEndpointsProtocol=https;AccountName=x;AccountKey=${AZ1}==`, AZ1], ['L', 'Azure SharedAccessKey=', `Endpoint=sb://x.example.invalid/;SharedAccessKeyName=k;SharedAccessKey=${AZ2}=`, AZ2],
    ['U', 'bare 40-hex string in prose', `the deploy secret is ${rnd(40)} apparently`, rnd(40)], ['U', 'bare 32-hex (API key shape)', `key: ${rnd(32)}`, null], ['U', 'password stated in prose', 'my password is Tr0ub4dor&3 for the staging box', 'Tr0ub4dor&3'], ['U', 'UUID used as a token', 'token id 3f2b8c1e-7a44-4d0e-9c1a-5b6e2f9d0a11', '3f2b8c1e-7a44-4d0e-9c1a-5b6e2f9d0a11'],
    ['U', 'AWS secret access key (40 chars, unlabelled)', `${rnd(40, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/+')}`, null], ['U', 'email address', 'contact jane.doe@example.invalid', 'jane.doe@example.invalid'], ['U', 'IPv4 address of an internal host', 'ssh to 10.12.34.56', '10.12.34.56'],
    ['U', 'payment card number', 'card 4111 1111 1111 1111', '4111 1111 1111 1111'], ['U', 'Twilio-style SK key', `SK${rnd(32)}`, null], ['U', 'SendGrid key', `SG.${rnd(22, 'abcdefghijklmnopqrstuvwxyzABCDEF0123456789_-')}.${rnd(43, 'abcdefghijklmnopqrstuvwxyzABCDEF0123456789_-')}`, null],
    ['U', 'Basic auth header (short)', 'Authorization: Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
  ]
  let caughtL = 0, nL = 0, caughtU = 0, nU = 0; const survivors = []
  for (const [g, label, text, needle] of corpus) { const out = R(text); const hidden = needle === null ? out !== text : !out.includes(needle); if (g === 'L') { nL++; caughtL += hidden } else { nU++; caughtU += hidden; if (!hidden) survivors.push(label) } if (g === 'L' && !hidden) survivors.push('(LABELLED, unexpected) ' + label) }
  console.log(`\nC. REDACTION COVERAGE on a synthetic corpus: labelled/format-based ${caughtL}/${nL} hidden; unlabelled/prose-style ${caughtU}/${nU} hidden`)
  console.log('   survivors (not recognised):'); for (const s of survivors) console.log('     -', s)
}
// ---------------- C2. labelled credential names the keyword list does not cover ----------------
{
  const V = 'Zq8Lm2Xv9TrKd4Wb7NcHs3Yf'; const labels = ['password', 'passwd', 'pwd', 'secret', 'client_secret', 'token', 'access_token', 'auth_token', 'api_key', 'apikey', 'x-api-key', 'access_key', 'private_key', 'credential', 'passphrase', 'pass', 'pw', 'AccountKey', 'SharedAccessKey', 'SharedAccessSignature', 'sig', 'signature', 'connection_string', 'ConnectionString', 'cookie', 'session', 'sessionid', 'Set-Cookie', 'jwt', 'bearer', 'authorization', 'signing_key', 'encryption_key', 'master_key', 'db_pass', 'DB_PASS', 'otp', 'pin']
  const missed = labels.filter((l) => [`${l}=${V}`, `${l}: ${V}`].some((f) => redactText(f).text.includes(V)))
  console.log(`\nC2. LABELLED credential names (name=value or name: value) tried: ${labels.length}; value left in clear for ${missed.length}:`); console.log('   ' + missed.join('  '))
}
// ---------------- D. identity digest: offline guessing ----------------
{
  const digest = (raw) => createHash('sha256').update(raw).digest('hex').slice(0, 8)
  const words = ['hunter2', 'password', 'letmein', 'qwerty123', 'Summer2024', 'admin123', 'welcome1', 'Passw0rd!']
  const targets = ['rotate-password=hunter2', 'fix/api_key=letmein', 'wip-token=Summer2024']          // branch names the redactor ALTERS (keyword=value), so a digest is stored
  console.log('\nD. M6 IDENTITY DIGEST, REMOVED IN M7 (reproduced locally; 8 hex = 32 bits, was stored only when redaction altered a branch/path):')
  const list = Array.from({ length: 200000 }, (_, i) => 'cand' + i).concat(words)                      // a 200k-entry guess list standing in for a password list
  for (const t of targets) { const d = identityDigest(t); const prefix = t.slice(0, t.indexOf('=') + 1); const t0 = performance.now(); const hits = list.filter((w) => digest(prefix + w) === d); console.log(`   altered=${redactText(t).text !== t}  digest ${d}  -> ${list.length} guesses in ${(performance.now() - t0).toFixed(0)} ms found ${hits.length} candidate(s): ${JSON.stringify(hits)}`) }
  const t0 = performance.now(); let n = 0; for (; n < 300000; n++) digest('x' + n); const rate = n / ((performance.now() - t0) / 1000)
  console.log(`   hash rate on this machine ~${(rate / 1e6).toFixed(2)} M/s single-thread; the 32-bit space is exhausted in ~${(2 ** 32 / rate / 60).toFixed(0)} min, so a guess list of any size is testable; with a 10M-entry list about ${(1e7 / 2 ** 32 * 100).toFixed(2)}% of WRONG candidates also match (a hit is strong evidence for a short list, weak for a huge one)`)
  const hi = 'rotate-' + 'sk_live_' + 'a1B2c3D4e5F6g7H8i9J0k1L2'; console.log(`   high-entropy secret in a name (24 random chars, ~143 bits): guessing infeasible; the digest leaks only 32 bits of it`)
}

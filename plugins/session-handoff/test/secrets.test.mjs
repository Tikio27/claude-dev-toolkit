// M6 Tier A: secrets regression. Synthetic credentials only, generated at run time; none is real. A failure reports the
// surface and the kind of check, never a value. Raw artifacts live in a private temp sandbox and are deleted by the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox, gitIn, write, run, cleanup, syntheticSecrets, secretNeedles, scanSurfaces, FORMAT_CHECKS } from './helpers.mjs';

const S = syntheticSecrets(7);
const NEEDLES = secretNeedles(S);
const bodyOf = (v) => v.replace(/^-----BEGIN[^\n]*\n|\n-----END[^\n]*$/g, '');

function notesWithSecrets() {
  return [
    `task: Rotate credentials; the old token ${S.github} must not be recorded`,
    `status: done with key ${S.aws} and ${S.stripe}`,
    `progress: used ${S.slack} while testing`,
    `decision: keep ${S.anthropic} out of the repo | because ${S.openai} leaked once`,
    `question: is ${S.jwt} still valid?`,
    `blocker: DB_PASSWORD=${S.password}`,
    `approval: approve Authorization: Bearer ${S.bearer}`,
    `next: set API_KEY=${S.apikey}`,
    `next: call https://deploy:${S.urlPass}@git.example.invalid/r.git`,
    `validation: curl -H "x" https://user:${S.urlPass2}@h.example.invalid | failed | saw ${S.aws2}`,
    `note: ${S.npm} and ${S.gitlab} and ${S.github3}`,
    `note: -----BEGIN RSA PRIVATE KEY-----`,
    `  ${S.pemBody}`,
    `  -----END RSA PRIVATE KEY-----`,
  ].join('\n') + '\n';
}

function secretRepo(sb) {
  const dir = join(sb.base, 'secret-app'); mkdirSync(dir);
  gitIn(sb.env, dir, 'init', '-q');
  write(dir, 'src/app.js', 'export const ok = 1;\n'); write(dir, '.env', 'PLAIN=1\n');
  gitIn(sb.env, dir, 'add', '.');
  gitIn(sb.env, dir, 'commit', '-qm', `fix: rotate ${S.github2} in the deploy script`);
  gitIn(sb.env, dir, 'checkout', '-q', '-b', `rotate-${S.stripe2}`);
  gitIn(sb.env, dir, 'remote', 'add', 'origin', `https://deploy:${S.urlPass}@git.example.invalid/r.git`);
  write(dir, '.env', `API_SECRET=${S.password2}\nTOKEN=${S.github}\n`);                         // sensitive path: never read
  write(dir, 'src/app.js', `export const key = '${S.aws}'; // ${S.password3}\n`);                // file content: never stored
  write(dir, `config-${S.slack}.txt`, 'x\n');                                                    // a secret-shaped FILE NAME
  return dir;
}

test('S1 every surface of create, resume, snapshot, list and dry-run is free of the synthetic values and of secret-shaped text', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = secretRepo(sb);
  const made = run(sb, ['create', '--notes', '-', '--cwd', dir], { input: notesWithSecrets() });
  const madeJson = run(sb, ['create', '--notes', '-', '--cwd', dir, '--json'], { input: notesWithSecrets() });
  assert.equal(made.code, 0); assert.equal(madeJson.code, 0);
  const file = JSON.parse(madeJson.stdout).file;
  const surfaces = {
    'handoff-file': readFileSync(file, 'utf8'),
    'create-stdout': made.stdout, 'create-stderr': made.stderr, 'create-json': madeJson.stdout, 'create-json-stderr': madeJson.stderr,
    'dry-run': run(sb, ['create', '--notes', '-', '--cwd', dir, '--dry-run'], { input: notesWithSecrets() }).stdout,
    'resume-stdout': run(sb, ['resume', '--cwd', dir]).stdout, 'resume-stderr': run(sb, ['resume', '--cwd', dir]).stderr,
    'resume-json': run(sb, ['resume', '--cwd', dir, '--json']).stdout,
    'snapshot': run(sb, ['snapshot', '--cwd', dir]).stdout, 'snapshot-json': run(sb, ['snapshot', '--cwd', dir, '--json']).stdout,
    'list': run(sb, ['list', '--cwd', dir]).stdout,
  };
  const findings = scanSurfaces(surfaces, NEEDLES);
  assert.deepEqual(findings, [], `secret findings (surface and check only): ${JSON.stringify(findings)}`);
  assert.ok(surfaces['handoff-file'].includes('[REDACTED]'), 'redaction really happened');
  assert.ok(!bodyOf(S.pem).split('\n').some((l) => l && surfaces['handoff-file'].includes(l)), 'private key body absent');
});

test('S2 error messages never echo a secret: malformed notes, missing task, bad arguments, unreadable notes file', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = secretRepo(sb);
  const cases = [
    ['bad line', ['create', '--notes', '-', '--cwd', dir], `task: ok\nthis line has no colon ${S.github}\n`],
    ['missing task', ['create', '--notes', '-', '--cwd', dir], `status: ${S.aws} ${S.stripe}\n`],
    ['unknown key', ['create', '--notes', '-', '--cwd', dir], `task: ok\n${S.slack}: value\n`],
    ['bad json', ['create', '--notes', '-', '--cwd', dir], `{"task": "${S.jwt}",\n`],
    ['bad flag', ['create', `--api_key=${S.apikey}`, '--cwd', dir], ''],
    ['unknown command', [`token=${S.password}`, '--cwd', dir], ''],
    ['unreadable file', ['create', '--notes', join(sb.base, `missing-${S.openai}.txt`), '--cwd', dir], ''],
    ['resume --file missing', ['resume', '--file', join(sb.base, `nope-${S.anthropic}.md`), '--cwd', dir], ''],
  ];
  for (const [label, args, input] of cases) {
    const r = run(sb, args, { input });
    const findings = scanSurfaces({ [`${label}:stdout`]: r.stdout, [`${label}:stderr`]: r.stderr }, NEEDLES);
    assert.deepEqual(findings, [], `${label}: ${JSON.stringify(findings)}`);
  }
});

test('S3 the machine trailer and the stored file hold no secret (branch names, paths, remotes, commit subjects included)', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = secretRepo(sb);
  const file = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', dir, '--json'], { input: 'task: t\n' }).stdout).file;
  const text = readFileSync(file, 'utf8');
  const trailer = text.slice(text.lastIndexOf('<!-- session-handoff:meta'));
  assert.deepEqual(scanSurfaces({ trailer, file: text }, NEEDLES), []);
});

test('S4 sensitive paths: contents are never read, and a modified .env changes the fingerprint without exposing a value', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = secretRepo(sb);
  const first = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', dir, '--json'], { input: 'task: t\n' }).stdout);
  const md = readFileSync(first.file, 'utf8');
  assert.match(md, /\.env[^\n]*sensitive, contents not inspected/);
  writeFileSync(join(dir, '.env'), `API_SECRET=${S.password}\n`);
  const r = run(sb, ['resume', '--cwd', dir, '--json']);
  assert.equal(JSON.parse(r.stdout).verdict, 'DRIFTED');
  assert.deepEqual(scanSurfaces({ resume: r.stdout, stderr: r.stderr }, NEEDLES), []);
});

test('S5 documented limit: an unlabelled secret written in free prose is not recognised (the skill rule "refer to credentials by name" is the control)', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = secretRepo(sb);
  const bare = 'q7' + S.apikey + 'Zx';                                                          // no keyword, no known format
  const r = run(sb, ['create', '--notes', '-', '--cwd', dir, '--json'], { input: `task: t\nnote: the value is ${bare} apparently\n` });
  const survived = readFileSync(JSON.parse(r.stdout).file, 'utf8').includes(bare);
  assert.equal(survived, true, 'if redaction ever starts catching this, update README and this test');
});

test('S6 the independent format checks themselves detect each shape (the scanner would catch a leak)', () => {
  const samples = { 'github-token': S.github, 'github-pat': S.github3, 'aws-key': S.aws, 'stripe-key': S.stripe, 'slack-token': S.slack, 'anthropic-key': S.anthropic,
    'openai-key': S.openai, 'jwt': S.jwt, 'private-key-body': S.pem, 'npm-token': S.npm, 'gitlab-token': S.gitlab, 'url-credentials': `https://u:${S.urlPass}@h.example.invalid/` };
  for (const [label] of FORMAT_CHECKS) {
    const hit = scanSurfaces({ sample: samples[label] }, []).some((f) => f.check === `format:${label}`);
    assert.ok(hit, `format check ${label} fires on its own sample`);
  }
});

test('S7 (Option C): a secret-shaped branch name is stored redacted with no digest; an unchanged branch is UNVERIFIED (DRIFTED, never CURRENT); switching to an ordinary branch is STALE', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = secretRepo(sb);
  const made = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', dir, '--json'], { input: 'task: t\n' }).stdout);
  assert.deepEqual(scanSurfaces({ name: made.file }, NEEDLES), [])
  const text = readFileSync(made.file, 'utf8'); assert.ok(!/branchId|rootId/.test(text), 'no identity digest is stored')
  const same = JSON.parse(run(sb, ['resume', '--cwd', dir, '--json']).stdout)
  assert.equal(same.verdict, 'DRIFTED'); assert.equal(same.unverified, true); assert.ok(same.checks.some((c) => c.id === 'branch' && /UNVERIFIED/.test(c.message)))
  assert.match(same.advice, /could not be verified/); assert.deepEqual(scanSurfaces({ resume: JSON.stringify(same) }, NEEDLES), [])
  gitIn(sb.env, dir, 'checkout', '-q', 'main')
  const r = JSON.parse(run(sb, ['resume', '--cwd', dir, '--json']).stdout); assert.equal(r.verdict, 'STALE'); assert.deepEqual(scanSurfaces({ checks: JSON.stringify(r.checks) }, NEEDLES), [])
});

test('S8 (Option C): two different secret-shaped branch names that redact alike are never reported as the same: UNVERIFIED, not CURRENT and not a confident STALE', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = join(sb.base, 'twin-app'); mkdirSync(dir);
  gitIn(sb.env, dir, 'init', '-q'); write(dir, 'a.txt', '1\n'); gitIn(sb.env, dir, 'add', '.'); gitIn(sb.env, dir, 'commit', '-qm', 'one');
  const A = `rotate-${S.stripe}`, B = `rotate-${S.stripe2}`;                                 // different secrets, identical redacted form
  gitIn(sb.env, dir, 'checkout', '-q', '-b', A); gitIn(sb.env, dir, 'branch', B);
  const made = JSON.parse(run(sb, ['create', '--notes', '-', '--cwd', dir, '--json'], { input: 'task: t\n' }).stdout);
  gitIn(sb.env, dir, 'checkout', '-q', B);                                                 // same commit, same (clean) tree, different branch
  const r = JSON.parse(run(sb, ['resume', '--cwd', dir, '--json']).stdout);
  assert.notEqual(r.verdict, 'CURRENT', 'a branch change must not be hidden by redaction'); assert.equal(r.verdict, 'DRIFTED'); assert.equal(r.unverified, true)
  const text = readFileSync(made.file, 'utf8');
  assert.deepEqual(scanSurfaces({ file: text, resume: JSON.stringify(r), name: made.file }, NEEDLES), []);
  assert.ok(!/branchId|rootId/.test(text));
});

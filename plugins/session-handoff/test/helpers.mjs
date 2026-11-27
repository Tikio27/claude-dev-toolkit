import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync, statSync, realpathSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'handoff.mjs');

// Isolated environment: no user/system git config, private HOME and state dir.
export function sandbox() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-test-')));
  const home = join(base, 'home');
  mkdirSync(home);
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: join(base, 'state'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
  return { base, env };
}

export function gitIn(env, cwd, ...args) {
  return execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd, env, encoding: 'utf8' }).trim();
}

export function write(dir, rel, content) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

// A small project with committed history, then staged, unstaged, untracked
// and secret-bearing uncommitted changes.
export function sampleRepo(sb, name = 'sample-app') {
  const dir = join(sb.base, name);
  mkdirSync(dir);
  gitIn(sb.env, dir, 'init', '-q');
  write(dir, 'package.json', '{"name":"sample-app","scripts":{"test":"node --test"}}\n');
  write(dir, 'src/math.js', 'export const add = (a, b) => a + b;\n');
  write(dir, '.gitignore', 'node_modules/\n');
  gitIn(sb.env, dir, 'add', '.');
  gitIn(sb.env, dir, 'commit', '-qm', 'initial commit');
  write(dir, 'src/math.js', 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n');
  gitIn(sb.env, dir, 'add', 'src/math.js');
  write(dir, 'src/math.js', 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\nexport const mul = (a, b) => a * b;\n');
  write(dir, 'src/new-feature.js', 'export const feature = true;\n');
  write(dir, '.env', 'DATABASE_PASSWORD=hunter2-super-secret\nSTRIPE_KEY=sk_live_abcdefghijklmnop1234\n');
  return dir;
}

export function run(sb, args, { input, cwd, extraEnv = {} } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: cwd ?? sb.base, env: { ...sb.env, SESSION_HANDOFF_DIR: join(sb.base, 'handoffs'), ...extraEnv }, input, encoding: 'utf8',
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Byte-level fingerprint of a repository: every file in the working tree and
// in .git (including the index), so "unchanged" means unchanged.
export function treeDigest(dir) {
  const h = createHash('sha256');
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else h.update(relative(dir, p)).update('\0').update(readFileSync(p)).update(String(st.mtimeMs)).update('\0');
    }
  };
  walk(dir);
  return h.digest('hex');
}

export const SAMPLE_NOTES = {
  task: 'Add subtraction and multiplication helpers to src/math.js and a feature flag module.',
  status: 'sub() done and staged; mul() written but untested; feature flag stubbed.',
  progress: ['Implemented sub()', 'Drafted mul()'],
  decisions: [{ decision: 'Keep helpers as pure arrow functions', rationale: 'Matches existing add()' }],
  open_questions: ['Should mul() handle BigInt?'],
  blockers: [],
  pending_approvals: ['User to approve exposing the feature flag publicly'],
  next_steps: ['Write tests for mul()', 'Wire feature flag into the entry point'],
  validation: [
    { command: 'node --test', result: '3 passed, 0 failed', evidence: 'exit code 0 observed in this session' },
    { command: 'npm run lint', result: 'clean' },
  ],
  notes: 'The DB password is DATABASE_PASSWORD=hunter2-super-secret, and token ghp_abcdefghijklmnopqrstuvwxyz0123456789 was used.',
};

// ---- M6 helpers: synthetic fixtures for the git edge cases, large repositories and the secrets regression ----------------
/** Removes a sandbox (raw test artifacts never outlive the test that made them). */
export const cleanup = (sb) => rmSync(sb.base, { recursive: true, force: true });

/** A repository with `files` tracked files across 100 directories, committed once. Deterministic content, no secrets. */
export function bigRepo(sb, files = 10_200, name = 'big-app') {
  const dir = join(sb.base, name);
  mkdirSync(dir);
  gitIn(sb.env, dir, 'init', '-q');
  for (let d = 0; d < 100; d++) mkdirSync(join(dir, `d${String(d).padStart(3, '0')}`));
  for (let i = 0; i < files; i++) writeFileSync(join(dir, `d${String(i % 100).padStart(3, '0')}`, `f${i}.txt`), `file ${i}\n`);
  gitIn(sb.env, dir, '-c', 'core.fsmonitor=false', 'add', '-A');
  gitIn(sb.env, dir, 'commit', '-qm', 'big initial commit');
  return dir;
}

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const UPNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const URLSAFE = ALNUM + '_-';
function rnd(seed, n, alphabet = ALNUM) {
  let x = (seed >>> 0) || 1; let s = '';
  for (let i = 0; i < n; i++) { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; s += alphabet[(x >>> 8) % alphabet.length]; }
  return s;
}

/** Synthetic credentials, built at run time from a seed (no credential-shaped literal is stored in the repository; none is real). */
export function syntheticSecrets(seed = 7) {
  const s = (k) => seed * 100 + k;
  const v = {
    github: 'ghp_' + rnd(s(1), 36), github2: 'ghp_' + rnd(s(2), 36), github3: 'github_pat_' + rnd(s(3), 30),
    aws: 'AKIA' + rnd(s(4), 16, UPNUM), aws2: 'ASIA' + rnd(s(5), 16, UPNUM),
    stripe: 'sk_live_' + rnd(s(6), 24), stripe2: 'rk_live_' + rnd(s(7), 24),
    slack: 'xoxb-' + rnd(s(8), 24), anthropic: 'sk-ant-' + rnd(s(9), 40, URLSAFE), openai: 'sk-proj-' + rnd(s(10), 40, URLSAFE),
    jwt: 'eyJ' + rnd(s(11), 16, URLSAFE) + '.eyJ' + rnd(s(12), 16, URLSAFE) + '.' + rnd(s(13), 20, URLSAFE),
    password: rnd(s(14), 18), password2: rnd(s(15), 18), password3: rnd(s(16), 18),
    urlPass: rnd(s(17), 14), urlPass2: rnd(s(18), 14), bearer: rnd(s(19), 30, URLSAFE), apikey: rnd(s(20), 24),
    pemBody: rnd(s(21), 64), npm: 'npm_' + rnd(s(22), 36), gitlab: 'glpat-' + rnd(s(23), 24, URLSAFE),
  };
  v.pem = `-----BEGIN RSA ${'PRIVATE'} KEY-----\n${v.pemBody}\n-----END RSA ${'PRIVATE'} KEY-----`;
  return v;
}

/** The value part of each secret that must not appear anywhere (the whole token, and for composites the secret part). */
export const secretNeedles = (v) => Object.entries(v).filter(([k]) => k !== 'pem').map(([k, val]) => ({ label: k, needle: val }));

// Independent format checks (not the redactor's own patterns): shapes that must never survive in any output.
export const FORMAT_CHECKS = [
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{30,}/], ['github-pat', /\bgithub_pat_[A-Za-z0-9_]{20,}/], ['aws-key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['stripe-key', /\b[rs]k_(live|test)_[0-9A-Za-z]{16,}/], ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/], ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['openai-key', /\bsk-(proj-|svcacct-)?[A-Za-z0-9_-]{30,}/], ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['private-key-body', /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{20,}/], ['npm-token', /\bnpm_[A-Za-z0-9]{30,}\b/], ['gitlab-token', /\bglpat-[A-Za-z0-9_-]{16,}/],
  ['url-credentials', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/\[]{6,}@/i],
];

/**
 * Scans named text surfaces for the exact synthetic values and for secret-shaped text. Returns findings as
 * `{surface, check}` only: neither the value nor the surrounding text is ever returned, so a failure cannot print a secret.
 */
export function scanSurfaces(surfaces, needles) {
  const findings = [];
  for (const [surface, text] of Object.entries(surfaces)) {
    const t = String(text ?? '');
    for (const { label, needle } of needles) if (t.includes(needle)) findings.push({ surface, check: `exact:${label}` });
    for (const [label, re] of FORMAT_CHECKS) if (re.test(t)) findings.push({ surface, check: `format:${label}` });
  }
  return findings;
}

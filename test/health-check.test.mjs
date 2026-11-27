// Tests for scripts/health-check.mjs. Synthetic repositories, logs and configuration in temp directories only; a fake `claude`; the real
// Session Handoff script creates genuine handoffs. No network, no model, nothing outside the temp directories is read or written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, chmodSync, realpathSync, cpSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { main, allowed, defaultRun, GIT, parseDebugLog, isBroadBashRule, independentConsistency, makeRedactor, CG_EVENTS, VERIFIED_VERSIONS, VERSION_SCOPE, optionProblems } from '../scripts/health-check.mjs';
import { repoKey } from '../plugins/session-handoff/lib/store.mjs';
import { META_OPEN } from '../plugins/session-handoff/lib/render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'health-check.mjs');
const HANDOFF = join(ROOT, 'plugins', 'session-handoff', 'scripts', 'handoff.mjs');
const USER = 'zzuser';

const tmp = (n = 'hc') => realpathSync(mkdtempSync(join(tmpdir(), `${n}-`)));
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
function makeRepo(parent = tmp('hc-proj')) {
  const dir = join(parent, 'secretproj'); mkdirSync(dir); git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'hello\n'); git(dir, 'add', 'a.txt'); git(dir, 'commit', '-q', '-m', 'synthetic'); writeFileSync(join(dir, 'a.txt'), 'hello\nchange\n');
  return dir;
}
/** A genuine handoff, written by the real script into <base>/claude-dev-toolkit/handoffs; returns that folder. */
function makeHandoff(repo, base = tmp('hc-state')) {
  execFileSync('node', [HANDOFF, 'create', '--notes', '-'], { cwd: repo, input: 'task: synthetic task\nnext: nothing\n', env: { PATH: process.env.PATH, HOME: base, XDG_STATE_HOME: base }, encoding: 'utf8' });
  return join(base, 'claude-dev-toolkit', 'handoffs');
}
const storeFile = (store) => { const d = join(store, readdirSync(store)[0]); return join(d, readdirSync(d)[0]); };
const goodManifest = (dir, version) => { mkdirSync(join(dir, '.claude-plugin'), { recursive: true }); writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'x', version })); return dir; };

function fakeRun({ version = '2.1.309 (Claude Code)', plugins = [], claudeFails = false, calls = [] } = {}) {
  return (cmd, args, o) => {
    calls.push([cmd, ...args]);
    if (cmd === 'claude') {
      if (claudeFails) return { ok: false, stdout: '', error: 'ENOENT' };
      return args[0] === '--version' ? { ok: true, stdout: `${version}\n` } : { ok: true, stdout: JSON.stringify(plugins) };
    }
    return defaultRun(cmd, args, o);
  };
}
async function health(args, deps = {}) {
  const out = [], err = [];
  const home = deps.home ?? join(tmp('hc-home'), USER);
  const code = await main(args, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), env: {}, home, user: USER, run: fakeRun(), platform: 'darwin', ...deps });
  const text = out.join('');
  let json = null; if (args.includes('json') && text) { try { json = JSON.parse(text); } catch { /* checked by the test */ } }
  return { code, text, err: err.join(''), json, home };
}
const byId = (rep, id) => rep.results.find((r) => r.id === id);
const cfgDir = (files = {}) => { const d = tmp('hc-cfg'); for (const [n, v] of Object.entries(files)) writeFileSync(join(d, n), JSON.stringify(v)); return d; };
const base = (project, store, extra = []) => ['--format', 'json', '--config-dir', cfgDir(), '--store-dir', store ?? tmp('hc-nostore'), ...(project ? ['--project', project] : []), ...extra];

// ---- debug log fixtures ----
const ts = (s) => `2026-10-24T02:00:${String(s).padStart(2, '0')}.000Z`;
function log({ load = true, events = CG_EVENTS, samples = 12, tc = 15, sm = 10, st = 25, extra = [], sh = true, trust = false } = {}) {
  const L = [];
  if (sh) L.push(`${ts(0)} [DEBUG] Loaded inline plugin from path: session-handoff`);
  if (trust) L.push(`${ts(1)} [DEBUG] hooks modules not loaded until workspace trust is accepted: context-guardian, cc-plugin-diff`);
  if (load) L.push(`${ts(1)} [DEBUG] hooks module context-guardian@inline loaded (worker, environment 1, tier user); events: ${events.join(',')}`);
  for (let i = 0; i < samples; i++) for (const [ev, ms] of [['turn.start', st], ['turn.complete', tc], ['session.measure', sm]]) L.push(`${ts(2 + i)} [DEBUG] hooks module context-guardian@inline ${ev} settled in ${ms + (i % 3)}ms (worker hop, next() included)`);
  L.push(...extra);
  return L.join('\n') + '\n';
}
function logFile(text, mode = 0o600, dir = tmp('hc-log')) { const f = join(dir, 'debug.log'); writeFileSync(f, text, { mode }); chmodSync(f, mode); return f; }

// =====================================================================================================================
test('usage: bad options exit 2 with the usage text; --help exits 0', async () => {
  for (const args of [['--nope'], ['--format', 'xml'], ['--since', 'week'], ['--log-retention-days', 'x'], ['--project', '/definitely/not/here'], ['positional']]) {
    const r = await health(args); assert.equal(r.code, 2, JSON.stringify(args)); assert.match(r.err, /usage: node scripts\/health-check\.mjs/);
  }
  assert.equal((await health(['--help'])).code, 0);
  const cli = spawnSync('node', [SCRIPT, '--help'], { encoding: 'utf8' }); assert.equal(cli.status, 0); assert.match(cli.stdout, /--debug-log/);
  assert.equal(spawnSync('node', [SCRIPT, '--bogus'], { encoding: 'utf8' }).status, 2);
});

test('read-only guard: only read-only forms of claude, node and git are allowed', () => {
  const yes = [['claude', ['--version']], ['claude', ['plugin', 'list', '--json']], ['node', ['--version']], ['git', ['--version']], ['git', ['--no-optional-locks', '-C', '/x', 'status', '--porcelain=v1']],
    ['git', ['--no-optional-locks', '-C', '/x', 'rev-parse', 'HEAD']], ['git', ['-C', '/x', 'stash', 'list']], ['git', ['-C', '/x', 'worktree', 'list']], ['git', [...GIT, '-C', '/x', 'status']], ['git', ['-C', '/x', 'for-each-ref']], ['git', ['-C', '/x', 'check-ignore', '-q', 'p']]];
  for (const [c, a] of yes) assert.equal(allowed(c, a), true, `${c} ${a.join(' ')}`);
  const no = [['claude', ['doctor']], ['claude', ['plugin', 'install', 'x']], ['claude', ['plugin', 'uninstall', 'x']], ['claude', ['plugin', 'list']], ['claude', ['-p', 'hi']], ['claude', []],
    ['node', ['script.js']], ['node', ['-e', '1']], ['rm', ['-rf', '/x']], ['curl', ['http://x']], ['sh', ['-c', 'true']],
    ['git', ['-C', '/x', 'commit', '-m', 'x']], ['git', ['-C', '/x', 'checkout', 'main']], ['git', ['-C', '/x', 'add', '.']], ['git', ['-C', '/x', 'stash']], ['git', ['-C', '/x', 'stash', 'push']], ['git', ['-C', '/x', 'stash', 'drop']],
    ['git', ['-C', '/x', 'worktree', 'add', 'p']], ['git', ['-C', '/x', 'branch', '-D', 'b']], ['git', ['-C', '/x', 'reset', '--hard']], ['git', ['-C', '/x', 'clean', '-fd']], ['git', ['-C', '/x', 'fetch']], ['git', ['-C', '/x', 'push']],
    ['git', ['-c', 'core.pager=x', '-C', '/x', 'status']], ['git', ['-c', 'alias.s=!sh', 'status']], ['git', ['-c']], ['git', ['-c', 'core.fsmonitor=true', 'status']], ['git', ['-C', '/x', 'config', 'x', 'y']], ['git', ['-C', '/x', 'gc']], ['git', []], ['git', 'status']];
  for (const [c, a] of no) assert.equal(allowed(c, a), false, `${c} ${Array.isArray(a) ? a.join(' ') : a}`);
});

test('a complete run only ever spawns commands the guard allows, and an injected run function cannot bypass it', async () => {
  const repo = makeRepo(); const store = makeHandoff(repo); const calls = [];
  await health(base(repo, store, ['--debug-log', logFile(log())]), { run: fakeRun({ calls }) });
  assert.ok(calls.length > 5);
  for (const [c, ...a] of calls) assert.equal(allowed(c, a), true, `${c} ${a.join(' ')}`);
  for (const [c, ...a] of calls.filter(([c, a0]) => c === 'git' && a0 !== '--version')) assert.deepEqual(a.slice(0, GIT.length), GIT, `git call without the hardening flags: ${a.join(' ')}`);
  // the guard wraps whatever run function is injected: a forbidden command is refused before it reaches it
  const seen = []; const spy = (c, a) => { seen.push([c, ...a]); return { ok: true, stdout: '' }; };
  const r = await health(base(null, store), { run: spy });
  assert.ok(r.code === 0 || r.code === 1); for (const [c, ...a] of seen) assert.equal(allowed(c, a), true);
});

test('source guarantees: no network, one write call, no transcripts, no process spawning beyond execFileSync', () => {
  const src = readFileSync(SCRIPT, 'utf8').replace(/(^|\s)\/\/[^\n]*/g, '$1');   // code only: comments may describe what the tool does not do
  for (const bad of ["node:net", "node:http", "node:https", "node:http2", "node:dgram", "node:dns", "node:tls", "node:worker_threads", "fetch(", "XMLHttpRequest", "WebSocket"]) assert.ok(!src.includes(bad), `forbidden: ${bad}`);
  assert.equal((src.match(/writeFileSync\(/g) ?? []).length, 1, 'exactly one write call (the report)');
  for (const bad of ['appendFile', 'unlinkSync', 'rmSync', 'renameSync', 'mkdirSync', 'chmodSync', 'copyFile', 'symlink', 'utimes', 'truncateSync', 'createWriteStream', 'execSync(', 'spawnSync(', 'spawn(', 'child_process.exec']) assert.ok(!src.includes(bad), `forbidden: ${bad}`);
  assert.ok(/import \{ execFileSync \} from 'node:child_process'/.test(src), 'execFileSync is the only child_process import');
  for (const bad of ['history.jsonl', '.jsonl', 'transcript', 'telemetry']) assert.ok(!src.includes(bad), `must not touch: ${bad}`);
  const imports = [...src.matchAll(/from '(\.\.\/plugins\/[^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ['../plugins/session-handoff/lib/compare.mjs', '../plugins/session-handoff/lib/config.mjs', '../plugins/session-handoff/lib/redact.mjs', '../plugins/session-handoff/lib/render.mjs', '../plugins/session-handoff/lib/snapshot.mjs', '../plugins/session-handoff/lib/store.mjs']);
});

test('statuses: every result is VERIFIED, WARNING, UNKNOWN or NOT CHECKED; only WARNING has a severity; every WARNING carries evidence, reproduction and a fix', async () => {
  const repo = makeRepo(); const store = makeHandoff(repo); const cfg = cfgDir({ 'settings.json': { permissions: { allow: ['Bash(node:*)'] } } });
  const bad = log({ extra: [`${ts(30)} [DEBUG] context-guardian's session.compact hook was skipped: boom`, `${ts(31)} [DEBUG] $.ui.toast (context-guardian): same text`, `${ts(32)} [DEBUG] $.ui.toast (context-guardian): same text`], trust: true, tc: 80 });
  const r = await health(['--format', 'json', '--config-dir', cfg, '--store-dir', store, '--project', repo, '--debug-log', logFile(bad), '--debug-log', '/not/here.log'], { run: fakeRun({ version: '9.9.9 (Claude Code)' }), platform: 'linux' });
  const seen = new Set();
  for (const x of r.json.results) {
    seen.add(x.status); assert.ok(['VERIFIED', 'WARNING', 'UNKNOWN', 'NOT CHECKED'].includes(x.status), x.status);
    if (x.status === 'WARNING') { assert.ok(['HIGH', 'MEDIUM', 'LOW'].includes(x.severity), x.id); assert.ok(x.evidence.length > 0 && x.repro && x.fix, x.id); } else assert.equal(x.severity, undefined, x.id);
  }
  assert.deepEqual([...seen].sort(), ['NOT CHECKED', 'UNKNOWN', 'VERIFIED', 'WARNING']);
});

// ---- debug logs ----
test('a healthy log: loaded with all events, no hook failure, no repeated alert, timings within baseline: everything VERIFIED', async () => {
  const f = logFile(log({ extra: [`${ts(40)} [DEBUG] $.ui.toast (context-guardian): Auto-compaction ≈3% of the way`] }));
  const r = await health(base(null, null, ['--debug-log', f]));
  for (const id of ['LOAD-log-1', 'SKILL-log-1', 'HOOK-ERRORS', 'ALERT-TOASTS', 'PERF-turn.complete', 'PERF-session.measure', 'PERF-turn.start']) assert.equal(byId(r.json, id)?.status, 'VERIFIED', id);
  assert.match(byId(r.json, 'PERF-turn.complete').summary, /n=12 median 1[5-7]/);
  assert.equal(r.json.summary.HIGH + r.json.summary.MEDIUM, 0);
});

test('log problems become findings: our hook failure HIGH, another plugin LOW, trust skip MEDIUM, repeated alert MEDIUM, slow hook MEDIUM, missing events MEDIUM, config warning LOW', async () => {
  const extra = [`${ts(30)} [DEBUG] context-guardian's session.compact hook was skipped: boom`, `${ts(31)} [DEBUG] superpowers's turn.start hook was skipped: other`,
    `${ts(32)} [DEBUG] $.ui.toast (context-guardian): Auto-compaction ≈6% of the way`, `${ts(34)} [DEBUG] $.ui.toast (context-guardian): Auto-compaction ≈6% of the way`, `${ts(35)} [DEBUG] $.ui.toast (context-guardian): Context Guardian config: warn_percent must be a number`];
  const r = await health(base(null, null, ['--debug-log', logFile(log({ extra, tc: 80, events: CG_EVENTS.slice(0, 5) }))]));
  const sev = (id) => byId(r.json, id)?.severity;
  assert.equal(sev('HOOK-ERRORS'), 'HIGH'); assert.equal(sev('HOOK-OTHER'), 'LOW'); assert.equal(sev('ALERT-DUP'), 'MEDIUM'); assert.equal(sev('ALERT-CONFIG'), 'LOW');
  assert.equal(sev('PERF-turn.complete'), 'MEDIUM'); assert.equal(sev('LOAD-log-1'), 'MEDIUM'); assert.match(byId(r.json, 'LOAD-log-1').summary, /session\.end/);
  const t = await health(base(null, null, ['--debug-log', logFile(log({ load: false, trust: true, samples: 0 }))]));
  assert.equal(byId(t.json, 'LOAD-log-1').severity, 'MEDIUM'); assert.match(byId(t.json, 'LOAD-log-1').summary, /workspace trust/);
});

test('missing, empty, truncated and absent logs give UNKNOWN or NOT CHECKED and never an invented conclusion', async () => {
  const none = await health(base(null, null)); assert.equal(byId(none.json, 'LOAD').status, 'NOT CHECKED'); assert.equal(none.json.summary.WARNING, 0);
  const missing = await health(base(null, null, ['--debug-log', '/not/here.log'])); assert.equal(byId(missing.json, 'LOAD-log-1').status, 'UNKNOWN'); assert.match(byId(missing.json, 'LOAD-log-1').evidence.join(' '), /not found/);
  const empty = await health(base(null, null, ['--debug-log', logFile('')]));
  for (const id of ['LOAD-log-1', 'PERF-turn.complete', 'SKILL-log-1', 'HOOK-ERRORS', 'ALERT-TOASTS']) assert.equal(byId(empty.json, id).status, 'UNKNOWN', `${id} must not be VERIFIED on an empty log`);
  assert.equal(byId((await health(base(null, null, ['--debug-log', logFile(''), '--expect-no-requests']))).json, 'API-REQUESTS').status, 'UNKNOWN');
  // a log with no hook activity but a failure line still reports the failure
  assert.equal(byId((await health(base(null, null, ['--debug-log', logFile(`${ts(1)} [DEBUG] context-guardian's x hook was skipped: boom\n`)]))).json, 'HOOK-ERRORS').severity, 'HIGH');
  // a log cut off in the middle of the load line: the partial last line is ignored and said so
  const cut = log({ samples: 0, load: false }).trimEnd() + '\n' + `${ts(5)} [DEBUG] hooks module context-guardian@inline loaded (wor`;
  const t = await health(base(null, null, ['--debug-log', logFile(cut)])); assert.equal(byId(t.json, 'LOAD-log-1').status, 'UNKNOWN'); assert.match(byId(t.json, 'LOAD-log-1').evidence.join(' '), /cut off/);
  const few = await health(base(null, null, ['--debug-log', logFile(log({ samples: 4 }))])); assert.equal(byId(few.json, 'PERF-turn.complete').status, 'UNKNOWN');
  for (const r of [none, missing, empty, t, few]) assert.equal(r.json.summary.HIGH, 0);
});

test('Session Handoff counts as loaded only on a real load line (inline or installed form), not on a mere mention', async () => {
  const mention = await health(base(null, null, ['--debug-log', logFile(log({ sh: false, extra: [`${ts(5)} [DEBUG] Skipping plugin session-handoff: disabled`] }))])); assert.equal(byId(mention.json, 'SKILL-log-1').status, 'UNKNOWN');
  const installed = await health(base(null, null, ['--debug-log', logFile(log({ sh: false, extra: [`${ts(5)} [DEBUG] Loaded 2 skills from plugin session-handoff default directory`] }))])); assert.equal(byId(installed.json, 'SKILL-log-1').status, 'VERIFIED');
  const none = await health(base(null, null, ['--debug-log', logFile(log({ sh: false, extra: [`${ts(5)} [DEBUG] Loaded 0 skills from plugin session-handoff default directory`] }))])); assert.equal(byId(none.json, 'SKILL-log-1').status, 'UNKNOWN');
});

test('parseDebugLog: the pieces it extracts', () => {
  const p = parseDebugLog(log({ samples: 2, extra: [`${ts(9)} [DEBUG] [API REQUEST] /v1/messages/count_tokens x=1`] }));
  assert.equal(p.loads[0].plugin, 'context-guardian'); assert.equal(p.loads[0].events.length, CG_EVENTS.length); assert.equal(p.settled.length, 6); assert.equal(p.api[0].path, '/v1/messages/count_tokens'); assert.ok(p.plugins.has('session-handoff')); assert.equal(p.truncated, false);
});

test('--expect-no-requests: any API request line is HIGH; without the flag the check is NOT CHECKED', async () => {
  const f = logFile(log({ extra: [`${ts(9)} [DEBUG] [API REQUEST] /v1/messages/count_tokens x=1`] }));
  assert.equal(byId((await health(base(null, null, ['--debug-log', f, '--expect-no-requests']))).json, 'API-REQUESTS').severity, 'HIGH');
  assert.equal(byId((await health(base(null, null, ['--debug-log', f]))).json, 'API-REQUESTS').status, 'NOT CHECKED');
  assert.equal(byId((await health(base(null, null, ['--debug-log', logFile(log()), '--expect-no-requests']))).json, 'API-REQUESTS').status, 'VERIFIED');
});

test('debug-log hygiene: loose mode, stored inside a project, and older than the retention are flagged; nothing is deleted or changed', async () => {
  const repo = makeRepo(); const inside = logFile(log(), 0o644, repo);
  const r = await health(base(repo, null, ['--debug-log', inside]));
  assert.equal(byId(r.json, 'PRIV-LOG-log-1').severity, 'HIGH'); assert.match(byId(r.json, 'PRIV-LOG-log-1').summary, /readable by others.*inside a project/);
  const loose = await health(base(null, null, ['--debug-log', logFile(log(), 0o644)])); assert.equal(byId(loose.json, 'PRIV-LOG-log-1').severity, 'MEDIUM');
  const old = await health(base(null, null, ['--debug-log', logFile(log()), '--log-retention-days', '0'])); assert.equal(byId(old.json, 'PRIV-LOG-log-1')?.severity ?? 'LOW', 'LOW');
  assert.equal(statSync(inside).mode & 0o777, 0o644, 'permissions untouched'); assert.ok(readFileSync(inside, 'utf8').length > 0);
});

// ---- permissions, trust, installation ----
test('permission rules: broad Bash rules HIGH, stale handoff rules MEDIUM, exact existing rules VERIFIED', async () => {
  for (const rule of ['Bash', 'Bash(*)', 'Bash(:*)', 'Bash(node:*)', 'Bash(node *)', 'Bash(python3:*)', 'Bash( npx:* )']) assert.equal(isBroadBashRule(rule), true, rule);
  for (const rule of ['Bash(git status:*)', 'Bash(npm run test:*)', 'Bash(node "/x/scripts/handoff.mjs" create:*)', 'Read(./.env)', 42]) assert.equal(isBroadBashRule(rule), false, String(rule));
  const script = join(tmp('hc-plug'), 'handoff.mjs'); writeFileSync(script, '// x');
  const good = cfgDir({ 'settings.json': { permissions: { allow: [`Bash(node "${script}" create:*)`, `Bash(node "${script}" resume:*)`, 'Bash(git status:*)'] } } });
  const g = await health(['--format', 'json', '--config-dir', good, '--store-dir', tmp()]); assert.equal(byId(g.json, 'PERM-RULES').status, 'VERIFIED');
  const bad = cfgDir({ 'settings.json': { permissions: { allow: ['Bash(node:*)', 'Bash(node "/gone/0.1.0/scripts/handoff.mjs" resume:*)'] } } });
  const b = await health(['--format', 'json', '--config-dir', bad, '--store-dir', tmp()]); assert.equal(byId(b.json, 'PERM-BROAD').severity, 'HIGH'); assert.equal(byId(b.json, 'PERM-STALE').severity, 'MEDIUM');
  // a project's own settings are read too, and never modified
  const repo = makeRepo(); mkdirSync(join(repo, '.claude')); const pf = join(repo, '.claude', 'settings.local.json'); writeFileSync(pf, JSON.stringify({ permissions: { allow: ['Bash(*)'] } })); const before = readFileSync(pf, 'utf8');
  const p = await health(['--format', 'json', '--config-dir', cfgDir(), '--store-dir', tmp(), '--project', repo]); assert.equal(byId(p.json, 'PERM-BROAD').severity, 'HIGH'); assert.equal(readFileSync(pf, 'utf8'), before);
  assert.equal(byId((await health(['--format', 'json', '--config-dir', tmp('hc-empty'), '--store-dir', tmp()])).json, 'PERM-RULES').status, 'NOT CHECKED');
  const brokenCfg = tmp('hc-broken'); writeFileSync(join(brokenCfg, 'settings.json'), '{ not json');
  const u = await health(['--format', 'json', '--config-dir', brokenCfg, '--store-dir', tmp()]); assert.equal(byId(u.json, 'PERM-READ').status, 'UNKNOWN'); assert.equal(byId(u.json, 'PERM-RULES'), undefined, 'an unparseable settings file must not produce a VERIFIED');
});

test('workspace trust: an accepted record for the folder or its git root is VERIFIED, a parent folder alone is a finding; none is LOW, MEDIUM when a log shows the skip', async () => {
  const repo = makeRepo(); const parent = dirname(repo);
  const own = await health(['--format', 'json', '--config-dir', cfgDir({ '.claude.json': { projects: { [repo]: { hasTrustDialogAccepted: true } } } }), '--store-dir', tmp(), '--project', repo]); assert.equal(byId(own.json, 'CFG-TRUST-project-1').status, 'VERIFIED');
  const par = await health(['--format', 'json', '--config-dir', cfgDir({ '.claude.json': { projects: { [parent]: { hasTrustDialogAccepted: true } } } }), '--store-dir', tmp(), '--project', repo]); assert.equal(byId(par.json, 'CFG-TRUST-project-1').severity, 'LOW', 'a trusted parent does not cover a repository nested in it (observed)'); assert.match(byId(par.json, 'CFG-TRUST-project-1').evidence.join(' '), /not inherited/);
  mkdirSync(join(repo, 'sub')); const sub = await health(['--format', 'json', '--config-dir', cfgDir({ '.claude.json': { projects: { [repo]: { hasTrustDialogAccepted: true } } } }), '--store-dir', tmp(), '--project', join(repo, 'sub')]); assert.equal(byId(sub.json, 'CFG-TRUST-project-1').status, 'VERIFIED', 'a subfolder of a trusted git repository (verified on 2.1.309)');
  const no = await health(['--format', 'json', '--config-dir', cfgDir({ '.claude.json': { projects: { [repo]: { hasTrustDialogAccepted: false } } } }), '--store-dir', tmp(), '--project', repo]); assert.equal(byId(no.json, 'CFG-TRUST-project-1').severity, 'LOW');
  const skip = await health(['--format', 'json', '--config-dir', cfgDir({ '.claude.json': { projects: {} } }), '--store-dir', tmp(), '--project', repo, '--debug-log', logFile(log({ load: false, trust: true, samples: 0 }))]); assert.equal(byId(skip.json, 'CFG-TRUST-project-1').severity, 'MEDIUM');
  assert.equal(byId((await health(['--format', 'json', '--config-dir', tmp('hc-nostate'), '--store-dir', tmp(), '--project', repo])).json, 'CFG-TRUST').status, 'UNKNOWN');   // unreadable state file: one result for all projects, no guess
});

test('installed plugins: healthy VERIFIED; stale, disabled or missing install MEDIUM; claude failing UNKNOWN; none installed NOT CHECKED; unverified version or OS LOW', async () => {
  const ok = goodManifest(tmp('hc-inst'), '0.1.0');
  const entry = (name, o = {}) => ({ id: `${name}@claude-dev-toolkit`, version: '0.1.0', enabled: true, installPath: ok, folderVersion: '0.1.0', ...o });
  const run = (plugins) => ({ run: fakeRun({ plugins }) });
  const healthy = await health(base(null, null), run([entry('context-guardian'), entry('session-handoff')])); assert.equal(byId(healthy.json, 'INST-context-guardian').status, 'VERIFIED');
  const nofv = await health(base(null, null), run([entry('context-guardian', { folderVersion: undefined })])); assert.equal(byId(nofv.json, 'INST-context-guardian').status, 'VERIFIED'); assert.match(byId(nofv.json, 'INST-context-guardian').summary, /staleness was not checked/); assert.doesNotMatch(byId(nofv.json, 'INST-context-guardian').summary, /matches its source folder/);
  const stale = await health(base(null, null), run([entry('context-guardian', { folderVersion: '0.2.0' })])); assert.equal(byId(stale.json, 'INST-context-guardian').severity, 'MEDIUM');
  const off = await health(base(null, null), run([entry('session-handoff', { enabled: false })])); assert.equal(byId(off.json, 'INST-session-handoff').severity, 'MEDIUM');
  const gone = await health(base(null, null), run([entry('context-guardian', { installPath: '/gone/x' })])); assert.match(byId(gone.json, 'INST-context-guardian').summary, /does not exist/);
  const manifest = await health(base(null, null), run([entry('context-guardian', { version: '0.0.9' })])); assert.match(byId(manifest.json, 'INST-context-guardian').summary, /manifest says 0.1.0/);
  assert.equal(byId((await health(base(null, null), run([{ id: 'other@x', version: '1' }]))).json, 'INST-PLUGINS').status, 'NOT CHECKED');
  const fail = await health(base(null, null), { run: fakeRun({ claudeFails: true }) }); assert.equal(byId(fail.json, 'INST-PLUGINS').status, 'UNKNOWN'); assert.equal(byId(fail.json, 'ENV-CLAUDE').status, 'UNKNOWN');
  const odd = await health(base(null, null), { run: fakeRun({ version: '2.2.0 (Claude Code)' }), platform: 'win32' }); assert.equal(byId(odd.json, 'ENV-CLAUDE').severity, 'LOW'); assert.equal(byId(odd.json, 'ENV-OS').severity, 'LOW');
});

test('installed plugins with local or project scope: only the given projects count, and enabled is read inside the project', async () => {
  const ok = goodManifest(tmp('hc-inst'), '0.1.0'); const repo = realpathSync(makeRepo()); const other = realpathSync(makeRepo());
  const entry = (name, o = {}) => ({ id: `${name}@claude-dev-toolkit`, version: '0.1.0', installPath: ok, folderVersion: '0.1.0', ...o });
  // Claude Code reports a local install as enabled only when it is listed from inside that install's project (observed on 2.1.329).
  const runWith = (enabledInside) => {
    const cwds = [];
    const run = (cmd, args, o) => {
      if (cmd !== 'claude') return defaultRun(cmd, args, o);
      if (args[0] === '--version') return { ok: true, stdout: '2.1.309 (Claude Code)\n' };
      const cwd = o?.cwd ? realpathSync(o.cwd) : null; cwds.push(cwd);
      return { ok: true, stdout: JSON.stringify([repo, other].flatMap((p) => ['context-guardian', 'session-handoff'].map((n) => entry(n, { scope: 'local', projectPath: p, enabled: enabledInside && cwd === p })))) };
    };
    return { run, cwds };
  };
  const good = runWith(true); const r = await health(base(repo, null), { run: good.run });
  const inst = r.json.results.filter((x) => x.id.startsWith('INST-'));
  assert.deepEqual(inst.map((x) => x.id).sort(), ['INST-context-guardian-project-1', 'INST-session-handoff-project-1'], 'installs for a project not given with --project are not reported');
  for (const x of inst) { assert.equal(x.status, 'VERIFIED', x.summary); assert.match(x.summary, /local scope/); }
  assert.ok(good.cwds.includes(repo), 'the listing is repeated inside the project');
  const off = await health(base(repo, null), { run: runWith(false).run });
  assert.equal(byId(off.json, 'INST-context-guardian-project-1').severity, 'MEDIUM', 'disabled inside its own project is still a finding');
  const none = await health(base(null, null), { run: runWith(true).run });
  assert.equal(byId(none.json, 'INST-PLUGINS').status, 'NOT CHECKED'); assert.match(byId(none.json, 'INST-PLUGINS').summary, /--project/);
});

// ---- handoffs, git, privacy ----
test('handoffs on a synthetic repository: CURRENT then DRIFTED after a commit are VERIFIED (a state, not a defect); integrity and privacy VERIFIED', async () => {
  const repo = makeRepo(); const store = makeHandoff(repo);
  const a = await health(base(repo, store)); const id = (s) => `${s}-project-1`;
  assert.match(byId(a.json, id('GIT-STATE')).summary, /compares as CURRENT/); for (const s of ['HAND', 'PRIV-RESIDUE', 'PRIV-STORE', 'GIT-FP']) assert.equal(byId(a.json, id(s)).status, 'VERIFIED', s);
  writeFileSync(join(repo, 'b.txt'), 'new\n'); git(repo, 'add', 'b.txt'); git(repo, 'commit', '-q', '-m', 'second');
  const b = await health(base(repo, store)); assert.equal(byId(b.json, id('GIT-STATE')).status, 'VERIFIED'); assert.match(byId(b.json, id('GIT-STATE')).summary, /DRIFTED/);
  assert.equal(b.json.summary.HIGH, 0);
  const noHandoff = await health(base(repo, tmp('hc-empty'))); assert.equal(byId(noHandoff.json, id('HAND')).status, 'NOT CHECKED');
  const notRepo = tmp('hc-notrepo'); assert.equal(byId((await health(base(notRepo, store))).json, 'GIT-project-1').status, 'UNKNOWN');
});

test('failed git reads never produce a VERIFIED fingerprint or a cross-checked verdict', async () => {
  const repo = makeRepo(); const store = makeHandoff(repo);
  const failing = (sub) => (c, a, o) => (c === 'git' && a.includes(sub) ? { ok: false, stdout: '', error: 'boom' } : fakeRun()(c, a, o));
  const fp = await health(base(repo, store), { run: failing('for-each-ref') }); assert.equal(byId(fp.json, 'GIT-FP-project-1').status, 'UNKNOWN');
  const head = await health(base(repo, store), { run: (c, a, o) => (c === 'git' && a.includes('rev-parse') && a.includes('HEAD') && !a.includes('--abbrev-ref') ? { ok: false, stdout: '', error: 'boom' } : fakeRun()(c, a, o)) });
  assert.equal(byId(head.json, 'GIT-STATE-project-1').status, 'UNKNOWN'); assert.match(byId(head.json, 'GIT-STATE-project-1').summary, /not cross-checked/);
});

test('independentConsistency: a CURRENT verdict with a different HEAD or branch is flagged; other verdicts never are', () => {
  const meta = { head: 'a'.repeat(40), branch: 'main' };
  assert.deepEqual(independentConsistency(meta, { head: 'a'.repeat(40), branch: 'main' }, 'CURRENT'), []);
  assert.deepEqual(independentConsistency(meta, { head: 'b'.repeat(40), branch: 'main' }, 'CURRENT'), ['HEAD differs']);
  assert.deepEqual(independentConsistency(meta, { head: 'a'.repeat(40), branch: 'dev' }, 'CURRENT'), ['branch differs']);
  assert.deepEqual(independentConsistency(meta, { head: 'b'.repeat(40), branch: 'dev' }, 'DRIFTED'), []);
  assert.deepEqual(independentConsistency({ head: 'a', branch: 'x-[REDACTED]' }, { head: 'a', branch: 'x-secretname' }, 'CURRENT'), []);
});

test('handoff privacy and integrity findings: leftover secret HIGH (value never shown), loose permissions MEDIUM, damaged newest handoff MEDIUM', async () => {
  const SECRET = 'SYNTHETICSECRETVALUE123456';
  let repo = makeRepo(); let store = makeHandoff(repo); let f = storeFile(store);
  writeFileSync(f, readFileSync(f, 'utf8').replace(META_OPEN, `api_key = "${SECRET}"\n${META_OPEN}`));
  const res = await health(base(repo, store)); const x = byId(res.json, 'PRIV-RESIDUE-project-1');
  assert.equal(x.severity, 'HIGH'); assert.match(x.evidence[0], /line\(s\) \d+/); assert.ok(!res.text.includes(SECRET), 'the value must not appear in the report');
  repo = makeRepo(); store = makeHandoff(repo); f = storeFile(store); chmodSync(f, 0o644);
  assert.equal(byId((await health(base(repo, store))).json, 'PRIV-STORE-MEDIUM-project-1').severity, 'MEDIUM');
  repo = makeRepo(); store = makeHandoff(repo); const dir = dirname(storeFile(store)); const junk = join(dir, '2099-01-01T00-00-00Z_main.md'); writeFileSync(junk, 'no trailer here\n', { mode: 0o600 });
  const d = byId((await health(base(repo, store))).json, 'HAND-project-1'); assert.equal(d.severity, 'MEDIUM'); assert.match(d.summary, /including the newest/);
});

test('a handoff store inside the project: HIGH when not git-ignored, LOW when ignored', async () => {
  const repo = makeRepo(); const orig = makeHandoff(repo); const key = readdirSync(orig)[0];
  const inside = join(repo, 'hstore'); mkdirSync(join(inside, key), { recursive: true, mode: 0o700 }); chmodSync(join(inside, key), 0o700);
  const f = storeFile(orig); const copy = join(inside, key, f.split('/').pop()); cpSync(f, copy); chmodSync(copy, 0o600);
  assert.equal(byId((await health(base(repo, inside))).json, 'PRIV-STORE-HIGH-project-1').severity, 'HIGH');
  writeFileSync(join(repo, '.git', 'info', 'exclude'), 'hstore/\n');
  const low = byId((await health(base(repo, inside))).json, 'PRIV-STORE-LOW-project-1'); assert.equal(low.severity, 'LOW'); assert.match(low.summary, /git-ignored/);
  assert.equal(repoKey(realpathSync(repo), 'secretproj'), key, 'the test addresses the same store folder the plugin does');
});

test('git fingerprint: identical across runs, different after a commit; it reflects refs, stashes, worktrees and changed paths', async () => {
  const repo = makeRepo(); const fp = async () => /fingerprint ([0-9a-f]{16})/.exec(byId((await health(base(repo, tmp()))).json, 'GIT-FP-project-1').summary)[1];
  const a = await fp(); assert.equal(await fp(), a);
  writeFileSync(join(repo, 'c.txt'), 'x'); assert.notEqual(await fp(), a);
});

// ---- report, redaction, output safety ----
test('the report hides the home directory, the user name, project and config paths, emails and secret-looking text (best effort)', async () => {
  const repo = makeRepo(); const store = makeHandoff(repo); const home = join(tmp('hc-home2'), USER); mkdirSync(home);
  const logText = log({ extra: [`${ts(9)} [DEBUG] context-guardian's session.end hook was skipped: failed reading ${repo}/a.txt for ${USER} (${home}) mail owner@example.com token=SYNTHETICTOKENVALUE99 ${'A'.repeat(50)}`] });
  const r = await health(['--config-dir', cfgDir(), '--store-dir', store, '--project', repo, '--debug-log', logFile(logText)], { home });
  for (const leak of [repo, dirname(repo), home, USER, 'owner@example.com', 'SYNTHETICTOKENVALUE99', 'A'.repeat(50)]) assert.ok(!r.text.includes(leak), `leaked: ${leak}`);
  assert.match(r.text, /<project-1>/); assert.match(r.text, /Redaction is best effort/);
  const R = makeRedactor({ home: '/Users/x', user: 'x1y2', aliases: [['/Users/x/proj', '<project-1>']] }); assert.equal(R('/Users/x/proj/a and /Users/x/b'), '<project-1>/a and ~/b');
});

test('--out: written 0600, never overwritten, refused inside a project or any git work tree or a missing folder; stdout is the default', async () => {
  const repo = makeRepo(); const dir = tmp('hc-out'); const out = join(dir, 'report.md');
  const a = await health(['--config-dir', cfgDir(), '--store-dir', tmp(), '--project', repo, '--out', out]); assert.equal(a.code, 0); assert.equal(a.text, ''); assert.equal(statSync(out).mode & 0o777, 0o600); assert.match(readFileSync(out, 'utf8'), /^# Claude Dev Toolkit health check/);
  const again = await health(['--config-dir', cfgDir(), '--store-dir', tmp(), '--project', repo, '--out', out]); assert.equal(again.code, 2); assert.match(again.err, /never overwrites/);
  const inProj = await health(['--config-dir', cfgDir(), '--store-dir', tmp(), '--project', repo, '--out', join(repo, 'report.md')]); assert.equal(inProj.code, 2); assert.match(inProj.err, /inside a --project/);
  const other = makeRepo(); const inTree = await health(['--config-dir', cfgDir(), '--store-dir', tmp(), '--out', join(other, 'report.md')]); assert.equal(inTree.code, 2); assert.match(inTree.err, /git work tree/);
  assert.equal((await health(['--config-dir', cfgDir(), '--store-dir', tmp(), '--out', join(dir, 'nope', 'r.md')])).code, 2);
  const stdout = await health(['--config-dir', cfgDir(), '--store-dir', tmp()]); assert.match(stdout.text, /^# Claude Dev Toolkit health check/);
});

const listing = (dir) => { const out = []; const walk = (d) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); const s = statSync(p); out.push(`${p}|${s.size}|${s.mtimeMs}|${s.mode}`); if (s.isDirectory()) walk(p); } }; walk(dir); return createHash('sha256').update(out.join('\n')).digest('hex'); };
test('read-only: a full run changes nothing in the project (including .git), the config dir, the handoff store, the logs or the home directory', async () => {
  const repo = makeRepo(); const store = makeHandoff(repo); const cfg = cfgDir({ 'settings.json': { permissions: { allow: ['Bash(node:*)'] } }, '.claude.json': { projects: { [repo]: { hasTrustDialogAccepted: true } } } });
  const logs = tmp('hc-log2'); logFile(log({ extra: [`${ts(30)} [DEBUG] context-guardian's x hook was skipped: boom`] }), 0o600, logs); const home = join(tmp('hc-home3'), USER); mkdirSync(home);
  const dirs = [dirname(repo), store, cfg, logs, home]; const before = dirs.map(listing);
  const r = await health(['--config-dir', cfg, '--store-dir', store, '--project', repo, '--debug-log', join(logs, 'debug.log'), '--format', 'json'], { home });
  assert.equal(r.code, 0); assert.deepEqual(dirs.map(listing), before);
});

test('exit codes: --strict returns 1 for a HIGH or MEDIUM finding and 0 otherwise; without --strict findings do not change the exit code', async () => {
  const bad = cfgDir({ 'settings.json': { permissions: { allow: ['Bash(*)'] } } }); const good = cfgDir();
  assert.equal((await health(['--config-dir', bad, '--store-dir', tmp(), '--strict'])).code, 1);
  assert.equal((await health(['--config-dir', bad, '--store-dir', tmp()])).code, 0);
  assert.equal((await health(['--config-dir', good, '--store-dir', tmp(), '--strict'])).code, 0);
  const json = await health(['--config-dir', bad, '--store-dir', tmp(), '--format', 'json']); assert.equal(json.json.tool.name, 'health-check'); assert.ok(json.json.summary.HIGH >= 1);
});

// ---- content-aware fingerprint and no repository helper programs (hardening before the private beta continues) ----
const fpOf = async (repo) => /fingerprint ([0-9a-f]{16})/.exec(byId((await health(base(repo, tmp()))).json, 'GIT-FP-project-1').summary)[1];

test('fingerprint: a change to the CONTENTS of an already-modified file changes it, although no path and no status code changes', async () => {
  const repo = makeRepo();                                                   // a.txt is already modified (" M a.txt")
  const status = () => git(repo, 'status', '--porcelain=v1');
  const before = status(), fp1 = await fpOf(repo);
  assert.equal(await fpOf(repo), fp1, 'stable while nothing changes');
  writeFileSync(join(repo, 'a.txt'), 'hello\nchange\nand a further edit\n');
  assert.equal(status(), before, 'precondition: the path-level view (git status) is identical');
  assert.notEqual(await fpOf(repo), fp1, 'the content edit must be detected');
  const fp2 = await fpOf(repo); assert.equal(await fpOf(repo), fp2, 'and stable again');
  // the same holds for an untracked file edited in place
  writeFileSync(join(repo, 'scratch.txt'), 'one\n'); const fp3 = await fpOf(repo); writeFileSync(join(repo, 'scratch.txt'), 'two\n');
  assert.notEqual(await fpOf(repo), fp3, 'an untracked file edited in place');
  // an unchanged repository is not reported as changed by a re-read
  assert.equal(await fpOf(repo), await fpOf(repo));
});

test('fingerprint: edits of a sensitive file never put its contents into the report', async () => {
  const repo = makeRepo(); const SECRET = 'SYNTHETIC-DO-NOT-SHOW-0123456789';
  writeFileSync(join(repo, '.env'), `TOKEN=${SECRET}\n`);
  const r = await health(['--config-dir', cfgDir(), '--store-dir', tmp(), '--project', repo]);
  assert.ok(!r.text.includes(SECRET)); assert.ok(!r.text.includes('SYNTHETIC-DO-NOT-SHOW'));
  writeFileSync(join(repo, '.env'), `TOKEN=${SECRET}-edited\n`);
  const j = await health(base(repo, tmp())); assert.ok(!j.text.includes(SECRET));
});

test('no helper program of a repository under inspection runs: a configured core.fsmonitor is not executed (plain git would execute it)', async () => {
  const repo = makeRepo(); const dir = tmp('hc-fsmon'); const marker = join(dir, 'ran'); const hook = join(dir, 'fsmon.sh');
  writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 }); git(repo, 'config', 'core.fsmonitor', hook);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_CONFIG_')));
  execFileSync('git', ['-C', repo, 'status', '--porcelain'], { env: clean, stdio: 'ignore' });
  assert.ok(existsSync(marker), 'precondition: plain git runs the configured fsmonitor helper');
  rmSync(marker);
  const r = await health(['--format', 'json', '--config-dir', cfgDir(), '--store-dir', tmp(), '--project', repo, '--debug-log', logFile(log())]);
  assert.equal(byId(r.json, 'GIT-FP-project-1').status, 'VERIFIED');
  assert.ok(!existsSync(marker), 'the health check (including the reused Session Handoff snapshot code, which disables the helper itself) must not run the repository\'s fsmonitor helper');
});

// ---- vNext Phase 3 ----
test('versions: 2.1.309, 2.1.317 and 2.1.318 are verified and each says what was verified; any other version is LOW', async () => {
  assert.deepEqual(VERIFIED_VERSIONS, ['2.1.309', '2.1.317', '2.1.318', '2.1.332']);
  for (const v of VERIFIED_VERSIONS) assert.ok(VERSION_SCOPE[v], v);
  for (const v of ['2.1.317', '2.1.318']) {
    const r = await health(base(null, null), { run: fakeRun({ version: `${v} (Claude Code)` }) }); const e = byId(r.json, 'ENV-CLAUDE');
    assert.equal(e.status, 'VERIFIED', v); assert.match(e.summary, /not re-verified/, `${v} states its limits`);
  }
  assert.match(byId((await health(base(null, null))).json, 'ENV-CLAUDE').summary, /2\.1\.309 is a verified version \(the full 0\.1\.0/);
  for (const v of ['2.1.316', '2.1.319']) assert.equal(byId((await health(base(null, null), { run: fakeRun({ version: `${v} (Claude Code)` }) })).json, 'ENV-CLAUDE').severity, 'LOW', v);
});
test('debug log version: a verified writer is VERIFIED, another is LOW, and a log without a version line concludes nothing', async () => {
  const line = (v) => `${ts(1)} [DEBUG] Acquired PID lock for ${v} (PID 4242)`;
  assert.equal(parseDebugLog(`${line('2.1.318')}\n`).version, '2.1.318'); assert.equal(parseDebugLog('x\n').version, null);
  const good = await health(base(null, null, ['--debug-log', logFile(log({ extra: [line('2.1.318')] }))]));
  assert.equal(byId(good.json, 'LOGVER-log-1').status, 'VERIFIED'); assert.match(byId(good.json, 'LOGVER-log-1').summary, /2\.1\.318, a verified version \(vNext: .*not re-verified\)/);
  // the CLI on PATH and the log writer differ: each is judged on its own, with its own scope (Codex P3-R1 #6)
  const mixed = await health(base(null, null, ['--debug-log', logFile(log({ extra: [line('2.1.317')] }))]), { run: fakeRun({ version: '2.1.316 (Claude Code)' }) });
  assert.equal(byId(mixed.json, 'ENV-CLAUDE').severity, 'LOW'); assert.equal(byId(mixed.json, 'LOGVER-log-1').status, 'VERIFIED'); assert.match(byId(mixed.json, 'LOGVER-log-1').summary, /2\.1\.317.*not re-verified/);
  const noCli = await health(base(null, null, ['--debug-log', logFile(log({ extra: [line('2.1.318')] }))]), { run: fakeRun({ claudeFails: true }) });
  assert.equal(byId(noCli.json, 'ENV-CLAUDE').status, 'UNKNOWN'); assert.match(byId(noCli.json, 'LOGVER-log-1').summary, /not re-verified/);
  const old = await health(base(null, null, ['--debug-log', logFile(log({ extra: [line('2.1.300')] }))]));
  assert.equal(byId(old.json, 'LOGVER-log-1').severity, 'LOW'); assert.match(byId(old.json, 'LOGVER-log-1').summary, /2\.1\.300, which is not a verified version/);
  const none = await health(base(null, null, ['--debug-log', logFile(log())]));
  assert.equal(byId(none.json, 'LOGVER-log-1'), undefined);
});
test('optionProblems: the manifest defaults are valid; types, ranges, listed values, unknown keys and the warn/critical rule are named', () => {
  const schema = JSON.parse(readFileSync(join(ROOT, 'plugins', 'context-guardian', '.claude-plugin', 'plugin.json'), 'utf8')).userConfig;
  const defaults = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, v.default]));
  assert.deepEqual(optionProblems(defaults, schema), []); assert.deepEqual(optionProblems({}, schema), []);
  assert.deepEqual(optionProblems({ warn_percent: 70, critical_percent: 85, band_layout: 'minimal', show_band: false, handoff_command: '' }, schema), []);
  const p = optionProblems({ warn_percent: 'high', critical_percent: 120, band_layout: 'tiny', show_band: 'yes', handoff_command: 'rm -rf /', colour: 'red' }, schema);
  for (const re of [/^warn_percent: expected a number/, /^critical_percent: 120 is outside 1\.\.99/, /^band_layout: "tiny" is not one of auto, compact, minimal \(if this value is in effect, the default auto runs\)/, /^show_band: expected true or false/, /^handoff_command: not a single-line slash command/, /^colour: not an option/]) assert.ok(p.some((x) => re.test(x)), String(re));
  assert.match(optionProblems({ warn_percent: 85, critical_percent: 80 }, schema)[0], /is not below critical_percent \(80\) in this file; if this pair is the one in effect/);
  // Codex P3-R2 #2: a file that sets one of the pair is not judged against the default (another file may set the other)
  assert.deepEqual(optionProblems({ warn_percent: 85 }, schema), []); assert.deepEqual(optionProblems({ critical_percent: 50 }, schema), []);
  assert.deepEqual(optionProblems(null, schema), ['options is not an object']);
});
test('Context Guardian options in settings: valid VERIFIED, invalid LOW with the file named (redacted), none NOT CHECKED, unparseable UNKNOWN; nothing is changed', async () => {
  const id = 'context-guardian@claude-dev-toolkit';
  const good = cfgDir({ 'settings.json': { pluginConfigs: { [id]: { options: { warn_percent: 70, critical_percent: 85 } } } } });
  const g = await health(['--format', 'json', '--config-dir', good, '--store-dir', tmp('hc-nostore')]);
  assert.equal(byId(g.json, 'CFG-OPTIONS').status, 'VERIFIED'); assert.match(byId(g.json, 'CFG-OPTIONS').summary, /2 configured option\(s\) in the user settings/);
  const badDir = cfgDir({ 'settings.json': { pluginConfigs: { [id]: { options: { warn_percent: 90, critical_percent: 80, pane_layout: 'x' } } } } });
  const before = readFileSync(join(badDir, 'settings.json'), 'utf8');
  const b = await health(['--format', 'json', '--config-dir', badDir, '--store-dir', tmp('hc-nostore')]); const f = byId(b.json, 'CFG-OPTIONS');
  assert.equal(f.severity, 'LOW'); assert.ok(f.evidence.some((e) => /pane_layout/.test(e) && /<config>/.test(e)), 'file named by alias'); assert.ok(f.evidence.some((e) => /is not below critical_percent/.test(e)));
  // split across user and project settings: nothing is claimed about the effective pair
  const split = makeRepo(); mkdirSync(join(split, '.claude')); writeFileSync(join(split, '.claude', 'settings.json'), JSON.stringify({ pluginConfigs: { [id]: { options: { critical_percent: 90 } } } }));
  const userOnly = cfgDir({ 'settings.json': { pluginConfigs: { [id]: { options: { warn_percent: 85 } } } } });
  const sp = (await health(['--format', 'json', '--config-dir', userOnly, '--store-dir', tmp('hc-nostore'), '--project', split])).json
  assert.equal(byId(sp, 'CFG-OPTIONS').status, 'VERIFIED'); assert.equal(byId(sp, 'CFG-OPTIONS-PROJECT').severity, 'LOW');
  // Codex P3-R3 #2: an invalid user pair overridden by a valid project pair is reported file by file, with every runtime effect conditional
  const valid = makeRepo(); mkdirSync(join(valid, '.claude')); writeFileSync(join(valid, '.claude', 'settings.json'), JSON.stringify({ pluginConfigs: { [id]: { options: { warn_percent: 60, critical_percent: 90 } } } }));
  const ov = byId((await health(['--format', 'json', '--config-dir', badDir, '--store-dir', tmp('hc-nostore'), '--project', valid])).json, 'CFG-OPTIONS');
  assert.match(ov.summary, /in the user settings \(a --settings file or managed settings, not inspected here, could override a value\)/); assert.ok(!/is not what runs|uses its defaults instead/.test(JSON.stringify(ov)), 'no unconditional runtime claim');
  for (const e of ov.evidence.filter((x) => /percent|layout/.test(x))) assert.match(e, /if this (pair|value) is (the one )?in effect/, e);
  assert.match(ov.fix, /^Correct or remove the value in the named file/);
  assert.equal(readFileSync(join(badDir, 'settings.json'), 'utf8'), before, 'settings untouched');
  // Phase 4 finding: Claude Code does not read plugin options from project settings, so a project value is named as ignored, never validated as if it ran
  const proj = makeRepo(); mkdirSync(join(proj, '.claude')); writeFileSync(join(proj, '.claude', 'settings.local.json'), JSON.stringify({ pluginConfigs: { 'context-guardian@inline': { options: { history_turns: 9999 } } } }));
  const pr = await health(['--format', 'json', '--config-dir', cfgDir(), '--store-dir', tmp('hc-nostore'), '--project', proj]);
  const ign = byId(pr.json, 'CFG-OPTIONS-PROJECT'); assert.equal(ign.severity, 'LOW'); assert.match(ign.summary, /which Claude Code does not read/); assert.ok(ign.evidence.some((e) => /1 option\(s\) under context-guardian@inline in <project-1>/.test(e)));
  assert.ok(!JSON.stringify(pr.json).includes('9999 is outside'), 'an ignored value is not validated'); assert.equal(byId(pr.json, 'CFG-OPTIONS').status, 'NOT CHECKED');
  assert.equal(byId((await health(base(null, null))).json, 'CFG-OPTIONS').status, 'NOT CHECKED');
  const broken = tmp('hc-cfg'); writeFileSync(join(broken, 'settings.json'), '{ not json');
  assert.equal(byId((await health(['--format', 'json', '--config-dir', broken, '--store-dir', tmp('hc-nostore')])).json, 'CFG-OPTIONS-READ').status, 'UNKNOWN');
});

// ---- vNext Phase 5: Context Guardian's history store file ----
test('CG-HISTORY: absent, healthy, malformed, newer, unreadable history and a loose mode; nothing of the contents is printed', async () => {
  const withStore = (files) => { const d = cfgDir(); const s = join(d, 'plugins', 'store'); mkdirSync(s, { recursive: true }); for (const [n, [text, mode]] of Object.entries(files)) { writeFileSync(join(s, n), text, { mode }); chmodSync(join(s, n), mode); } return d; };
  const run = async (d) => (await health(['--format', 'json', '--config-dir', d, '--store-dir', tmp('hc-nostore')])).json
  assert.equal(byId(await run(cfgDir()), 'CG-HISTORY').status, 'NOT CHECKED')
  const rec = { id: 'a'.repeat(16) + '-1', project: 'b'.repeat(16), startedAt: 1, savedAt: 2, elapsedMs: 1, activeMs: 1, turns: 1, input: 1, cacheWrite: 1, output: 1, cacheRead: 1, compactions: 0 }
  const good = await run(withStore({ 'context-guardian_inline-abc.json': [JSON.stringify({ history: { v: 1, salt: 'c'.repeat(32), records: [rec, rec] } }), 0o600] }))
  const g = byId(good, 'CG-HISTORY'); assert.equal(g.status, 'VERIFIED'); assert.match(g.summary, /2 saved conversation\(s\), schema v1/); assert.match(g.summary, /mode 600/)
  assert.ok(!JSON.stringify(good).includes('a'.repeat(16)) && !JSON.stringify(good).includes('c'.repeat(32)), 'no id or salt is printed')
  const broken = byId(await run(withStore({ 'context-guardian_mkt-1.json': ['{"history": {"v": 1, ', 0o600] })), 'CG-HISTORY')
  assert.equal(broken.status, 'WARNING'); assert.equal(broken.severity, 'MEDIUM'); assert.match(broken.summary, /refuses every Context Guardian store call/); assert.match(broken.fix, /move the file away/)
  assert.equal(byId(await run(withStore({ 'context-guardian_x.json': ['{}', 0o600] })), 'CG-HISTORY').status, 'VERIFIED')
  assert.equal(byId(await run(withStore({ 'context-guardian_x.json': [JSON.stringify({ history: { v: 3 } }), 0o600] })), 'CG-HISTORY').status, 'UNKNOWN')
  const bad = byId(await run(withStore({ 'context-guardian_x.json': [JSON.stringify({ history: 'junk' }), 0o600] })), 'CG-HISTORY'); assert.equal(bad.severity, 'LOW')
  const loose = await run(withStore({ 'context-guardian_x.json': ['{}', 0o644] })); assert.equal(byId(loose, 'CG-HISTORY-MODE').severity, 'LOW')
  assert.equal(byId(await run(withStore({ 'other-plugin_x.json': ['{"history": 1}', 0o600] })), 'CG-HISTORY').status, 'NOT CHECKED', 'other plugins\' stores are not read')
})

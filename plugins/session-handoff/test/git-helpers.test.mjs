// The handoff path must never run a helper program that a repository's own git configuration names. `core.fsmonitor` can name one, and plain
// `git status` executes it. Every git call of the plugin goes through lib/git.mjs, which disables it; these tests run the real commands in a
// repository that configures such a helper and check that it is never invoked. Synthetic repositories in temp directories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, '..', 'scripts', 'handoff.mjs');
const GITLIB = join(HERE, '..', 'lib', 'git.mjs');
const tmp = (n) => realpathSync(mkdtempSync(join(tmpdir(), `${n}-`)));
const GITENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const clean = (extra = {}) => ({ PATH: process.env.PATH, HOME: tmp('gh-home'), ...extra });      // no GIT_CONFIG_* inherited: nothing but the plugin itself may disable the helper

function trappedRepo() {
  const repo = join(tmp('gh-repo'), 'proj'); mkdirSync(repo);
  const g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { ...clean(), ...GITENV } });
  g('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), 'one\n'); g('add', 'a.txt'); g('commit', '-q', '-m', 'synthetic'); writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n'); writeFileSync(join(repo, 'new.txt'), 'x\n');
  const dir = tmp('gh-hook'); const marker = join(dir, 'ran'); const hook = join(dir, 'fsmon.sh');
  writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 }); g('config', 'core.fsmonitor', hook);
  return { repo, marker };
}

test('precondition: plain git runs the repository\'s configured fsmonitor helper (so the tests below can detect it)', () => {
  const { repo, marker } = trappedRepo();
  execFileSync('git', ['-C', repo, 'status', '--porcelain'], { env: clean(), stdio: 'ignore' });
  assert.ok(existsSync(marker), 'plain git must run the helper, otherwise this protection cannot be tested here');
});

test('every handoff command (snapshot, create, resume, list, prune) leaves the repository\'s fsmonitor helper unexecuted and still works', () => {
  const { repo, marker } = trappedRepo(); const store = join(tmp('gh-store'), 'handoffs'); const env = clean({ SESSION_HANDOFF_DIR: store });
  const run = (args, input) => { if (existsSync(marker)) rmSync(marker); const r = spawnSync('node', [SCRIPT, ...args], { cwd: repo, env, input, encoding: 'utf8' }); assert.equal(r.status, 0, `${args[0]}: ${r.stderr}`); assert.ok(!existsSync(marker), `${args[0]} ran the repository's fsmonitor helper`); return r.stdout; };
  const snap = JSON.parse(run(['snapshot', '--json'])); assert.equal(snap.branch, 'main'); assert.equal(snap.fileCounts.total, 2);
  assert.match(run(['create', '--notes', '-'], 'task: synthetic\nnext: none\n'), /Handoff written/);
  assert.match(run(['resume']), /RESUME CHECK: CURRENT/);
  assert.match(run(['list']), /\.md/);
  assert.match(run(['prune', '--keep', '1']), /Removed 0 handoff/);
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n');                                         // drift is still detected, content-aware
  assert.match(run(['resume']), /RESUME CHECK: DRIFTED/);
});

test('the git module itself (sync and async) runs no repository helper', () => {
  const { repo, marker } = trappedRepo();
  const out = execFileSync('node', ['--input-type=module', '-e', `import { git, gitAsync } from '${GITLIB}'; const a = git(${JSON.stringify(repo)}, ['status', '--porcelain']); const b = await gitAsync(${JSON.stringify(repo)}, ['status', '--porcelain=v2', '--branch']); console.log(a.ok, b.ok, a.stdout.trim().split('\\n').length)`], { env: clean(), encoding: 'utf8' });
  assert.equal(out.trim(), 'true true 2'); assert.ok(!existsSync(marker), 'lib/git.mjs ran the repository\'s fsmonitor helper');
});

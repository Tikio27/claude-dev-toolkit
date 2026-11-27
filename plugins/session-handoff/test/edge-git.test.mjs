// M6 Tier A: git edge cases. Synthetic repositories in a private sandbox; no network, no real project, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox, gitIn, write, run, treeDigest, bigRepo, cleanup } from './helpers.mjs';

const NOTES = 'task: edge case check\nstatus: testing\nnext: carry on\n';
const create = (sb, cwd, extra = {}) => run(sb, ['create', '--notes', '-', '--cwd', cwd, '--json'], { input: NOTES, ...extra });
const resume = (sb, cwd, args = [], extra = {}) => run(sb, ['resume', '--cwd', cwd, '--json', ...args], extra);
const verdict = (r) => JSON.parse(r.stdout).verdict;
const checks = (r) => JSON.parse(r.stdout).checks.map((c) => c.message).join('\n');

function repo(sb, name = 'app') {
  const dir = join(sb.base, name);
  mkdirSync(dir);
  gitIn(sb.env, dir, 'init', '-q');
  write(dir, 'a.txt', 'one\n');
  gitIn(sb.env, dir, 'add', '.');
  gitIn(sb.env, dir, 'commit', '-qm', 'first');
  write(dir, 'b.txt', 'two\n');
  gitIn(sb.env, dir, 'add', '.');
  gitIn(sb.env, dir, 'commit', '-qm', 'second');
  return dir;
}

test('A1 linked worktree: same checkout is CURRENT; another worktree of the same history reports path drift; nothing is modified', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const main = repo(sb);
  const wtA = join(sb.base, 'wt-a'), wtB = join(sb.base, 'wt-b');
  gitIn(sb.env, main, 'worktree', 'add', '-q', '--detach', wtA);
  gitIn(sb.env, main, 'worktree', 'add', '-q', '--detach', wtB);
  write(wtA, 'wip.txt', 'work in progress\n');
  assert.equal(create(sb, wtA).code, 0)
  const before = { a: treeDigest(wtA), b: treeDigest(wtB), gitCommon: treeDigest(join(main, '.git')) };
  assert.equal(verdict(resume(sb, wtA)), 'CURRENT');
  const other = resume(sb, wtB);
  assert.equal(verdict(other), 'DRIFTED');
  assert.match(checks(other), /same repository at a different path/);
  assert.deepEqual({ a: treeDigest(wtA), b: treeDigest(wtB), gitCommon: treeDigest(join(main, '.git')) }, before, 'resume changed nothing');
});

test('A1b worktree on its own branch: resuming from the main checkout is STALE (branch changed)', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const main = repo(sb); const wt = join(sb.base, 'wt-feature');
  gitIn(sb.env, main, 'worktree', 'add', '-q', '-b', 'feature', wt);
  assert.equal(create(sb, wt).code, 0);
  const r = resume(sb, main);
  assert.equal(verdict(r), 'STALE'); assert.match(checks(r), /branch changed: recorded feature/);
});

test('A1c default store is per checkout path: a handoff made in a worktree is not found from the main checkout without --file', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const main = repo(sb); const wt = join(sb.base, 'wt-x');
  gitIn(sb.env, main, 'worktree', 'add', '-q', '--detach', wt);
  const own = { extraEnv: { SESSION_HANDOFF_DIR: '' } };           // default per-user store (sandboxed XDG_STATE_HOME)
  const made = JSON.parse(create(sb, wt, own).stdout);
  assert.equal(verdict(resume(sb, main, [], own)), 'NONE');
  assert.equal(verdict(resume(sb, main, ['--file', made.file], own)), 'STALE');   // explicit file works; detached vs main branch
});

test('A2 detached HEAD: CURRENT while unchanged; STALE after checking out a branch or an older commit', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = repo(sb);
  gitIn(sb.env, dir, 'checkout', '-q', '--detach');
  const made = JSON.parse(create(sb, dir).stdout);
  assert.match(made.repo, /@detached/);
  assert.equal(verdict(resume(sb, dir)), 'CURRENT');
  gitIn(sb.env, dir, 'checkout', '-q', 'main');
  assert.equal(verdict(resume(sb, dir)), 'STALE');
  gitIn(sb.env, dir, 'checkout', '-q', '--detach', 'HEAD~1');
  const older = resume(sb, dir);
  assert.equal(verdict(older), 'STALE'); assert.match(checks(older), /history diverged/);
});

test('A3 submodule: recorded as a changed path, contents never read or stored, dirty submodule detected as drift', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const lib = repo(sb, 'lib-src');
  const dir = repo(sb, 'host');
  gitIn(sb.env, dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'libs/sub');
  gitIn(sb.env, dir, 'commit', '-qm', 'add submodule');
  assert.equal(create(sb, dir).code, 0);
  assert.equal(verdict(resume(sb, dir)), 'CURRENT');
  write(join(dir, 'libs/sub'), 'a.txt', 'SUBMODULE-CONTENT-MARKER changed\n');
  const dirty = resume(sb, dir);
  assert.equal(verdict(dirty), 'DRIFTED'); assert.match(checks(dirty), /libs\/sub/);
  const made = JSON.parse(create(sb, dir).stdout);
  const md = readFileSync(made.file, 'utf8');
  assert.match(md, /libs\/sub/); assert.ok(!md.includes('SUBMODULE-CONTENT-MARKER'), 'submodule file content is never recorded');
});

test('A3b documented limit: further edits inside an already-dirty submodule are not detected as drift (only clean to dirty is)', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const lib = repo(sb, 'lib-src'); const dir = repo(sb, 'host');
  gitIn(sb.env, dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'libs/sub');
  gitIn(sb.env, dir, 'commit', '-qm', 'add submodule');
  write(join(dir, 'libs/sub'), 'a.txt', 'dirty state A\n');
  assert.equal(create(sb, dir).code, 0);
  assert.equal(verdict(resume(sb, dir)), 'CURRENT');
  write(join(dir, 'libs/sub'), 'a.txt', 'dirty state B\n');
  assert.equal(verdict(resume(sb, dir)), 'CURRENT', 'known limit: submodule contents are not hashed; update docs and this test if that changes');
});

test('A4 Git LFS pointer file: recorded as an ordinary changed path; pointer content is not stored; works without git-lfs installed', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = repo(sb);
  const pointer = (oid, size) => `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${size}\n`;
  write(dir, '.gitattributes', '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  write(dir, 'asset.bin', pointer('a'.repeat(64), 111));
  gitIn(sb.env, dir, 'add', '.'); gitIn(sb.env, dir, 'commit', '-qm', 'lfs pointer');
  write(dir, 'asset.bin', pointer('b'.repeat(64), 222));
  const made = JSON.parse(create(sb, dir).stdout);
  const md = readFileSync(made.file, 'utf8');
  assert.equal(made.uncommittedFiles, 1); assert.match(md, /asset\.bin/); assert.ok(!md.includes('b'.repeat(64)) && !md.includes('git-lfs.github.com'));
  assert.equal(verdict(resume(sb, dir)), 'CURRENT');
  write(dir, 'asset.bin', pointer('c'.repeat(64), 333));
  assert.equal(verdict(resume(sb, dir)), 'DRIFTED');
});

test('A5 spaces, unicode and symlinks: recorded raw, never followed, no crash, CURRENT afterwards', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = repo(sb);
  write(dir, 'dir with space/fichier é.txt', 'x\n'); write(dir, '日本語/ファイル.txt', 'y\n'); write(dir, 'emoji-🙂.txt', 'z\n');
  const outside = join(sb.base, 'outside.txt'); writeFileSync(outside, 'OUTSIDE-TARGET-MARKER\n');
  symlinkSync(outside, join(dir, 'link-to-outside')); symlinkSync(join(sb.base, 'does-not-exist'), join(dir, 'dangling'));
  const made = JSON.parse(create(sb, dir).stdout);
  const md = readFileSync(made.file, 'utf8');
  for (const p of ['dir with space/fichier é.txt', '日本語/ファイル.txt', 'emoji-🙂.txt', 'link-to-outside', 'dangling']) assert.ok(md.includes(p), p);
  assert.ok(!md.includes('OUTSIDE-TARGET-MARKER'), 'a symlink target is not read'); assert.equal(made.uncommittedFiles, 5);
  assert.equal(verdict(resume(sb, dir)), 'CURRENT');
});

test('A6 file list truncation: listed rows are capped, counts stay exact, and drift beyond the cap is still detected', (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = repo(sb);
  for (let i = 0; i < 150; i++) write(dir, `gen/f${String(i).padStart(3, '0')}.txt`, `v${i}\n`);
  const made = JSON.parse(create(sb, dir).stdout);
  const full = readFileSync(made.file, 'utf8'), md = full.slice(0, full.lastIndexOf('<!-- session-handoff:meta'));   // the visible handoff; the machine trailer keeps every path for the comparison
  assert.equal(made.uncommittedFiles, 150);
  assert.equal(md.split('\n').filter((l) => /^\| `gen\/f/.test(l)).length, 60); assert.match(md, /…and 90 more files/); assert.match(md, /150 files \(0 staged, 0 unstaged, 150 untracked\)/);
  assert.ok(!md.includes('gen/f149.txt'), 'a row beyond the cap is not listed');
  assert.ok(full.includes('"path":"gen/f149.txt"'), 'but the trailer records it, so drift there is detected');
  assert.equal(verdict(resume(sb, dir)), 'CURRENT');
  write(dir, 'gen/f149.txt', 'changed after the handoff\n');                  // not in the listed rows
  const r = resume(sb, dir); assert.equal(verdict(r), 'DRIFTED'); assert.match(checks(r), /same files, different content|newly changed/);
  for (let i = 0; i < 30; i++) write(dir, `more/m${i}.txt`, 'm\n');
  assert.match(checks(resume(sb, dir)), /newly changed: .*\(\+20\)/);          // resume names at most 10 and counts the rest
});

test('A7 large repository (10,200 tracked files): exact counts, capped list, drift detected, nothing modified', { timeout: 300_000 }, (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const dir = bigRepo(sb, 10_200);
  assert.equal(gitIn(sb.env, dir, 'ls-files').split('\n').length, 10_200);
  for (let i = 0; i < 120; i++) write(dir, `d${String(i % 100).padStart(3, '0')}/f${i}.txt`, `edited ${i}\n`);
  for (let i = 0; i < 30; i++) write(dir, `fresh/n${i}.txt`, 'n\n');
  const index = () => readFileSync(join(dir, '.git', 'index')).toString('hex').length;
  const idx0 = index(), status0 = gitIn(sb.env, dir, 'status', '--porcelain');
  const made = JSON.parse(create(sb, dir).stdout);
  const md = readFileSync(made.file, 'utf8');
  assert.equal(made.uncommittedFiles, 150); assert.match(md, /150 files \(0 staged, 120 unstaged, 30 untracked\)/); assert.match(md, /…and 90 more files/);
  assert.equal(verdict(resume(sb, dir)), 'CURRENT');
  assert.equal(index(), idx0, 'index untouched'); assert.equal(gitIn(sb.env, dir, 'status', '--porcelain'), status0);
  write(dir, 'd005/f5.txt', 'edited again\n');
  assert.equal(verdict(resume(sb, dir)), 'DRIFTED');
  assert.ok(readdirSync(join(sb.base, 'handoffs')).length >= 1);
});

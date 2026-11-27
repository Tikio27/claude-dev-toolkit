import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox, sampleRepo, run, gitIn, write, treeDigest, SAMPLE_NOTES } from './helpers.mjs';

const create = (sb, cwd, notes = SAMPLE_NOTES, extra) => // JSON input path
  run(sb, ['create', '--notes', '-', '--json'], { cwd, input: JSON.stringify(notes), ...extra });
const resume = (sb, cwd, extra = []) => JSON.parse(run(sb, ['resume', '--json', ...extra], { cwd }).stdout);

test('create: records repo state, preserves the repository byte-for-byte, leaks no secrets', () => {
  const sb = sandbox();
  const repo = sampleRepo(sb);
  // The test's own `git status` may refresh the index, so it runs before the digest.
  const statusBefore = gitIn(sb.env, repo, 'status', '--porcelain=v1');
  const before = treeDigest(repo);

  const r = create(sb, repo);
  assert.equal(r.code, 0, r.stderr);
  const res = JSON.parse(r.stdout);

  // Repository untouched: working tree, index, refs, objects.
  assert.equal(treeDigest(repo), before, 'repository bytes changed');
  assert.equal(gitIn(sb.env, repo, 'status', '--porcelain=v1'), statusBefore);

  const md = readFileSync(res.file, 'utf8');
  // Content checks.
  assert.match(md, /# Session handoff: sample-app @ main/);
  assert.match(md, /`src\/math\.js` \| modified \(staged\) \+ modified \(unstaged\) \| \+1 −0 \| \+1 −0/);
  assert.match(md, /`src\/new-feature\.js` \| untracked/);
  assert.match(md, /`\.env` \| untracked · sensitive, contents not inspected/);
  assert.match(md, /Write tests for mul\(\)/);
  assert.match(md, /Verified in the previous session[\s\S]*node --test/);
  assert.match(md, /Unverified[\s\S]*npm run lint/);
  assert.match(md, /initial commit/);
  // Secrets: neither the .env contents nor secrets typed into the notes.
  for (const s of ['hunter2-super-secret', 'sk_live_abcdefghijklmnop1234', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'])
    assert.ok(!md.includes(s), `secret leaked: ${s}`);
  assert.ok(res.redactions >= 2);
  // No file contents leak into the handoff.
  assert.ok(!md.includes('a * b'));
  // Private file.
  assert.equal(statSync(res.file).mode & 0o777, 0o600);
  // Overhead is reported.
  assert.ok(res.overhead.totalMs >= 0 && res.overhead.handoffBytes > 0 && res.overhead.handoffTokensEst > 0);
});

test('resume: CURRENT when nothing changed, and resume itself changes nothing', () => {
  const sb = sandbox();
  const repo = sampleRepo(sb);
  create(sb, repo);
  const before = treeDigest(repo);
  const r = resume(sb, repo);
  assert.equal(r.verdict, 'CURRENT', JSON.stringify(r.checks));
  assert.match(r.markdown, /## Next steps/);
  assert.ok(!r.markdown.includes('session-handoff:meta'));
  assert.equal(treeDigest(repo), before);
});

test('resume: DRIFTED on a new commit and on changed uncommitted work', () => {
  const sb = sandbox();
  const repo = sampleRepo(sb);
  create(sb, repo);
  write(repo, 'src/other.js', 'x\n');
  let r = resume(sb, repo);
  assert.equal(r.verdict, 'DRIFTED');
  assert.ok(r.checks.some((c) => c.id === 'worktree' && c.message.includes('src/other.js')));

  gitIn(sb.env, repo, 'add', 'src/other.js');
  gitIn(sb.env, repo, 'commit', '-qm', 'more');
  r = resume(sb, repo);
  assert.equal(r.verdict, 'DRIFTED');
  assert.ok(r.checks.some((c) => c.id === 'head' && /1 new commit/.test(c.message)));
});

test('resume: STALE on branch switch and on rewritten history', () => {
  const sb = sandbox();
  const repo = sampleRepo(sb);
  gitIn(sb.env, repo, 'stash', '-u', '-q'); // clean tree so we can move around
  write(repo, 'a.txt', '1\n'); gitIn(sb.env, repo, 'add', 'a.txt'); gitIn(sb.env, repo, 'commit', '-qm', 'second');
  create(sb, repo);
  gitIn(sb.env, repo, 'checkout', '-q', '-b', 'other');
  assert.equal(resume(sb, repo).verdict, 'STALE');
  gitIn(sb.env, repo, 'checkout', '-q', 'main');
  gitIn(sb.env, repo, 'reset', '-q', '--hard', 'HEAD~1');
  write(repo, 'b.txt', '2\n'); gitIn(sb.env, repo, 'add', 'b.txt'); gitIn(sb.env, repo, 'commit', '-qm', 'diverged');
  const r = resume(sb, repo);
  assert.equal(r.verdict, 'STALE');
  assert.ok(r.checks.some((c) => /diverged|no longer exists/.test(c.message)));
});

test('resume: MISMATCH when the handoff belongs to another repository', () => {
  const sb = sandbox();
  const a = sampleRepo(sb, 'repo-a');
  const b = join(sb.base, 'repo-b'); mkdirSync(b);
  gitIn(sb.env, b, 'init', '-q');
  write(b, 'other.txt', 'unrelated history\n'); gitIn(sb.env, b, 'add', '.'); gitIn(sb.env, b, 'commit', '-qm', 'unrelated');
  const file = JSON.parse(create(sb, a).stdout).file;
  const r = resume(sb, b, ['--file', file]);
  assert.equal(r.verdict, 'MISMATCH');
});

test('resume: a clone at another path (shared history) is DRIFTED, not CURRENT', () => {
  const sb = sandbox();
  const a = sampleRepo(sb, 'repo-a');
  const file = JSON.parse(create(sb, a).stdout).file;
  const clone = join(sb.base, 'clone');
  gitIn(sb.env, sb.base, 'clone', '-q', a, clone);
  const r = resume(sb, clone, ['--file', file]);
  assert.equal(r.verdict, 'DRIFTED');
  assert.ok(r.checks.some((c) => c.id === 'root' && /different path/.test(c.message)));
});

test('works outside git and in an empty repository', () => {
  const sb = sandbox();
  const plain = join(sb.base, 'plain'); mkdirSync(plain);
  writeFileSync(join(plain, 'pyproject.toml'), '[project]\n');
  let r = create(sb, plain, { task: 'non-git task' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(readFileSync(JSON.parse(r.stdout).file, 'utf8'), /not a git repository/);
  assert.equal(resume(sb, plain).verdict, 'CURRENT');

  const empty = join(sb.base, 'empty'); mkdirSync(empty);
  gitIn(sb.env, empty, 'init', '-q');
  write(empty, 'main.go', 'package main\n');
  r = create(sb, empty, { task: 'unborn branch' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(readFileSync(JSON.parse(r.stdout).file, 'utf8'), /no commits yet/);
});

test('in-progress merge is detected', () => {
  const sb = sandbox();
  const repo = join(sb.base, 'm'); mkdirSync(repo);
  gitIn(sb.env, repo, 'init', '-q');
  write(repo, 'f', 'base\n'); gitIn(sb.env, repo, 'add', '.'); gitIn(sb.env, repo, 'commit', '-qm', 'base');
  gitIn(sb.env, repo, 'checkout', '-qb', 'x'); write(repo, 'f', 'x\n'); gitIn(sb.env, repo, 'commit', '-qam', 'x');
  gitIn(sb.env, repo, 'checkout', '-q', 'main'); write(repo, 'f', 'm\n'); gitIn(sb.env, repo, 'commit', '-qam', 'm');
  try { gitIn(sb.env, repo, 'merge', 'x'); } catch { /* conflict expected */ }
  const file = JSON.parse(create(sb, repo, { task: 'resolve merge' }).stdout).file;
  const md = readFileSync(file, 'utf8');
  assert.match(md, /In-progress operation \| merge/);
  assert.match(md, /`f` \| conflicted/);
});

test('retention, private store, invalid input and usage errors', () => {
  const sb = sandbox();
  const repo = sampleRepo(sb);
  for (let i = 0; i < 4; i++) create(sb, repo, { task: `t${i}` }, { extraEnv: { SESSION_HANDOFF_KEEP: '2' } });
  const dir = join(sb.base, 'handoffs');
  assert.equal(readdirSync(dir).length, 2);
  assert.equal(statSync(dir).mode & 0o777, 0o700);

  assert.equal(run(sb, ['create', '--notes', '-'], { cwd: repo, input: 'not json' }).code, 2);
  assert.equal(run(sb, ['create', '--notes', '-'], { cwd: repo, input: '{"progress":[]}' }).code, 2);
  assert.equal(run(sb, ['bogus']).code, 2);
  assert.equal(run(sb, ['create']).code, 2);
});

test('handoff store inside the repository is excluded from its own snapshot', () => {
  const sb = sandbox();
  const repo = sampleRepo(sb);
  const storeDir = join(repo, '.handoffs');
  create(sb, repo, SAMPLE_NOTES, { extraEnv: { SESSION_HANDOFF_DIR: storeDir } });
  const r = JSON.parse(run(sb, ['resume', '--json'], { cwd: repo, extraEnv: { SESSION_HANDOFF_DIR: storeDir } }).stdout);
  assert.equal(r.verdict, 'CURRENT', JSON.stringify(r.checks));
  rmSync(storeDir, { recursive: true });
});

test('project config file is honoured and default store is per-user, outside the repo', () => {
  const sb = sandbox();
  const repo = sampleRepo(sb);
  write(repo, '.claude/session-handoff.json', JSON.stringify({ maxFiles: 1, sensitivePaths: ['new-feature'] }));
  const r = run(sb, ['create', '--notes', '-', '--json'], { cwd: repo, input: JSON.stringify({ task: 't' }), extraEnv: { SESSION_HANDOFF_DIR: '' } });
  const res = JSON.parse(r.stdout);
  assert.ok(res.file.startsWith(join(sb.base, 'state', 'claude-dev-toolkit', 'handoffs')), res.file);
  const md = readFileSync(res.file, 'utf8');
  assert.match(md, /more files/);
});

test('renames, paths with spaces, deletions and detached HEAD are recorded', () => {
  const sb = sandbox();
  const repo = sampleRepo(sb);
  write(repo, 'docs/old name.md', 'hello\n'); write(repo, 'gone.txt', 'bye\n');
  gitIn(sb.env, repo, 'add', '-A'); gitIn(sb.env, repo, 'commit', '-qm', 'docs');
  gitIn(sb.env, repo, 'mv', 'docs/old name.md', 'docs/new name.md');
  rmSync(join(repo, 'gone.txt'));
  gitIn(sb.env, repo, 'checkout', '-q', '--detach');
  const res = JSON.parse(create(sb, repo, { task: 'rename' }).stdout);
  const md = readFileSync(res.file, 'utf8');
  assert.match(md, /`docs\/old name\.md → docs\/new name\.md` \| renamed \(staged\)/);
  assert.match(md, /`gone\.txt` \| deleted \(unstaged\)/);
  assert.match(md, /Session handoff: sample-app @ detached/);
  assert.equal(resume(sb, repo).verdict, 'CURRENT');
});

test('line-format notes via stdin produce the same handoff sections', () => {
  const sb = sandbox();
  const repo = sampleRepo(sb);
  const r = run(sb, ['create', '--notes', '-', '--json'], { cwd: repo, input: 'task: Line format task\nnext: Step one\nvalidation: node --test | 1 passed | exit 0\nnote: key is API_TOKEN=abcdef123456\n' });
  assert.equal(r.code, 0, r.stderr);
  const md = readFileSync(JSON.parse(r.stdout).file, 'utf8');
  assert.match(md, /## Task\n\nLine format task/);
  assert.match(md, /1\. Step one/);
  assert.match(md, /Verified in the previous session[\s\S]*node --test/);
  assert.ok(!md.includes('abcdef123456'));
});

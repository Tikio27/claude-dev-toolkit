// Deterministic, read-only snapshot of a working directory's repository state.
// Never reads file contents into the output: only paths, status codes, line
// counts and a one-way fingerprint of the uncommitted changes.
//
// Cost: one `rev-parse`, then six independent git reads run concurrently.
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { gitAsync } from './git.mjs';
import { isSensitivePath, redactText } from './redact.mjs';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color'];

const STACK_MARKERS = {
  'package.json': 'node', 'deno.json': 'deno', 'bun.lockb': 'bun', 'pyproject.toml': 'python',
  'requirements.txt': 'python', 'setup.py': 'python', 'Pipfile': 'python', 'go.mod': 'go',
  'Cargo.toml': 'rust', 'pom.xml': 'java-maven', 'build.gradle': 'java-gradle',
  'build.gradle.kts': 'kotlin-gradle', 'Gemfile': 'ruby', 'composer.json': 'php',
  'mix.exs': 'elixir', 'Package.swift': 'swift', 'pubspec.yaml': 'dart', 'CMakeLists.txt': 'cmake',
  'Makefile': 'make', 'Dockerfile': 'docker', 'flake.nix': 'nix',
};

function detectStack(root) {
  return Object.entries(STACK_MARKERS).filter(([f]) => existsSync(join(root, f))).map(([f, s]) => ({ file: f, stack: s }));
}

// Parses `git status --porcelain=v2 -z --branch --show-stash`.
export function parseStatusV2(raw) {
  const t = raw.split('\0');
  const head = { oid: null, branch: null, upstream: null, ahead: null, behind: null, stash: 0 };
  const entries = [];
  for (let i = 0; i < t.length; i++) {
    const line = t[i];
    if (!line) continue;
    if (line.startsWith('# ')) {
      const [, key, ...rest] = line.split(' ');
      const val = rest.join(' ');
      if (key === 'branch.oid') head.oid = val === '(initial)' ? null : val;
      else if (key === 'branch.head') head.branch = val === '(detached)' ? null : val;
      else if (key === 'branch.upstream') head.upstream = val;
      else if (key === 'branch.ab') { const m = val.match(/\+(\d+) -(\d+)/); if (m) { head.ahead = +m[1]; head.behind = +m[2]; } }
      else if (key === 'stash') head.stash = Number(val);
      continue;
    }
    const kind = line[0];
    if (kind === '?') { entries.push({ kind, x: '?', y: '?', path: line.slice(2) }); continue; }
    if (kind === '!') continue;
    const f = line.split(' ');
    // 1 XY sub mH mI mW hH hI path | 2 XY sub mH mI mW hH hI Xscore path\0orig | u XY sub m1 m2 m3 mW h1 h2 h3 path
    const fixed = kind === '1' ? 8 : kind === '2' ? 9 : 10;
    const e = { kind, x: f[1][0].replace('.', ' '), y: f[1][1].replace('.', ' '), sub: f[2], mW: kind === 'u' ? f[6] : f[5],
      hI: kind === 'u' ? null : f[7], path: f.slice(fixed).join(' ') };
    if (kind === '2') e.from = t[++i];
    entries.push(e);
  }
  return { head, entries };
}

function parseNumstatZ(raw) {
  const t = raw.split('\0');
  const map = new Map();
  for (let i = 0; i < t.length; i++) {
    if (!t[i]) continue;
    const [a, d, p] = t[i].split('\t');
    let path = p;
    if (p === '') { i++; path = t[++i]; } // rename: "a\td\t" old new
    const bin = a === '-';
    map.set(path, { added: bin ? null : Number(a), deleted: bin ? null : Number(d), binary: bin });
  }
  return map;
}

function describe(x, y) {
  if (x === '?') return 'untracked';
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'conflicted';
  const names = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type-changed' };
  const staged = names[x], unstaged = names[y];
  if (staged && unstaged) return `${staged} (staged) + ${unstaged} (unstaged)`;
  if (staged) return `${staged} (staged)`;
  return `${unstaged ?? 'changed'} (unstaged)`;
}

const OPS = { 'rebase-merge': 'rebase', 'rebase-apply': 'rebase/am', MERGE_HEAD: 'merge', CHERRY_PICK_HEAD: 'cherry-pick', REVERT_HEAD: 'revert', BISECT_LOG: 'bisect' };

/** The repository state could not be read (git cannot run, or the repository is damaged). Distinct from "this directory is not a repository". */
export class RepoUnreadable extends Error {}
const hasGitEntryAbove = (dir) => { for (let d = dir; ; d = dirname(d)) { if (existsSync(join(d, '.git'))) return true; if (dirname(d) === d) return false; } };   // this directory and its ancestors only

export async function takeSnapshot(cwd, cfg = {}) {
  const t0 = performance.now();
  const extra = cfg.sensitiveRegexes || [];
  const generatedAt = new Date().toISOString();
  const rp = await gitAsync(cwd, ['rev-parse', '--show-toplevel', '--absolute-git-dir']);
  if (!rp.ok) {
    // Only git's own "not a git repository", with no .git entry in this directory or above it, means "not a repository". Anything else
    // (git missing, unreadable output, a damaged .git, ownership refusals) must not be recorded as a repository-free handoff.
    if (rp.spawnError) throw new RepoUnreadable(`git could not be run (${rp.spawnError}); the repository state cannot be read, so nothing was recorded or checked`);
    if (!/not a git repository/i.test(rp.stderr) || hasGitEntryAbove(cwd)) throw new RepoUnreadable(`git could not read this repository (exit ${rp.code}: ${rp.stderr.split('\n')[0].slice(0, 120) || 'no message'}); nothing was recorded or checked`);
    return { schema: 1, generatedAt, isRepo: false, root: cwd, name: basename(cwd), stack: detectStack(cwd), ms: Math.round(performance.now() - t0) };
  }
  const [top, gitDir] = rp.stdout.trim().split('\n');
  const storeRel = cfg.storeDir ? relative(top, cfg.storeDir) : null;
  const inStore = (p) => storeRel && !storeRel.startsWith('..') && !storeRel.startsWith(sep) && (p === storeRel || p.startsWith(storeRel + '/'));

  const [st, stagedRaw, unstagedRaw, roots, remotesRaw, log] = await Promise.all([
    gitAsync(top, ['status', '--porcelain=v2', '-z', '--branch', '--show-stash', '--untracked-files=all']),
    gitAsync(top, ['diff', '--cached', '--numstat', '-z', ...DIFF_FLAGS]),
    gitAsync(top, ['diff', '--numstat', '-z', ...DIFF_FLAGS]),
    gitAsync(top, ['rev-list', '--max-parents=0', 'HEAD']),
    gitAsync(top, ['remote', '-v']),
    gitAsync(top, ['log', '-5', '--format=%h%x09%cI%x09%s']),
  ]);
  if (!st.ok) throw new RepoUnreadable(`git status failed (${st.spawnError || 'exit ' + st.code}); the repository state cannot be read, so nothing was recorded or checked`);
  const { head, entries: all } = parseStatusV2(st.stdout);
  const entries = all.filter((e) => !inStore(e.path));
  const staged = parseNumstatZ(stagedRaw.stdout);
  const unstaged = parseNumstatZ(unstagedRaw.stdout);

  const files = entries.map((e) => {
    const sensitive = isSensitivePath(e.path, extra) || (e.from && isSensitivePath(e.from, extra));
    const f = { path: e.path, state: describe(e.x, e.y), code: `${e.x}${e.y}` };
    if (e.from) f.from = e.from;
    if (sensitive) { f.sensitive = true; return f; } // no line counts for sensitive paths
    const s = staged.get(e.path), u = unstaged.get(e.path);
    if (s) f.staged = s;
    if (u) f.unstaged = u;
    if (e.x === '?') { try { f.bytes = statSync(join(top, e.path)).size; } catch { /* vanished */ } }
    return f;
  }).map((f) => ({ ...f, path: redactText(f.path).text, ...(f.from ? { from: redactText(f.from).text } : {}) }));

  // Fingerprint of everything uncommitted: index blob ids come from status;
  // worktree content is hashed (never stored) for changed and untracked files.
  const toHash = entries.filter((e) => (e.kind === '?' || (e.y !== ' ' && e.y !== 'D')) && !e.path.endsWith('/') && (e.sub ?? 'N...').startsWith('N')).map((e) => e.path);
  const hashed = toHash.length ? (await gitAsync(top, ['hash-object', '--no-filters', '--stdin-paths'], { input: toHash.join('\n') + '\n' })).stdout : '';
  const fingerprint = sha256([
    head.oid || 'unborn',
    ...entries.map((e) => `${e.kind}${e.x}${e.y} ${e.mW ?? ''} ${e.hI ?? ''} ${e.from ?? ''}\t${e.path}`),
    toHash.join('\0'), hashed,
  ].join('\n')).slice(0, 16);

  const ops = Object.keys(OPS).filter((p) => existsSync(join(gitDir, p))).map((p) => OPS[p]);
  const recent = log.ok ? log.stdout.trim().split('\n').filter(Boolean)
    .map((l) => { const [sha, date, ...s] = l.split('\t'); return { sha, date, subject: redactText(s.join('\t')).text }; }) : [];
  const remotes = [...new Set(remotesRaw.stdout.split('\n').filter(Boolean).map((l) => l.replace(/\s+\((fetch|push)\)$/, '')))]
    .map((l) => redactText(l).text);
  const untracked = entries.filter((e) => e.kind === '?').length;

  return {
    schema: 1, generatedAt, isRepo: true, root: top, name: basename(top),
    branch: head.branch, detached: !head.branch && !!head.oid, head: head.oid, headShort: head.oid?.slice(0, 12) ?? null,
    upstream: head.upstream, ahead: head.ahead, behind: head.behind,
    rootCommits: roots.ok ? roots.stdout.trim().split('\n').filter(Boolean) : [],
    remotes, operation: ops.length ? [...new Set(ops)].join(', ') : null, stashCount: head.stash,
    files, fileCounts: {
      total: files.length,
      staged: entries.filter((e) => e.x !== ' ' && e.x !== '?').length,
      unstaged: entries.filter((e) => e.y !== ' ' && e.y !== '?').length,
      untracked,
      sensitive: files.filter((f) => f.sensitive).length,
    },
    fingerprint, recent, stack: detectStack(top), ms: Math.round(performance.now() - t0),
  };
}

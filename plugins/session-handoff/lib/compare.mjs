// Compares a recorded handoff with the repository as it is now.
// Verdicts, worst first:
//   MISMATCH  different repository (or not a repository): do not resume here
//   STALE     branch changed or recorded HEAD is not in current history
//   DRIFTED   same line of work, but new commits or different uncommitted changes
//   CURRENT   repository is exactly as recorded
import { git } from './git.mjs';
import { redactText, REDACTED } from './redact.mjs';

// Stored values are redacted (render.mjs), so compare and print them redacted.
const red = (s) => (typeof s === 'string' ? redactText(s).text : s);

/**
 * Same / different / unverifiable identity of a branch or path.
 *  - A stored value without the redaction marker is the real value (an ordinary name, or a handoff written before M6): compared exactly.
 *  - A stored value that carries the marker was altered by redaction (it looked like a secret). The original is gone and nothing derived from
 *    it is kept, so when the current value is also secret-shaped the two cannot be told apart: 'unverifiable', never 'same'.
 *  - If the current value is not secret-shaped it cannot be what was stored: 'different'.
 */
function identity(metaVal, snapVal) {
  if (metaVal == null || snapVal == null) return metaVal == null && snapVal == null ? 'same' : 'different';
  if (typeof metaVal !== 'string' || typeof snapVal !== 'string') return metaVal === snapVal ? 'same' : 'different';
  if (!metaVal.includes(REDACTED)) return metaVal === snapVal ? 'same' : 'different';
  if (red(snapVal) === snapVal) return 'different';
  return red(snapVal) === metaVal ? 'unverifiable' : 'different';
}
const UNVERIFIED = (what, recorded) => `UNVERIFIED: the recorded ${what} (${recorded}) was stored with part of its name hidden because it looks like a secret, so it cannot be confirmed to be the current one; confirm it yourself, or rename it so it does not look like a secret`;

const RANK = { CURRENT: 0, DRIFTED: 1, STALE: 2, MISMATCH: 3 };

export function compareState(meta, snap, { staleAfterHours = 72, now = Date.now() } = {}) {
  const checks = [];
  let verdict = 'CURRENT';
  const add = (level, id, message, v) => {
    checks.push({ level, id, message });
    if (v && RANK[v] > RANK[verdict]) verdict = v;
  };

  let unverified = false;
  const done = () => ({ verdict, checks: checks.map((c) => ({ ...c, message: red(c.message) })), unverified });

  const ageH = (now - Date.parse(meta.createdAt)) / 36e5;
  if (Number.isFinite(ageH)) {
    const age = ageH < 1 ? `${Math.round(ageH * 60)} min` : `${ageH.toFixed(1)} h`;
    add(ageH > staleAfterHours ? 'warn' : 'ok', 'age', `handoff is ${age} old${ageH > staleAfterHours ? ` (older than ${staleAfterHours} h)` : ''}`);
  }

  if (!meta.isRepo || !snap.isRepo) {
    if (meta.isRepo !== snap.isRepo) add('fail', 'repo', meta.isRepo ? 'handoff was recorded in a git repository; this directory is not one' : 'handoff was recorded outside git; this directory is a repository', 'MISMATCH');
    else {
      const id = identity(meta.root, snap.root);
      if (id === 'different') add('fail', 'root', `recorded in ${meta.root}, now in ${snap.root}`, 'MISMATCH');
      else if (id === 'unverifiable') { unverified = true; add('warn', 'root', UNVERIFIED('location', meta.root), 'DRIFTED'); }
      else add('info', 'repo', 'not a git repository: no change tracking available');
    }
    return done();
  }

  // Identity: root commits must overlap (works across clones and moved checkouts).
  if (meta.rootCommits.length && snap.rootCommits.length && !meta.rootCommits.some((c) => snap.rootCommits.includes(c))) {
    add('fail', 'identity', 'different repository (no shared root commit)', 'MISMATCH');
    return done();
  }
  // Another checkout of the same history does not hold the recorded uncommitted work.
  const rootId = identity(meta.root, snap.root);
  if (rootId === 'different') add('warn', 'root', `same repository at a different path: recorded ${meta.root}, now ${snap.root}; uncommitted work from the handoff may only exist there`, 'DRIFTED');
  else if (rootId === 'unverifiable') { unverified = true; add('warn', 'root', UNVERIFIED('path', meta.root), 'DRIFTED'); }
  else add('ok', 'root', 'same repository and path');

  const branchId = identity(meta.branch, snap.branch);
  if (branchId === 'different') add('fail', 'branch', `branch changed: recorded ${meta.branch ?? 'detached'}, now ${snap.branch ?? 'detached'}`, 'STALE');
  else if (branchId === 'unverifiable') { unverified = true; add('warn', 'branch', UNVERIFIED('branch', meta.branch), 'DRIFTED'); }
  else add('ok', 'branch', `branch ${snap.branch ?? 'detached'} matches`);

  if (meta.head && meta.head !== snap.head) {
    const exists = git(snap.root, ['cat-file', '-e', `${meta.head}^{commit}`], { allowFail: true }).ok;
    if (!exists) add('fail', 'head', `recorded HEAD ${meta.head.slice(0, 12)} no longer exists here`, 'STALE');
    else if (snap.head && git(snap.root, ['merge-base', '--is-ancestor', meta.head, snap.head], { allowFail: true }).ok) {
      const n = git(snap.root, ['rev-list', '--count', `${meta.head}..${snap.head}`]).stdout.trim();
      add('warn', 'head', `${n} new commit(s) since the handoff (${meta.head.slice(0, 12)} → ${snap.head.slice(0, 12)})`, 'DRIFTED');
    } else add('fail', 'head', `history diverged: recorded HEAD ${meta.head.slice(0, 12)} is not an ancestor of ${snap.head?.slice(0, 12) ?? 'unborn HEAD'} (reset, rebase or amend?)`, 'STALE');
  } else if (meta.head) add('ok', 'head', `HEAD ${meta.head.slice(0, 12)} matches`);

  if (meta.operation !== snap.operation) add('warn', 'operation', `in-progress operation changed: ${meta.operation ?? 'none'} → ${snap.operation ?? 'none'}`, 'DRIFTED');
  else if (snap.operation) add('warn', 'operation', `a ${snap.operation} is still in progress`);

  if (meta.fingerprint === snap.fingerprint) add('ok', 'worktree', 'uncommitted changes are identical to the handoff');
  else {
    const before = new Set(meta.files.map((f) => f.path));
    const now_ = new Set(snap.files.map((f) => f.path));
    const gone = [...before].filter((p) => !now_.has(p));
    const added = [...now_].filter((p) => !before.has(p));
    const parts = ['uncommitted changes differ from the handoff'];
    if (added.length) parts.push(`newly changed: ${added.slice(0, 10).join(', ')}${added.length > 10 ? ` (+${added.length - 10})` : ''}`);
    if (gone.length) parts.push(`no longer changed (committed or reverted): ${gone.slice(0, 10).join(', ')}${gone.length > 10 ? ` (+${gone.length - 10})` : ''}`);
    if (!added.length && !gone.length) parts.push('same files, different content');
    add('warn', 'worktree', parts.join('; '), 'DRIFTED');
  }
  return done();
}

export const VERDICT_ADVICE = {
  CURRENT: 'Repository matches the handoff. Safe to continue from "Next steps".',
  DRIFTED: 'Same line of work, but the repository changed since the handoff. Review the drift above before trusting the progress notes.',
  STALE: 'The handoff no longer describes this checkout. Do not act on it; ask the user how to proceed. Do not switch branches, reset, or stash on your own.',
  MISMATCH: 'This handoff belongs to a different repository or directory. Do not use it here.',
};

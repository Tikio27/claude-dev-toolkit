// Read-only git access. Every call disables optional locks so not even the
// index stat cache is refreshed: the working tree and .git stay byte-identical,
// and never runs a repository-configured fsmonitor helper.
import { execFileSync, execFile } from 'node:child_process';

const ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  LC_ALL: 'C',
};

// Commands this module may run. Anything that can write is absent on purpose.
const ALLOWED = new Set([
  'rev-parse', 'symbolic-ref', 'status', 'diff', 'log', 'rev-list', 'remote',
  'stash', 'hash-object', 'ls-files', 'merge-base', 'cat-file', 'config',
]);

function guard(args) {
  if (!ALLOWED.has(args[0])) throw new Error(`git ${args[0]} is not allowed (read-only module)`);
  if (args[0] === 'stash' && args[1] !== 'list') throw new Error('only `git stash list` is allowed');
  if (args[0] === 'hash-object' && args.includes('-w')) throw new Error('hash-object -w is not allowed');
  if (args[0] === 'config' && !args.includes('--get')) throw new Error('only `git config --get` is allowed');
  // `core.fsmonitor` can name a program that git then executes on `status`/`diff`: never run a helper that the repository under inspection configures.
  // (`-c` reaches git subprocesses too, for example the status of a submodule.)
  return ['--no-optional-locks', '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...args];
}

// Async variant so independent reads run concurrently. Resolves, never rejects.
export function gitAsync(cwd, args, { input } = {}) {
  const full = guard(args);
  return new Promise((res) => {
    const child = execFile('git', full, { cwd, env: ENV, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 }, (err, stdout, stderr) => {
      // `code` is git's exit status; `spawnError` is set when git could not be run at all (ENOENT, EACCES, output too large, …).
      res({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '', code: err ? (err.code ?? -1) : 0, spawnError: err && typeof err.code === 'string' ? err.code : undefined });
    });
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

export function git(cwd, args, { allowFail = false, input } = {}) {
  const full = guard(args);
  try {
    const stdout = execFileSync('git', full, {
      cwd, env: ENV, input, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { ok: true, stdout, code: 0 };
  } catch (err) {
    if (!allowFail) throw err;
    return { ok: false, stdout: err.stdout?.toString() ?? '', code: err.status ?? -1 };
  }
}

export const out = (cwd, args) => {
  const r = git(cwd, args, { allowFail: true });
  return r.ok ? r.stdout.trim() : null;
};

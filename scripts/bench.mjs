// Measures session-handoff's script overhead (wall time, handoff size) on
// disposable repositories of increasing size. Token figures are estimates
// (characters / 4), labelled as such; real model token usage is measured
// separately with `claude -p --output-format json` (see docs/RESULTS.md).
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'session-handoff', 'scripts', 'handoff.mjs');
const RUNS = Number(process.env.RUNS || 7);
const base = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-bench-')));
const env = {
  PATH: process.env.PATH, HOME: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'B', GIT_AUTHOR_EMAIL: 'b@example.invalid', GIT_COMMITTER_NAME: 'B', GIT_COMMITTER_EMAIL: 'b@example.invalid',
  SESSION_HANDOFF_DIR: join(base, 'store'), SESSION_HANDOFF_KEEP: '1000',
};
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env, stdio: 'ignore' });
const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const notes = JSON.stringify({ task: 'Benchmark task', status: 'In progress', next_steps: ['a', 'b', 'c'], progress: ['x', 'y'] });

function repo(tracked, modified, untracked) {
  const dir = join(base, `r-${tracked}-${modified}-${untracked}`);
  mkdirSync(join(dir, 'src'), { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  for (let i = 0; i < tracked; i++) writeFileSync(join(dir, 'src', `f${i}.js`), `export const v${i} = ${i};\n`.repeat(20));
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  for (let i = 0; i < modified; i++) writeFileSync(join(dir, 'src', `f${i}.js`), `export const v${i} = ${i + 1};\n`.repeat(21));
  for (let i = 0; i < untracked; i++) writeFileSync(join(dir, `new${i}.txt`), 'x\n');
  return dir;
}

function time(cwd, args, input) {
  const t = performance.now();
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env, input, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return { ms: performance.now() - t, out: r.stdout };
}

const rows = [];
for (const [t, m, u] of [[10, 3, 1], [200, 40, 10], [2000, 300, 100]]) {
  const dir = repo(t, m, u);
  const c = [], r = [];
  let last, read;
  for (let i = 0; i < RUNS; i++) {
    const res = time(dir, ['create', '--notes', '-', '--json'], notes);
    c.push(res.ms); last = JSON.parse(res.out);
    const rr = time(dir, ['resume']);
    r.push(rr.ms); read = rr.out;
  }
  rows.push({ repo: `${t} tracked / ${m} modified / ${u} untracked`, createMs: Math.round(median(c)), resumeMs: Math.round(median(r)),
    fileBytes: last.overhead.handoffBytes, readBytes: Buffer.byteLength(read), tokensEst: Math.ceil(read.length / 4) });
}
rmSync(base, { recursive: true, force: true });
console.log(`session-handoff overhead, median of ${RUNS} runs (process start included; tokens are chars/4 estimates)\n`);
console.log('| Repository | create (ms) | resume (ms) | file on disk (B) | resume output read by model (B) | ~tokens read (est.) |');
console.log('|---|---|---|---|---|---|');
for (const x of rows) console.log(`| ${x.repo} | ${x.createMs} | ${x.resumeMs} | ${x.fileBytes} | ${x.readBytes} | ${x.tokensEst} |`);

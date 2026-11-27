// M6 Tier A: performance on a synthetic repository of 10,200 tracked files. Skipped unless HANDOFF_PERF=1 (slow, timing-sensitive).
//   HANDOFF_PERF=1 [HANDOFF_PERF_OUT=/path/outside/the/repo/perf.json] node --test plugins/session-handoff/test/perf.test.mjs
// Each operation is a separate child process (wall clock, Node start-up included): 1 first run + 7 further runs, create and resume
// measured separately. Gate: EVERY run, including the first, completes within LIMIT_MS. The threshold is not relaxed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { sandbox, write, bigRepo, cleanup, CLI } from './helpers.mjs';

const LIMIT_MS = 2000, WARM_RUNS = 7, FILES = 10_200, CHANGED = 150;
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

test('P1 create and resume on 10,200 tracked files (150 uncommitted) each finish within 2 s, on every run', { skip: process.env.HANDOFF_PERF !== '1' && 'set HANDOFF_PERF=1', timeout: 600_000 }, (t) => {
  const sb = sandbox(); t.after(() => cleanup(sb));
  const buildStart = Date.now();
  const dir = bigRepo(sb, FILES);
  for (let i = 0; i < 120; i++) write(dir, `d${String(i % 100).padStart(3, '0')}/f${i}.txt`, `edited ${i}\n`);
  for (let i = 0; i < 30; i++) write(dir, `fresh/n${i}.txt`, 'n\n');
  const env = { ...sb.env, SESSION_HANDOFF_DIR: join(sb.base, 'handoffs') };
  const timed = (args, input) => {
    const t0 = process.hrtime.bigint();
    const r = spawnSync(process.execPath, [CLI, ...args, '--cwd', dir], { env, input, encoding: 'utf8' });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.equal(r.status, 0, `${args[0]} exited ${r.status}`);
    return ms;
  };
  const series = (args, input) => Array.from({ length: 1 + WARM_RUNS }, () => timed(args, input));
  const create = series(['create', '--notes', '-', '--json'], 'task: performance check\nstatus: measuring\n');
  const resume = series(['resume', '--json']);
  const stat = (a) => ({ first_ms: Math.round(a[0]), warm_min_ms: Math.round(Math.min(...a.slice(1))), warm_median_ms: Math.round(median(a.slice(1))), max_ms: Math.round(Math.max(...a)), runs_ms: a.map(Math.round) });
  const report = {
    thresholdMs: LIMIT_MS, runsPerOperation: 1 + WARM_RUNS,
    fixture: { trackedFiles: FILES, uncommittedFiles: CHANGED, buildSeconds: Math.round((Date.now() - buildStart) / 1000) },
    environment: {
      platform: `${os.platform()} ${os.release()} ${os.arch()}`, cpu: os.cpus()[0]?.model, cpus: os.cpus().length, memoryGB: Math.round(os.totalmem() / 2 ** 30),
      node: process.version, git: execFileSync('git', ['--version'], { encoding: 'utf8' }).trim(), volume: execFileSync('df', ['-P', sb.base], { encoding: 'utf8' }).trim().split('\n')[1].replace(sb.base, '<tmp>'),
      method: 'child process wall clock incl. Node start-up; first run follows fixture creation (OS file cache warm, not purged); fsmonitor off',
    },
    create: stat(create), resume: stat(resume),
  };
  console.log('PERF ' + JSON.stringify(report));
  if (process.env.HANDOFF_PERF_OUT) writeFileSync(process.env.HANDOFF_PERF_OUT, JSON.stringify(report, null, 2) + '\n');
  assert.ok(Math.max(...create) <= LIMIT_MS, `create max ${Math.round(Math.max(...create))} ms exceeds ${LIMIT_MS} ms`);
  assert.ok(Math.max(...resume) <= LIMIT_MS, `resume max ${Math.round(Math.max(...resume))} ms exceeds ${LIMIT_MS} ms`);
});

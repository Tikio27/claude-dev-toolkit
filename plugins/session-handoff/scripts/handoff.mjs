#!/usr/bin/env node
// session-handoff CLI. Read-only towards the repository; writes only to the
// handoff store. Usage: handoff.mjs <command> [options]   (see --help)
import { readFileSync, statSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../lib/config.mjs';
import { takeSnapshot } from '../lib/snapshot.mjs';
import { validateNotes, parseNotesText } from '../lib/notes.mjs';
import { redactDeep, redactText } from '../lib/redact.mjs';
import { renderHandoff, parseHandoff, validateMeta } from '../lib/render.mjs';
import { storeDirFor, legacyStoreDirFor, saveHandoff, listHandoffs, prune, readHandoff, byCreation } from '../lib/store.mjs';
import { compareState, VERDICT_ADVICE } from '../lib/compare.mjs';
import { out } from '../lib/git.mjs';

const HELP = `session-handoff: portable, repository-aware session handoffs

  handoff.mjs snapshot [--json]             Show the repository state a handoff would record
  handoff.mjs create --notes <file|->       Write a handoff (notes on stdin with "-")
  handoff.mjs resume [--file <path>]        Check drift, then print the latest handoff
  handoff.mjs list                          List handoffs for this repository
  handoff.mjs prune [--keep <n>]            Delete all but the newest n handoffs

Common options: --cwd <dir> (default: current directory), --json (machine output)
Notes, one "key: value" per line (repeat keys for lists; indent to continue a line):
  task (required), status, progress, decision (text | why), question, blocker,
  approval, next, validation (command | result | evidence), note
JSON is also accepted: task, status, progress[], decisions[], open_questions[], blockers[],
  pending_approvals[], next_steps[], validation[{command,result,evidence}], notes`;

// Anything printed or used in a stored name goes through the same redaction as the handoff itself.
const red = (s) => (typeof s === 'string' ? redactText(s).text : s);
const estTokens = (s) => Math.ceil(s.length / 4); // heuristic, ~4 chars/token; not a measurement

function context(cwd) {
  const top = out(cwd, ['rev-parse', '--show-toplevel']) || cwd;
  const cfg = loadConfig(top);
  return { top, cfg };
}

/** Reads and checks one stored handoff. Returns { meta, markdown } or { problem } (never throws). */
function loadHandoff(path) {
  let text;
  try { text = readHandoff(path); } catch (e) { return { problem: `could not be read (${e.code || 'error'})` }; }
  const { meta, markdown } = parseHandoff(text);
  if (!meta) return { problem: 'has no session-handoff metadata trailer' };
  const bad = validateMeta(meta);
  if (bad.length) return { problem: `has an unusable metadata trailer (${bad.join('; ')})` };
  return { meta, markdown };
}
/** Stored handoffs of this repository, newest first: the current store, plus the pre-M6 store filed under an unredacted secret-looking name (one fixed path). */
function storedFor(cfg, snap) {
  const dir = storeDirFor(cfg, snap.root, red(snap.name)); const legacy = legacyStoreDirFor(cfg, snap.root, snap.name, red(snap.name));
  return [...listHandoffs(dir), ...(legacy ? listHandoffs(legacy) : [])].sort((a, b) => byCreation(basename(a), basename(b))).reverse();
}

function readNotes(src) {
  const raw = src === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(src), 'utf8');
  const r = parseNotesText(raw);
  if (r.error) throw new UsageError(r.error);
  return r;
}

class UsageError extends Error {}

async function cmdSnapshot({ cwd, json }) {
  const { cfg } = context(cwd);
  const snap = await takeSnapshot(cwd, cfg);
  if (json) return console.log(JSON.stringify(redactDeep(snap), null, 2));
  if (!snap.isRepo) return console.log(red(`${snap.root}: not a git repository`));
  console.log(red(`${snap.name} @ ${snap.branch ?? 'detached'}`) + ` ${snap.headShort ?? '(no commits)'}  ` +
    `${snap.fileCounts.total} uncommitted (${snap.fileCounts.staged} staged, ${snap.fileCounts.unstaged} unstaged, ${snap.fileCounts.untracked} untracked)` +
    `${snap.operation ? `  [${snap.operation} in progress]` : ''}  fingerprint ${snap.fingerprint}  (${snap.ms} ms)`);
  for (const f of snap.files.slice(0, cfg.maxFiles)) console.log(`  ${f.code} ${f.from ? `${f.from} -> ` : ''}${f.path}${f.sensitive ? '  [sensitive]' : ''}`);
}

async function cmdCreate({ cwd, notes: notesSrc, json, dryRun }) {
  if (!notesSrc) throw new UsageError('create needs --notes <file|->');
  const t0 = performance.now();
  const { cfg } = context(cwd);
  const tally = { count: 0, kinds: new Set() };
  const parsed = readNotes(notesSrc);
  const v = validateNotes(redactDeep(parsed.notes, tally));
  v.warnings.unshift(...parsed.warnings);
  if (!v.ok) throw new UsageError(`invalid notes:\n  - ${v.errors.join('\n  - ')}`);
  const snap = await takeSnapshot(cwd, cfg);
  const { markdown, redactions } = renderHandoff(snap, v.notes, { maxFiles: cfg.maxFiles });
  const dir = storeDirFor(cfg, snap.root, red(snap.name));
  const file = dryRun ? null : saveHandoff(dir, snap.generatedAt, red(snap.branch), markdown);
  const pruned = dryRun ? [] : prune(dir, cfg.keep);
  const loose = [];
  if (!dryRun && process.platform !== 'win32') { try { const m = statSync(dir).mode & 0o077; if (m) loose.push(`the handoff store is accessible to other users (mode ${(statSync(dir).mode & 0o777).toString(8)}); handoffs hold paths and commit subjects`); } catch { /* unreadable: nothing to report */ } }
  const result = {
    file, repo: red(snap.isRepo ? `${snap.name}@${snap.branch ?? 'detached'} ${snap.headShort ?? ''}`.trim() : snap.root),
    uncommittedFiles: snap.fileCounts?.total ?? null, fingerprint: snap.fingerprint ?? null,
    redactions: tally.count + redactions, redactionKinds: [...tally.kinds],
    pruned: pruned.length, warnings: [...cfg.warnings, ...v.warnings, ...loose].map(red),
    overhead: { snapshotMs: snap.ms, totalMs: Math.round(performance.now() - t0), handoffBytes: Buffer.byteLength(markdown), handoffTokensEst: estTokens(markdown) },
  };
  if (dryRun) { process.stdout.write(markdown); return; }
  if (json) return console.log(JSON.stringify(result, null, 2));
  console.log(`Handoff written: ${file}`);
  console.log(`  ${result.repo}, ${result.uncommittedFiles ?? 0} uncommitted files, fingerprint ${result.fingerprint ?? 'n/a'}`);
  console.log(`  ${result.overhead.handoffBytes} bytes (~${result.overhead.handoffTokensEst} tokens, estimated), ${result.overhead.totalMs} ms`);
  if (result.redactions) console.log(`  ${result.redactions} secret-like value(s) redacted (${result.redactionKinds.join(', ') || 'final pass'})`);
  if (result.pruned) console.log(`  pruned ${result.pruned} old handoff(s)`);
  for (const w of result.warnings) console.log(`  warning: ${w}`);
  console.log('Resume in a fresh session with: /session-handoff:resume');
}

async function cmdResume({ cwd, file, json }) {
  const t0 = performance.now();
  const { cfg } = context(cwd);
  const snap = await takeSnapshot(cwd, cfg);
  let path, loaded; const skipped = [];
  if (file) {
    path = resolve(file); loaded = loadHandoff(path);
    if (loaded.problem) throw new UsageError(`${red(path)} ${loaded.problem}`);
  } else {
    const all = storedFor(cfg, snap);
    for (const candidate of all) { const r = loadHandoff(candidate); if (r.problem) { skipped.push({ file: basename(candidate), problem: r.problem }); continue; } path = candidate; loaded = r; break; }
    if (!path && all.length === 0) {
      const msg = `No handoff found for ${red(snap.root)}. Create one with /session-handoff:handoff, or pass --file.`;
      if (json) console.log(JSON.stringify({ verdict: 'NONE', message: msg })); else console.log(msg);
      return 0;
    }
    if (!path) throw new UsageError(`none of the ${all.length} stored handoff(s) is usable (newest: ${skipped[0].file} ${skipped[0].problem}); pass --file <path> to use a specific one`);
  }
  const { meta, markdown } = loaded;
  const { verdict, checks, unverified } = compareState(meta, snap, { staleAfterHours: cfg.staleAfterHours });
  const advice = VERDICT_ADVICE[verdict] + (unverified ? ' Part of the identity could not be verified (see the UNVERIFIED line): confirm it before relying on the notes.' : '');
  const overhead = { totalMs: Math.round(performance.now() - t0), outputTokensEst: estTokens(markdown) };
  if (json) return console.log(JSON.stringify({ file: path, verdict, advice, ...(unverified ? { unverified: true } : {}), checks, overhead, ...(skipped.length ? { skipped } : {}), markdown }, null, 2));
  const icon = { ok: '✓', info: '·', warn: '!', fail: '✗' };
  console.log(`RESUME CHECK: ${verdict}`);
  console.log(`handoff: ${red(path)}`);
  if (skipped.length) console.log(`  ! skipped ${skipped.length} newer stored handoff(s) that could not be used: ${skipped.map((x) => `${red(x.file)} ${x.problem}`).join('; ')}`);
  for (const c of checks) console.log(`  ${icon[c.level]} ${c.message}`);
  console.log(`=> ${advice}`);
  console.log(`(check took ${overhead.totalMs} ms; handoff ~${overhead.outputTokensEst} tokens, estimated)\n`);
  console.log('----- HANDOFF -----\n');
  process.stdout.write(markdown);
}

async function cmdList({ cwd, json }) {
  const { cfg, top } = context(cwd);
  const snap = await takeSnapshot(cwd, cfg);
  const files = storedFor(cfg, { ...snap, root: top });
  if (json) return console.log(JSON.stringify(files));
  if (!files.length) console.log('No handoffs for this repository.');
  files.forEach((f) => console.log(f));
}

async function cmdPrune({ cwd, keep }) {
  const { cfg, top } = context(cwd);
  const snap = await takeSnapshot(cwd, cfg);
  const n = keep !== undefined ? Number(keep) : cfg.keep;
  if (!Number.isInteger(n) || n < 1) throw new UsageError('--keep must be a positive integer');
  const removed = prune(storeDirFor(cfg, top, red(snap.name)), n);
  console.log(`Removed ${removed.length} handoff(s); kept the newest ${n}.`);
}

export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: {
        cwd: { type: 'string' }, json: { type: 'boolean' }, notes: { type: 'string' },
        file: { type: 'string' }, keep: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) { console.error(red(e.message)); console.error(HELP); return 2; }
  const { values, positionals } = parsed;
  const cmd = positionals[0];
  if (values.help || !cmd) { console.log(HELP); return cmd || values.help ? 0 : 2; }
  const opts = { ...values, cwd: resolve(values.cwd || process.cwd()), dryRun: values['dry-run'] };
  const commands = { snapshot: cmdSnapshot, create: cmdCreate, resume: cmdResume, list: cmdList, prune: cmdPrune };
  if (!commands[cmd]) { console.error(`unknown command: ${red(cmd)}\n${HELP}`); return 2; }
  try { return (await commands[cmd](opts)) ?? 0; }
  catch (e) {
    if (e instanceof UsageError) { console.error(`error: ${red(e.message)}`); return 2; }
    console.error(`error: ${red(e.message)}`); return 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('handoff.mjs')) {
  process.exitCode = await main(process.argv.slice(2));
}

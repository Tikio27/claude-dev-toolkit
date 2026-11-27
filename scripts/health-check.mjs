#!/usr/bin/env node
// Claude Dev Toolkit health check (private beta). Run it by hand; it is not a plugin feature and ships in no plugin.
//
// What it does: inspects, READ-ONLY, the installed plugins, Claude Code's own debug logs you point it at, trust and permission settings,
// Context Guardian's own history store file (whether it parses, its size, mode and record count; never its contents),
// the handoff store and the git state of the projects you name, and prints a report of findings.
// What it never does: repair anything, change a permission, touch a project, read session transcripts or history, use the network,
// send telemetry, or upload. The only file it can write is the report named by --out (mode 0600, never inside a project or a git work tree).
//
// Guarantees that tests enforce (test/health-check.test.mjs): every command it spawns passes `allowed()` below (read-only forms of
// claude/node/git only); the source imports no network module; the source has exactly one write call (the report); nothing reads
// transcripts. The Session Handoff libraries it reuses are read-only too (config, snapshot, store listing, parsing, comparison, redaction).
//
// Statuses: VERIFIED (the check ran and the evidence supports it), WARNING (a finding with HIGH/MEDIUM/LOW), UNKNOWN (the check ran
// but the data was missing or incomplete, no conclusion drawn), NOT CHECKED (no input for it). Redaction is best effort, not proof.
import { readFileSync, writeFileSync, statSync, existsSync, realpathSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir, userInfo, platform as osPlatform } from 'node:os';
import { join, resolve, dirname, basename, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL, fileURLToPath } from 'node:url';

import { loadConfig } from '../plugins/session-handoff/lib/config.mjs';
import { takeSnapshot } from '../plugins/session-handoff/lib/snapshot.mjs';
import { repoKey, storeDirFor, legacyStoreDirFor, listHandoffs, readHandoff, byCreation } from '../plugins/session-handoff/lib/store.mjs';
import { parseHandoff, validateMeta } from '../plugins/session-handoff/lib/render.mjs';
import { compareState } from '../plugins/session-handoff/lib/compare.mjs';
import { redactText } from '../plugins/session-handoff/lib/redact.mjs';

export const TOOL = { name: 'health-check', schema: 1 };
// Every git call: no optional locks (the index is not even refreshed) and no repository-configured fsmonitor program is executed.
export const GIT = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];
export const VERIFIED_VERSIONS = ['2.1.309', '2.1.317', '2.1.318', '2.1.332'];
// What "verified" covers on each version (shown in the report, so a VERIFIED version never claims more than was checked).
export const VERSION_SCOPE = {
  '2.1.309': 'the full 0.1.0 release-candidate validation (M2 to M8)',
  '2.1.317': 'vNext: tests, plugin validation, strict type check, zero-request terminal sessions, a real-model check, handoff gating, local-marketplace install and uninstall; VS Code only by a user visual check (no version recorded), not re-verified',
  '2.1.332': '0.2.0: tests and plugin validation; private beta of 0.2.0-rc.3 in real daily sessions (terminal CLI with debug logs: both plugins loaded, no hook errors; VS Code extension by the owner\'s daily use only), local-scope install; no install or uninstall rehearsal on this version',
  '2.1.318': 'vNext: tests, plugin validation, strict type check, zero-request terminal sessions, a real-model check, handoff gating, local-marketplace install and uninstall; VS Code only by a user visual check (no version recorded), not re-verified',
};
// Context Guardian's option schema, read from the manifest that ships next to this script (read-only).
const CG_MANIFEST = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'context-guardian', '.claude-plugin', 'plugin.json');
export const CG_EVENTS = ['session.start', 'session.measure', 'turn.start', 'turn.complete', 'session.compact', 'session.end', 'command.run', 'ui.render'];
// Medians measured in the isolated M7 test engine with locally answered turns (accepted values), NOT real-model sessions.
export const BASELINE_MS = { 'turn.complete': 17, 'session.measure': 10.5, 'turn.start': 28 };
const OURS = ['context-guardian', 'session-handoff'];
const MAX_LOG_BYTES = 200 * 1024 * 1024;
const USAGE = `usage: node scripts/health-check.mjs [options]
  --project <dir>            git project to inspect (repeatable); read-only
  --debug-log <file>         debug log of a session started with --debug-file (repeatable)
  --config-dir <dir>         Claude config dir (default: $CLAUDE_CONFIG_DIR or ~/.claude)
  --store-dir <dir>          folder that holds the per-repository handoff folders (default: ~/.local/state/claude-dev-toolkit/handoffs; a project
                             config or SESSION_HANDOFF_DIR still applies, as it does for the plugin)
  --since <n>d               only logs and handoffs modified within the last n days
  --log-retention-days <n>   debug logs older than this are flagged for deletion (default 7)
  --expect-no-requests       treat any [API REQUEST] line in the logs as a finding (for logs of zero-request sessions)
  --format md|json           report format (default md)
  --out <file>               write the report here (mode 0600, never overwrites, refused inside a project or git work tree); default stdout
  --strict                   exit 1 when a HIGH or MEDIUM finding exists
  exit: 0 ok, 1 findings with --strict, 2 usage error`;

// ---------- read-only guard for everything spawned ----------
const GIT_READ = new Set(['rev-parse', 'status', 'for-each-ref', 'check-ignore']);
export function allowed(cmd, args) {
  if (!Array.isArray(args)) return false;
  if (cmd === 'claude') return (args.length === 1 && args[0] === '--version') || args.join(' ') === 'plugin list --json';
  if (cmd === 'node') return args.length === 1 && args[0] === '--version';
  if (cmd === 'git') {
    const a = [...args];
    for (;;) {   // leading options: only these three forms are accepted
      if (a[0] === '--no-optional-locks') a.shift();
      else if (a[0] === '-C' && a.length > 1) a.splice(0, 2);
      else if (a[0] === '-c' && a[1] === 'core.fsmonitor=false') a.splice(0, 2);
      else break;
    }
    const sub = a[0];
    if (sub === '--version') return a.length === 1;
    if (sub === 'stash' || sub === 'worktree') return a.length === 2 && a[1] === 'list';
    return GIT_READ.has(sub);
  }
  return false;
}
export function defaultRun(cmd, args, { cwd, env } = {}) {
  try {
    const stdout = execFileSync(cmd, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C', ...env }, encoding: 'utf8', timeout: 30000, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, stdout };
  } catch (e) { return { ok: false, stdout: e.stdout?.toString() ?? '', stderr: e.stderr?.toString() ?? '', error: e.code ?? e.message }; }
}

// ---------- results ----------
const base = (id, check, status, summary, evidence = []) => ({ id, check, status, summary, evidence });
const ok = (id, check, summary, evidence) => base(id, check, 'VERIFIED', summary, evidence);
const unknown = (id, check, summary, evidence) => base(id, check, 'UNKNOWN', summary, evidence);
const notChecked = (id, check, summary) => base(id, check, 'NOT CHECKED', summary);
const warn = (id, check, severity, summary, { evidence = [], repro, fix }) => ({ ...base(id, check, 'WARNING', summary, evidence), severity, repro, fix });
const SEV = { HIGH: 0, MEDIUM: 1, LOW: 2 };

// ---------- redaction (best effort; applied once to the whole report) ----------
export function makeRedactor({ home, user, aliases = [] }) {
  const list = aliases.filter(([p]) => p && p.length > 1).sort((a, b) => b[0].length - a[0].length);
  return (value) => {
    let s = String(value ?? '');
    for (const [p, label] of list) s = s.split(p).join(label);
    if (home && home.length > 1) s = s.split(home).join('~');
    if (user && user.length > 2) s = s.replace(new RegExp(`\\b${user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), '<user>');
    s = redactText(s).text;
    s = s.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>').replace(/\b[A-Za-z0-9+_-]{40,}\b/g, '<blob>').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    return s.length > 300 ? `${s.slice(0, 300)}…` : s;
  };
}
const deepRedact = (v, R) => (typeof v === 'string' ? R(v) : Array.isArray(v) ? v.map((x) => deepRedact(x, R)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepRedact(x, R)])) : v);

// ---------- debug log parsing ----------
const RE = {
  ts: /^(\d{4}-\d\d-\d\dT[\d:.]+Z)/,
  load: /hooks module ([\w-]+)@([\w.-]+) loaded\b.*?events: ?([A-Za-z0-9_.,-]+)/,
  settled: /hooks module ([\w-]+)@[\w.-]+ ([a-z.]+)(?: stream)? settled in ([0-9.]+) ?ms/,
  toast: /\$\.ui\.toast \(([\w-]+)\): (.*)$/,
  trust: /hooks modules not loaded until workspace trust is accepted: (.*)$/,
  api: /\[API REQUEST\] (\S+)/,
  problem: /(was unloaded|hooks module did not load|hook was skipped|hooks? (?:chain )?failed)/,
  version: /PID lock for (\d+\.\d+\.\d+)\b/,   // written by installed builds at start; a build run from another place (the VS Code extension's own binary) may not write it
};
export function parseDebugLog(text) {
  const endsClean = text === '' || text.endsWith('\n');
  let lines = text.split('\n'); if (endsClean) lines.pop(); else lines.pop();
  const log = { lines: lines.length, truncated: !endsClean && text !== '', loads: [], settled: [], toasts: [], trustSkipped: [], api: [], problems: [], plugins: new Set(), first: null, last: null, version: null };
  for (const line of lines) {
    const ts = RE.ts.exec(line)?.[1]; const t = ts ? Date.parse(ts) : null;
    if (ts) { log.first ??= ts; log.last = ts; }
    let m;
    if ((m = RE.load.exec(line))) log.loads.push({ plugin: m[1], source: m[2], events: m[3].split(',') });
    else if ((m = RE.settled.exec(line))) log.settled.push({ plugin: m[1], event: m[2], ms: Number(m[3]), t });
    else if ((m = RE.toast.exec(line))) log.toasts.push({ plugin: m[1], text: m[2], t });
    else if ((m = RE.trust.exec(line))) log.trustSkipped.push(...m[1].split(',').map((x) => x.trim()).filter(Boolean));
    if ((m = RE.api.exec(line))) log.api.push({ path: m[1], t });
    if (!log.version && (m = RE.version.exec(line))) log.version = m[1];
    if (RE.problem.test(line) && !RE.settled.test(line)) log.problems.push({ ours: OURS.find((p) => line.includes(p)) ?? null, text: line.replace(RE.ts, '').trim(), ts: ts ?? null });
    const pl = /Loaded inline plugin from path: ([\w-]+)|Loaded [1-9]\d* skills? from plugin ([\w-]+)/.exec(line); if (pl && OURS.includes(pl[1] ?? pl[2])) log.plugins.add(pl[1] ?? pl[2]);
  }
  return log;
}
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); const k = (s.length - 1) * p; const f = Math.floor(k); return s[f] + (s[Math.min(f + 1, s.length - 1)] - s[f]) * (k - f); };
export const stats = (v) => ({ n: v.length, median: +pct(v, 0.5).toFixed(1), p95: +pct(v, 0.95).toFixed(1), max: +Math.max(...v).toFixed(1) });

// ---------- permission rules ----------
const BROAD = /^Bash(\(\s*(\*|:\*|\*:\*|(node|bash|sh|zsh|python3?|npx|env|sudo)( ?:?\*| \*)?)\s*\))?$/;
export const isBroadBashRule = (rule) => typeof rule === 'string' && BROAD.test(rule.trim());

// ---------- consistency of a CURRENT verdict with independent git facts ----------
export function independentConsistency(meta, now, verdict) {
  const issues = [];
  if (verdict !== 'CURRENT') return issues;
  if (meta.head && now.head && meta.head !== now.head) issues.push('HEAD differs');
  if ((meta.branch ?? null) !== (now.branch ?? null) && !String(meta.branch ?? '').includes('[REDACTED]')) issues.push('branch differs');
  return issues;
}

// ---------- the checks ----------
async function checkEnv(c) {
  const r = [];
  const v = c.run('claude', ['--version'], { env: c.claudeEnv });
  const ver = v.ok ? /(\d+\.\d+\.\d+)/.exec(v.stdout)?.[1] : null;
  if (!ver) r.push(unknown('ENV-CLAUDE', 'Claude Code version', 'could not read the Claude Code version', [v.error ?? 'unrecognised output']));
  else if (VERIFIED_VERSIONS.includes(ver)) r.push(ok('ENV-CLAUDE', 'Claude Code version', `Claude Code ${ver} is a verified version (${VERSION_SCOPE[ver]})`));
  else r.push(warn('ENV-CLAUDE', 'Claude Code version', 'LOW', `Claude Code ${ver} is not a verified version (verified: ${VERIFIED_VERSIONS.join(', ')})`, { evidence: [`version ${ver}`], repro: 'Run `claude --version`.', fix: 'Expect untested behaviour; the Mods API is early access. Record this version in the beta log, or use a verified one.' }));
  if (c.platform === 'darwin') r.push(ok('ENV-OS', 'Operating system', 'macOS is the verified platform'));
  else r.push(warn('ENV-OS', 'Operating system', 'LOW', `${c.platform} is not a verified platform (verified: macOS)`, { evidence: [c.platform], repro: 'Run `uname -s`.', fix: 'Treat results as unverified.' }));
  const n = c.run('node', ['--version'], {}); const nv = n.ok ? /v(\d+)\.(\d+)/.exec(n.stdout) : null; const g = c.run('git', ['--version'], {});
  const bad = [];
  if (!nv) bad.push('node not found on PATH'); else if (Number(nv[1]) < 20) bad.push(`node ${n.stdout.trim()} is older than 20`);
  if (!g.ok) bad.push('git not found on PATH');
  if (bad.length) r.push(warn('ENV-PREREQ', 'Prerequisites', 'MEDIUM', `Session Handoff prerequisites not met: ${bad.join('; ')}`, { evidence: bad, repro: 'Run `node --version` and `git --version` in the shell that starts Claude Code.', fix: 'Install Node 20+ and Git, or start Claude Code from a shell where both are on PATH.' }));
  else r.push(ok('ENV-PREREQ', 'Prerequisites', `node ${n.stdout.trim()} and ${g.stdout.trim()} found on PATH of this shell (a launcher with a different PATH is not checked)`));
  return r;
}

async function checkInstall(c) {
  const p = c.run('claude', ['plugin', 'list', '--json'], { env: c.claudeEnv });
  if (!p.ok) return [unknown('INST-PLUGINS', 'Installed plugins', 'could not list installed plugins', [p.error ?? 'command failed'])];
  let list; try { list = JSON.parse(p.stdout); } catch { return [unknown('INST-PLUGINS', 'Installed plugins', 'plugin list output was not valid JSON')]; }
  const ours = (l) => (Array.isArray(l) ? l : []).filter((x) => OURS.includes(String(x.id).split('@')[0]));
  const all = ours(list);
  // A local- or project-scope install belongs to one project, and Claude Code reports it as enabled only when listed from inside that
  // project (observed on 2.1.329). Such installs are checked only for the projects given with --project, with the listing repeated there.
  const realOf = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const scoped = (x) => (x.scope === 'local' || x.scope === 'project') && typeof x.projectPath === 'string';
  const inside = new Map();
  const listInside = (proj) => {
    if (!inside.has(proj.real)) { const q = c.run('claude', ['plugin', 'list', '--json'], { env: c.claudeEnv, cwd: proj.real }); let l = null; if (q.ok) { try { l = ours(JSON.parse(q.stdout)); } catch { /* no usable listing */ } } inside.set(proj.real, l); }
    return inside.get(proj.real);
  };
  const mine = [];
  for (const x of all) {
    if (!scoped(x)) { mine.push(x); continue; }
    const proj = c.projects.find((p) => p.real === realOf(x.projectPath)); if (!proj) continue;
    const there = listInside(proj)?.find((y) => y.id === x.id && y.scope === x.scope && typeof y.projectPath === 'string' && realOf(y.projectPath) === proj.real);
    mine.push({ ...x, enabled: there ? there.enabled : undefined, _proj: proj });
  }
  c.installed = mine;
  if (!mine.length) return [notChecked('INST-PLUGINS', 'Installed plugins', all.length ? 'only installed with local or project scope for projects not given with --project' : 'neither plugin is installed (expected for per-session --plugin-dir pilots)')];
  return mine.map((x) => {
    const problems = [];
    const where = x._proj ? ` (${x.scope} scope, ${x._proj.label})` : '';
    const idOf = `INST-${x.id.split('@')[0]}${x._proj ? `-${x._proj.label}` : ''}`;
    if (x.enabled === false) problems.push('installed but disabled');
    if (x._proj && x.enabled === undefined) problems.push('enabled state inside the project could not be read');
    if (x.folderVersion && x.folderVersion !== x.version) problems.push(`installed ${x.version}, source folder is ${x.folderVersion}`);
    if (!x.installPath || !existsSync(x.installPath)) problems.push('install path does not exist');
    else { try { const mv = JSON.parse(readFileSync(join(x.installPath, '.claude-plugin', 'plugin.json'), 'utf8')).version; if (mv !== x.version) problems.push(`manifest says ${mv}`); } catch { problems.push('installed manifest unreadable'); } }
    return problems.length
      ? warn(idOf, 'Installed plugins', 'MEDIUM', `${x.id}${where}: ${problems.join('; ')}`, { evidence: [`${x.id} ${x.version}`, ...problems], repro: x._proj ? 'Run `claude plugin list --json` inside the project.' : 'Run `claude plugin list --json`.', fix: 'Reinstall from the current release candidate (uninstall, then install) or enable the plugin.' })
      : ok(idOf, 'Installed plugins', `${x.id} ${x.version}${where} is installed and enabled${x.folderVersion ? ' and matches its source folder' : ' (the source folder version was not reported, so staleness was not checked)'}`);
  });
}

async function checkTrust(c) {
  if (!c.projects.length) return [notChecked('CFG-TRUST', 'Workspace trust', 'no --project given')];
  let projects;
  try { projects = JSON.parse(readFileSync(c.claudeJson, 'utf8')).projects ?? {}; } catch { return [unknown('CFG-TRUST', 'Workspace trust', 'the Claude state file could not be read', [c.alias(c.claudeJson)])]; }
  const keys = Object.keys(projects).map((k) => { try { return [realpathSync(k), projects[k]]; } catch { return [k, projects[k]]; } });
  return c.projects.map((p) => {
    const top = c.run('git', [...GIT, '-C', p.real, 'rev-parse', '--show-toplevel'], {}); let topReal = null; if (top.ok) { try { topReal = realpathSync(top.stdout.trim()); } catch { /* not resolvable */ } }
    // Verified (zero-request session on 2.1.309): a subfolder of a trusted git repository is covered. Other ancestors were not tested.
    const hit = keys.find(([k, v]) => v?.hasTrustDialogAccepted === true && (p.real === k || (topReal && topReal === k)));
    if (hit) return ok(`CFG-TRUST-${p.label}`, 'Workspace trust', `${p.label} is covered by an accepted workspace trust record`);
    const parentOnly = keys.some(([k, v]) => v?.hasTrustDialogAccepted === true && p.real.startsWith(k + sep));   // observed on 2.1.309: a repository nested inside a trusted folder still gets the trust dialog
    const skipped = c.logs.some((l) => l.parsed?.trustSkipped.includes('context-guardian'));
    return warn(`CFG-TRUST-${p.label}`, 'Workspace trust', skipped ? 'MEDIUM' : 'LOW', `${p.label}: no accepted workspace trust record found; hooks modules (Context Guardian) do not load until trust is accepted`, { evidence: [skipped ? 'a debug log says hooks modules were not loaded for trust' : 'no record in the state file', ...(parentOnly ? ['a parent folder is trusted, but trust is not inherited by a git repository nested inside it (observed)'] : [])], repro: 'Open the project in Claude Code and look for the trust prompt; check the debug log for "not loaded until workspace trust is accepted".', fix: 'Accept the normal trust prompt for the project, then restart the session. Session Handoff is not affected.' });
  });
}

async function checkPerms(c) {
  const files = [join(c.configDir, 'settings.json'), ...c.projects.flatMap((p) => [join(p.real, '.claude', 'settings.json'), join(p.real, '.claude', 'settings.local.json')])];
  const rules = []; const unreadable = []; let readAny = false;
  for (const f of files) {
    if (!existsSync(f)) continue;
    readAny = true;
    try { const allow = JSON.parse(readFileSync(f, 'utf8'))?.permissions?.allow; if (Array.isArray(allow)) for (const r of allow) if (typeof r === 'string') rules.push({ rule: r, file: f }); } catch { unreadable.push(f); }
  }
  if (!readAny) return [notChecked('PERM-RULES', 'Permission rules', 'no settings file found')];
  const r = [];
  const broad = rules.filter((x) => isBroadBashRule(x.rule));
  if (broad.length) r.push(warn('PERM-BROAD', 'Permission rules', 'HIGH', `${broad.length} broad Bash allow rule(s) would also permit the handoff script and any other script`, { evidence: broad.map((x) => `${x.rule}  (in ${c.alias(x.file)})`), repro: 'Open the settings file named above and read permissions.allow.', fix: 'Remove the broad rule (it may predate the beta) and approve each handoff prompt, or replace it with the two exact create/resume rules from the README.' }));
  const ours = rules.filter((x) => x.rule.includes('handoff.mjs'));
  const stale = ours.filter((x) => { const m = /"([^"]*handoff\.mjs)"/.exec(x.rule); return m && !existsSync(m[1]); });
  if (stale.length) r.push(warn('PERM-STALE', 'Permission rules', 'MEDIUM', `${stale.length} handoff permission rule(s) point at a script path that does not exist (a plugin update changes the versioned path)`, { evidence: stale.map((x) => `${x.rule}  (in ${c.alias(x.file)})`), repro: 'Check that the quoted path in the rule exists.', fix: 'Update or remove the rule so it names the installed script.' }));
  if (unreadable.length) r.push(unknown('PERM-READ', 'Permission rules', `${unreadable.length} settings file(s) could not be parsed, so their rules were not checked`, unreadable.map((f) => c.alias(f))));
  if (!broad.length && !stale.length && !unreadable.length) r.push(ok('PERM-RULES', 'Permission rules', `${rules.length} allow rule(s) read; no broad Bash rule and no stale handoff rule`));
  return r;
}

// ---------- Context Guardian options ----------
// Checks configured values against the manifest's own schema (type, min/max, the listed values) and the one cross-field rule (warn below critical).
// Pure, for tests. Claude Code replaces an option outside its listed values with the default (observed on 2.1.317/2.1.318); Context Guardian
// itself announces a bad threshold pair at start. Values are checked file by file: settings precedence is not resolved, so every runtime effect is stated conditionally.
export function optionProblems(values, schema) {
  const out = [];
  if (!values || typeof values !== 'object' || Array.isArray(values)) return ['options is not an object'];
  for (const [k, v] of Object.entries(values)) {
    const s = schema[k];
    if (!s) { out.push(`${k}: not an option of Context Guardian (ignored)`); continue; }
    if (s.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) { out.push(`${k}: expected a number`); continue; }
      if ((s.min !== undefined && v < s.min) || (s.max !== undefined && v > s.max)) out.push(`${k}: ${v} is outside ${s.min ?? '-∞'}..${s.max ?? '∞'}`);
    } else if (s.type === 'boolean') { if (typeof v !== 'boolean') out.push(`${k}: expected true or false`); }
    else if (s.type === 'string') {
      if (typeof v !== 'string') { out.push(`${k}: expected text`); continue; }
      if (Array.isArray(s.options) && !s.options.includes(v)) out.push(`${k}: "${v.slice(0, 40)}" is not one of ${s.options.join(', ')} (if this value is in effect, the default ${s.default} runs)`);
    }
  }
  // File-local: the pair is judged only when this file sets both, because another settings file may supply the other value (the tool does not
  // resolve settings precedence, so it never claims which pair is in effect).
  const w = values.warn_percent, cr = values.critical_percent;
  if (typeof w === 'number' && typeof cr === 'number' && w >= cr) out.push(`warn_percent (${w}) is not below critical_percent (${cr}) in this file; if this pair is the one in effect, Context Guardian uses its defaults`);
  const h = values.handoff_command;
  if (typeof h === 'string' && h.trim() !== '' && !/^\/[^\s]+( [^\n\r]*)?$/.test(h.trim())) out.push('handoff_command: not a single-line slash command (if this value is in effect, the Prepare handoff button is disabled)');
  return out;
}

async function checkOptions(c) {
  let schema; try { schema = JSON.parse(readFileSync(CG_MANIFEST, 'utf8')).userConfig ?? {}; } catch { return [unknown('CFG-OPTIONS', 'Context Guardian options', 'the Context Guardian manifest could not be read, so options were not checked')]; }
  // Claude Code reads plugin options from user, --settings and managed settings only; project settings are not read (its own debug line, and a
  // project value observed to have no effect, on 2.1.317 and 2.1.318). So the user file is validated, and options in a project file are named as ignored.
  const userFile = join(c.configDir, 'settings.json');
  const projectFiles = c.projects.flatMap((p) => [join(p.real, '.claude', 'settings.json'), join(p.real, '.claude', 'settings.local.json')]);
  const found = []; const ignored = []; const unreadable = [];
  for (const f of [userFile, ...projectFiles]) {
    if (!existsSync(f)) continue;
    let pc; try { pc = JSON.parse(readFileSync(f, 'utf8'))?.pluginConfigs; } catch { unreadable.push(f); continue; }
    if (!pc || typeof pc !== 'object') continue;
    for (const [id, v] of Object.entries(pc)) {
      if (!(/^context-guardian(@|$)/.test(id) && v && typeof v === 'object' && 'options' in v)) continue;
      const n = v.options && typeof v.options === 'object' ? Object.keys(v.options).length : 0;
      if (f === userFile) found.push({ file: f, id, problems: optionProblems(v.options, schema), n }); else ignored.push({ file: f, id, n });
    }
  }
  const r = [];
  if (ignored.length) r.push(warn('CFG-OPTIONS-PROJECT', 'Context Guardian options', 'LOW', `${ignored.length} project settings file(s) set Context Guardian options, which Claude Code does not read`, { evidence: ignored.map((x) => `${x.n} option(s) under ${x.id} in ${c.alias(x.file)}`), repro: 'Start a session with --debug-file and search for "project settings are not read".', fix: 'Move the options to your user settings (/config) if you want them, and remove them from the project file to avoid confusion. Note that user settings apply to every project.' }));
  if (unreadable.length) r.push(unknown('CFG-OPTIONS-READ', 'Context Guardian options', `${unreadable.length} settings file(s) could not be parsed, so their options were not checked`, unreadable.map((f) => c.alias(f))));
  if (!found.length) { if (!unreadable.length) r.push(notChecked('CFG-OPTIONS', 'Context Guardian options', 'no Context Guardian options in the user settings (the defaults apply unless --settings or managed settings set them)')); return r; }
  const bad = found.filter((x) => x.problems.length);
  if (bad.length) r.push(warn('CFG-OPTIONS', 'Context Guardian options', 'LOW', `${bad.reduce((n, x) => n + x.problems.length, 0)} Context Guardian option problem(s) in the user settings (a --settings file or managed settings, not inspected here, could override a value)`, { evidence: bad.flatMap((x) => x.problems.map((p) => `${p}  (${x.id} in ${c.alias(x.file)})`)).slice(0, 8), repro: 'Open the named settings file and read pluginConfigs.<id>.options, or open /config.', fix: 'Correct or remove the value in the named file, or in /config. If it is the value in effect, Context Guardian names a bad warn/critical pair or handoff command at session start and under Help > Diagnostics.' }));
  else r.push(ok('CFG-OPTIONS', 'Context Guardian options', `${found.reduce((n, x) => n + x.n, 0)} configured option(s) in the user settings match the manifest's schema`));
  return r;
}

// vNext Phase 5: Context Guardian's own store file (the opt-in session history). Read-only: the file is parsed to say whether Claude Code can
// read it, how many conversations it holds and its size and mode; no record, id or value is printed. Claude Code refuses every store call
// on a malformed file and never repairs it, so that case is the one worth a finding.
export function historyStoreFindings(files) {
  const r = [];
  if (!files.length) return [notChecked('CG-HISTORY', 'Context Guardian history', 'no Context Guardian store file (history is off, or nothing was saved yet)')];
  for (const f of files) {
    const mode = f.mode & 0o777;
    if (f.error) { r.push(unknown('CG-HISTORY', 'Context Guardian history', `${f.label}: could not be read (${f.error})`)); continue; }
    let o; try { o = JSON.parse(f.text); } catch { o = undefined; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) {
      r.push(warn('CG-HISTORY', 'Context Guardian history', 'MEDIUM', `${f.label}: not a readable JSON object, so Claude Code refuses every Context Guardian store call (history is not saved)`, { evidence: [`${f.size} bytes, mode ${mode.toString(8)}`], repro: 'Open /guardian history: it says the store file could not be read.', fix: 'Close Claude Code and move the file away; Context Guardian creates it again. Nothing else uses it.' }));
      continue;
    }
    const h = o.history;
    const where = `${f.label}: ${f.size} bytes, mode ${mode.toString(8)}`;
    if (mode & 0o077) r.push(warn('CG-HISTORY-MODE', 'Context Guardian history', 'LOW', `${f.label}: readable by other users (mode ${mode.toString(8)})`, { evidence: [where], repro: 'ls -l the file', fix: 'chmod 600 the file (Claude Code creates it 600).' }));
    if (h === undefined) r.push(ok('CG-HISTORY', 'Context Guardian history', `${where}; no saved history`));
    else if (h && typeof h === 'object' && typeof h.v === 'number' && h.v > 1) r.push(unknown('CG-HISTORY', 'Context Guardian history', `${where}; saved by a newer schema (v${h.v}), not inspected`));
    else if (h && typeof h === 'object' && h.v === 1 && Array.isArray(h.records)) r.push(ok('CG-HISTORY', 'Context Guardian history', `${where}; ${h.records.length} saved conversation(s), schema v1`));
    else r.push(warn('CG-HISTORY', 'Context Guardian history', 'LOW', `${f.label}: the saved history is not readable; Context Guardian starts it again at its next save`, { evidence: [where], repro: 'Open /guardian history with history_enabled on.', fix: 'Nothing to do, or use Clear history.' }));
  }
  return r;
}
async function checkHistory(c) {
  const dir = join(c.configDir, 'plugins', 'store');
  let names = []; try { names = readdirSync(dir).filter((n) => /^context-guardian_[\w.-]+\.json$/.test(n)); } catch { names = []; }
  return historyStoreFindings(names.map((n) => {
    const p = join(dir, n);
    try { const st = statSync(p); return { label: c.alias(p), size: st.size, mode: st.mode, text: st.size <= 8 * 1024 * 1024 ? readFileSync(p, 'utf8') : '' }; }
    catch (e) { return { label: c.alias(p), size: 0, mode: 0, error: String(e.code ?? e.message).slice(0, 40) }; }
  }));
}

async function checkLogs(c) {
  if (!c.logs.length) return [notChecked('LOAD', 'Plugin activation', 'no --debug-log given: hook registration, hook errors, alerts and timings cannot be judged (start sessions with --debug-file)')];
  const r = []; const all = c.logs.filter((l) => l.parsed);
  c.logs.forEach((l) => {
    const id = `LOAD-${l.label}`;
    if (!l.parsed) { r.push(unknown(id, 'Plugin activation', `${l.label} could not be read`, [l.error])); return; }
    const p = l.parsed; const cg = p.loads.find((x) => x.plugin === 'context-guardian');
    if (cg) {
      const missing = CG_EVENTS.filter((e) => !cg.events.includes(e));
      r.push(missing.length ? warn(id, 'Plugin activation', 'MEDIUM', `${l.label}: Context Guardian loaded but without ${missing.join(', ')}`, { evidence: [`events: ${cg.events.join(',')}`], repro: `Find "hooks module context-guardian" in ${l.label}.`, fix: 'A different plugin version may be loaded; compare with the installed version.' })
        : ok(id, 'Plugin activation', `${l.label}: Context Guardian loaded with all ${CG_EVENTS.length} expected events`));
    } else if (p.trustSkipped.includes('context-guardian')) {
      r.push(warn(id, 'Plugin activation', 'MEDIUM', `${l.label}: Context Guardian was not loaded because workspace trust had not been accepted`, { evidence: ['"hooks modules not loaded until workspace trust is accepted" names context-guardian'], repro: `Search ${l.label} for "workspace trust".`, fix: 'Accept the trust prompt for the project and restart the session.' }));
    } else r.push(unknown(id, 'Plugin activation', `${l.label}: no load line for Context Guardian${p.loads.length ? '' : ' and no hooks module lines at all (log incomplete, or it was not loaded)'}`, [p.truncated ? 'the last line was cut off and ignored' : `${p.lines} line(s) read`]));
    r.push(p.plugins.has('session-handoff') ? ok(`SKILL-${l.label}`, 'Plugin activation', `${l.label}: Session Handoff was loaded (skills only; it has no hooks module)`) : unknown(`SKILL-${l.label}`, 'Plugin activation', `${l.label}: no evidence either way that Session Handoff was loaded`));
  });
  for (const l of all) {
    const ver = l.parsed.version; if (!ver) continue;   // no version line: nothing is concluded (ENV-CLAUDE covers the installed build)
    r.push(VERIFIED_VERSIONS.includes(ver) ? ok(`LOGVER-${l.label}`, 'Claude Code version', `${l.label}: written by Claude Code ${ver}, a verified version (${VERSION_SCOPE[ver]})`)
      : warn(`LOGVER-${l.label}`, 'Claude Code version', 'LOW', `${l.label}: written by Claude Code ${ver}, which is not a verified version (verified: ${VERIFIED_VERSIONS.join(', ')})`, { evidence: [`"PID lock for ${ver}" in ${l.label}`], repro: `Search ${l.label} for "PID lock for".`, fix: 'Read its timings and findings as unverified; reproduce on a verified version before reporting a defect.' }));
  }
  const usable = all.filter((l) => l.parsed.loads.length || l.parsed.settled.length);   // a log with no hook activity at all supports no "nothing went wrong" conclusion
  const probs = all.flatMap((l) => l.parsed.problems.map((x) => ({ ...x, label: l.label })));
  const mine = probs.filter((x) => x.ours);
  if (mine.length) r.push(warn('HOOK-ERRORS', 'Hook errors', 'HIGH', `${mine.length} hook failure line(s) involving Context Guardian or Session Handoff`, { evidence: mine.slice(0, 5).map((x) => `${x.label} ${x.ts ?? ''}: ${x.text}`), repro: 'Search the named log for "hook was skipped", "did not load", "was unloaded" or "failed".', fix: 'Stop using the plugin in that project, keep the log, and report it; this is a release-blocking defect until explained.' }));
  else r.push(usable.length ? ok('HOOK-ERRORS', 'Hook errors', `no hook failure line for either plugin in ${usable.length} log(s) with hook activity`) : unknown('HOOK-ERRORS', 'Hook errors', 'no readable log with any hook activity, so absence of errors cannot be concluded'));
  if (probs.length > mine.length) r.push(warn('HOOK-OTHER', 'Hook errors', 'LOW', `${probs.length - mine.length} hook failure line(s) from other plugins (not this toolkit)`, { evidence: probs.filter((x) => !x.ours).slice(0, 3).map((x) => `${x.label}: ${x.text}`), repro: 'Search the log for "hook was skipped".', fix: 'Informational; unrelated to this toolkit unless it is correlated with the problem.' }));

  // alerts
  const toasts = all.flatMap((l) => l.parsed.toasts.filter((t) => t.plugin === 'context-guardian'));
  const dups = []; const seen = new Map();
  for (const t of toasts) { const prev = seen.get(t.text); if (prev != null && t.t != null && t.t - prev <= 5000) dups.push(t.text); if (t.t != null) seen.set(t.text, t.t); }
  const cfgWarn = toasts.filter((t) => /^Context Guardian config:/.test(t.text));
  if (dups.length) r.push(warn('ALERT-DUP', 'Context Guardian alerts', 'MEDIUM', `${dups.length} alert(s) repeated within 5 s (the known duplicate-alert race, or something new)`, { evidence: [...new Set(dups)].slice(0, 3), repro: 'Find the repeated toast text in the log; note the surrounding turn.complete and session.measure lines.', fix: 'Known technical debt; record it. If it happens often, report it with the log.' }));
  if (cfgWarn.length) r.push(warn('ALERT-CONFIG', 'Context Guardian alerts', 'LOW', 'Context Guardian reported an invalid option and used a default', { evidence: cfgWarn.slice(0, 2).map((t) => t.text), repro: 'Search the log for "Context Guardian config".', fix: 'Correct the named option in /config or pluginConfigs.' }));
  if (!dups.length && !cfgWarn.length) r.push(usable.length ? ok('ALERT-TOASTS', 'Context Guardian alerts', `${toasts.length} Context Guardian toast(s); none repeated`) : unknown('ALERT-TOASTS', 'Context Guardian alerts', 'no readable log with any hook activity'));

  // performance
  for (const ev of ['turn.complete', 'session.measure', 'turn.start']) {
    const v = all.flatMap((l) => l.parsed.settled.filter((s) => s.plugin === 'context-guardian' && s.event === ev).map((s) => s.ms));
    const id = `PERF-${ev}`;
    if (v.length < 10) { r.push(unknown(id, 'Hook performance', `${ev}: ${v.length} sample(s), too few to judge (10 needed)`)); continue; }
    const s = stats(v); const limit = BASELINE_MS[ev] * 3;
    r.push(s.median > limit
      ? warn(id, 'Hook performance', 'MEDIUM', `${ev} median ${s.median} ms is more than 3 times the accepted baseline (${BASELINE_MS[ev]} ms)`, { evidence: [`n=${s.n} median=${s.median} p95=${s.p95} max=${s.max} ms`], repro: `Search the log for "context-guardian@" and "${ev} settled in".`, fix: 'Check for machine load or another plugin; keep the log; report if it persists. Baselines come from synthetic runs.' })
      : ok(id, 'Hook performance', `${ev}: n=${s.n} median ${s.median} ms, p95 ${s.p95}, max ${s.max} (baseline ${BASELINE_MS[ev]} ms; real sessions differ)`));
  }
  // API requests
  if (c.expectNoRequests) {
    const n = all.reduce((a, l) => a + l.parsed.api.length, 0);
    r.push(!n && !usable.length ? unknown('API-REQUESTS', 'API requests', 'no readable log with any hook activity, so absence of requests cannot be concluded') : n ? warn('API-REQUESTS', 'API requests', 'HIGH', `${n} [API REQUEST] line(s) in logs expected to contain none`, { evidence: [...new Set(all.flatMap((l) => l.parsed.api.map((x) => x.path)))].slice(0, 5), repro: 'Search the log for "[API REQUEST]".', fix: 'Find what triggered the request; none of this toolkit is meant to send one.' }) : ok('API-REQUESTS', 'API requests', 'no API request line in the logs'));
  } else r.push(notChecked('API-REQUESTS', 'API requests', 'normal sessions make requests; use --expect-no-requests for zero-request logs'));

  // log hygiene
  for (const l of c.logs) {
    if (!l.parsed) continue;
    const bad = [];
    if (l.mode & 0o077) bad.push(`mode ${(l.mode & 0o777).toString(8)} is readable by others`);
    if (l.insideProject) bad.push('stored inside a project');
    if (l.ageDays > c.retentionDays) bad.push(`${l.ageDays.toFixed(1)} days old (retention ${c.retentionDays})`);
    if (bad.length) r.push(warn(`PRIV-LOG-${l.label}`, 'Debug log hygiene', l.insideProject ? 'HIGH' : l.mode & 0o077 ? 'MEDIUM' : 'LOW', `${l.label}: ${bad.join('; ')}`, { evidence: bad, repro: `ls -l the log file.`, fix: 'Keep logs outside projects, chmod 600, and delete them after review. This tool never deletes or changes them.' }));
  }
  return r;
}

async function checkProject(c, p) {
  const r = []; const L = p.label; const id = (s) => `${s}-${L}`;
  const top = c.run('git', [...GIT, '-C', p.real, 'rev-parse', '--show-toplevel'], {});
  if (!top.ok) return [unknown(id('GIT'), 'Git and handoffs', `${L} is not a readable git repository`, [top.error ?? 'git failed'])];
  const root = top.stdout.trim(); const git = (...a) => c.run('git', [...GIT, '-C', root, ...a], {});
  const head = git('rev-parse', 'HEAD'); const refs = git('for-each-ref', '--format=%(refname) %(objectname)'); const stash = git('stash', 'list'); const wt = git('worktree', 'list'); const st = git('status', '--porcelain=v1', '--untracked-files=normal');
  const count = (t) => (t.trim() ? t.trim().split('\n').length : 0);
  const cfg = loadConfig(root);
  let snap; try { snap = await takeSnapshot(root, cfg); } catch (e) { r.push(unknown(id('GIT-FP'), 'Git fingerprint', `${L}: the repository could not be read, so no fingerprint is given`)); r.push(unknown(id('GIT'), 'Git and handoffs', `${L}: the repository could not be read (${e.message})`)); return r; }
  // Content-aware: the plugin's own working-tree fingerprint one-way hashes the CONTENTS of changed and untracked files (git hash-object --no-filters; nothing is stored or shown),
  // so an edit inside an already-modified file changes it even though no path or status code does. Combined with refs, stashes and worktrees.
  if (![refs, stash, wt, st].every((x) => x.ok)) r.push(unknown(id('GIT-FP'), 'Git fingerprint', `${L}: a git read failed, so no fingerprint is given`));
  else {
    const fp = createHash('sha256').update([head.stdout, refs.stdout, stash.stdout, wt.stdout, st.stdout, snap.fingerprint ?? ''].join('\u0000')).digest('hex').slice(0, 16);
    r.push(ok(id('GIT-FP'), 'Git fingerprint', `${L}: fingerprint ${fp} (refs ${count(refs.stdout)}, stashes ${count(stash.stdout)}, worktrees ${count(wt.stdout)}, changed paths ${count(st.stdout)}; includes the one-way hashed contents of changed and untracked files); compare runs before and after a pilot: it changes with your own commits and edits, and should not change otherwise`));
  }
  const red = (s) => (typeof s === 'string' ? redactText(s).text : s);
  // a configured storeDir is used as-is by the plugin; --store-dir only replaces the default per-user root
  const dir = !cfg.storeDir && c.storeDir ? join(c.storeDir, repoKey(snap.root, red(snap.name))) : storeDirFor(cfg, snap.root, red(snap.name));
  const legacy = c.storeDir ? null : legacyStoreDirFor(cfg, snap.root, snap.name, red(snap.name));
  const files = [...listHandoffs(dir), ...(legacy ? listHandoffs(legacy) : [])].sort((a, b) => byCreation(basename(a), basename(b))).reverse().filter((f) => !c.sinceMs || Date.now() - statSync(f).mtimeMs <= c.sinceMs);
  const dirs = [dir, ...(legacy ? [legacy] : [])];
  // store location and permissions
  const prob = [];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    let real; try { real = realpathSync(d); } catch { real = d; }
    if (real === p.real || real.startsWith(p.real + sep) || real.startsWith(root + sep)) {
      const ign = git('check-ignore', '-q', real);
      prob.push({ sev: ign.ok ? 'LOW' : 'HIGH', text: `the handoff store is inside the project${ign.ok ? ' (git-ignored)' : ' and NOT git-ignored: handoffs could be committed'}` });
    }
    if ((statSync(d).mode & 0o077) !== 0) prob.push({ sev: 'MEDIUM', text: `store directory mode ${(statSync(d).mode & 0o777).toString(8)} (expected 700)` });
  }
  for (const f of files) if ((statSync(f).mode & 0o077) !== 0) prob.push({ sev: 'MEDIUM', text: `a handoff file has mode ${(statSync(f).mode & 0o777).toString(8)} (expected 600)` });
  for (const sev of ['HIGH', 'MEDIUM', 'LOW']) {
    const hit = prob.filter((x) => x.sev === sev); if (!hit.length) continue;
    r.push(warn(id(`PRIV-STORE-${sev}`), 'Handoff storage', sev, `${L}: ${hit[0].text}${hit.length > 1 ? ` (+${hit.length - 1} more)` : ''}`, { evidence: hit.map((x) => x.text).slice(0, 4), repro: 'ls -l the store directory (`handoff.mjs list` prints the paths).', fix: sev === 'HIGH' ? 'Move the store outside the project (unset a relative storeDir) and remove stray handoffs from the repository.' : 'chmod 700 the directory and 600 the files; they should have been created with those modes.' }));
  }
  if (!prob.length && dirs.some((d) => existsSync(d))) r.push(ok(id('PRIV-STORE'), 'Handoff storage', `${L}: store is outside the project, directory 700, ${files.length} file(s) 600`));
  // handoff integrity, residue, consistency
  if (!files.length) { r.push(notChecked(id('HAND'), 'Handoff integrity', `${L}: no handoff in the store${c.sinceMs ? ' within --since' : ''}`)); return r; }
  const usable = []; const damaged = []; const residue = [];
  files.forEach((f, i) => {
    let text; try { text = readHandoff(f); } catch { damaged.push({ i, why: 'unreadable' }); return; }
    const { meta } = parseHandoff(text); const bad = meta ? validateMeta(meta) : ['no trailer'];
    if (bad.length) damaged.push({ i, why: bad[0] }); else usable.push({ f, meta, i });
    const red2 = redactText(text);
    if (red2.count > 0) { const a = text.split('\n'), b = red2.text.split('\n'); residue.push({ i, n: red2.count, lines: a.flatMap((x, k) => (x !== b[k] ? [k + 1] : [])).slice(0, 5) }); }
  });
  if (damaged.length) r.push(warn(id('HAND'), 'Handoff integrity', damaged.some((d) => d.i === 0) ? 'MEDIUM' : 'LOW', `${L}: ${damaged.length} of ${files.length} handoff(s) unusable${damaged.some((d) => d.i === 0) ? ', including the newest' : ''}`, { evidence: damaged.slice(0, 4).map((d) => `handoff #${d.i + 1} (newest = 1): ${d.why}`), repro: 'Run `handoff.mjs resume` in the project; it names skipped files.', fix: 'Resume skips an unusable newer handoff and says so; create a new handoff. Do not edit handoff files by hand.' }));
  else r.push(ok(id('HAND'), 'Handoff integrity', `${L}: ${files.length} handoff(s), all with a valid metadata trailer`));
  if (residue.length) r.push(warn(id('PRIV-RESIDUE'), 'Handoff privacy', 'HIGH', `${L}: ${residue.length} handoff(s) contain text the redactor still changes (a secret-looking value may be present)`, { evidence: residue.slice(0, 4).map((x) => `handoff #${x.i + 1} (newest = 1): ${x.n} match(es) at line(s) ${x.lines.join(',')}`), repro: 'Open the handoff at the named lines (values are deliberately not shown here).', fix: 'Delete the handoff (`handoff.mjs prune`, or remove the file) and check what wrote that text. Redaction is best effort, so also read handoffs before sharing them.' }));
  else r.push(ok(id('PRIV-RESIDUE'), 'Handoff privacy', `${L}: the redactor finds nothing more to hide in ${files.length} handoff(s) (best effort, not proof that no secret is present)`));
  const newest = usable[0];
  if (!newest) return r;
  const cmp = compareState(newest.meta, snap, { staleAfterHours: cfg.staleAfterHours });
  const bres = git('rev-parse', '--abbrev-ref', 'HEAD'); const bnow = bres.ok ? bres.stdout.trim() : null;
  const now = { head: head.ok ? head.stdout.trim() : null, branch: bnow === 'HEAD' ? null : bnow };
  const independent = (head.ok || !newest.meta.head) && (bres.ok || !newest.meta.branch);
  const issues = independentConsistency(newest.meta, now, cmp.verdict);
  r.push(issues.length ? warn(id('GIT-STATE'), 'Git state accuracy', 'HIGH', `${L}: resume check says CURRENT but ${issues.join(' and ')} (independent git read)`, { evidence: [`verdict ${cmp.verdict}`, ...issues], repro: 'Run `handoff.mjs resume` and compare with `git rev-parse HEAD` and `git branch --show-current`.', fix: 'Release-blocking: keep the handoff and the repository state and report it.' })
    : !independent ? unknown(id('GIT-STATE'), 'Git state accuracy', `${L}: newest usable handoff compares as ${cmp.verdict}, but the independent git read was not possible, so the verdict was not cross-checked`)
    : ok(id('GIT-STATE'), 'Git state accuracy', `${L}: newest usable handoff compares as ${cmp.verdict}; branch and HEAD agree with an independent git read`));
  return r;
}

// ---------- report ----------
const ORDER = { WARNING: 0, UNKNOWN: 1, 'NOT CHECKED': 2, VERIFIED: 3 };
export function summarise(results) {
  const s = { VERIFIED: 0, WARNING: 0, UNKNOWN: 0, 'NOT CHECKED': 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const r of results) { s[r.status]++; if (r.severity) s[r.severity]++; }
  return s;
}
export function renderMarkdown(rep) {
  const o = [`# Claude Dev Toolkit health check`, '', `Generated ${rep.generatedAt}. Read-only; nothing was changed, repaired or uploaded. **Redaction is best effort and is not proof that no sensitive data remains: read before sharing.**`, ''];
  const s = rep.summary;
  o.push(`**Findings:** HIGH ${s.HIGH}, MEDIUM ${s.MEDIUM}, LOW ${s.LOW}.  **Checks:** VERIFIED ${s.VERIFIED}, WARNING ${s.WARNING}, UNKNOWN ${s.UNKNOWN}, NOT CHECKED ${s['NOT CHECKED']}.`, '');
  o.push('Inputs: ' + rep.inputs.join('; '), '');
  const f = rep.results.filter((r) => r.status === 'WARNING').sort((a, b) => SEV[a.severity] - SEV[b.severity]);
  o.push('## Findings', '');
  if (!f.length) o.push('None.', '');
  for (const r of f) o.push(`### ${r.severity}: ${r.summary}`, `- id: ${r.id}  (${r.check})`, ...r.evidence.map((e) => `- evidence: ${e}`), `- reproduce: ${r.repro}`, `- recommended: ${r.fix}`, '');
  o.push('## All checks', '', '| Status | Id | Result |', '|---|---|---|');
  for (const r of [...rep.results].sort((a, b) => ORDER[a.status] - ORDER[b.status])) o.push(`| ${r.status}${r.severity ? ` (${r.severity})` : ''} | ${r.id} | ${r.summary.replace(/\|/g, '/')} |`);
  o.push('', 'UNKNOWN means the check ran but the data was missing or incomplete; NOT CHECKED means there was no input for it. Neither is a pass.', '');
  return o.join('\n');
}

function usageError(io, msg) { io.err(`${msg}\n${USAGE}\n`); return 2; }

export async function main(argv, deps = {}) {
  const io = { out: deps.stdout ?? ((s) => process.stdout.write(s)), err: deps.stderr ?? ((s) => process.stderr.write(s)) };
  let v;
  try {
    ({ values: v } = parseArgs({ args: argv, options: { project: { type: 'string', multiple: true }, 'debug-log': { type: 'string', multiple: true }, 'config-dir': { type: 'string' }, 'store-dir': { type: 'string' }, since: { type: 'string' }, 'log-retention-days': { type: 'string' }, 'expect-no-requests': { type: 'boolean' }, format: { type: 'string' }, out: { type: 'string' }, strict: { type: 'boolean' }, help: { type: 'boolean' } }, allowPositionals: false }));
  } catch (e) { return usageError(io, e.message); }
  if (v.help) { io.out(`${USAGE}\n`); return 0; }
  const format = v.format ?? 'md'; if (!['md', 'json'].includes(format)) return usageError(io, '--format must be md or json');
  const since = v.since == null ? null : /^(\d+)d$/.exec(v.since); if (v.since != null && !since) return usageError(io, '--since must look like 7d');
  const retentionDays = v['log-retention-days'] == null ? 7 : Number(v['log-retention-days']); if (!Number.isFinite(retentionDays) || retentionDays < 0) return usageError(io, '--log-retention-days must be a number');
  const env = deps.env ?? process.env; const home = deps.home ?? homedir(); const platform = deps.platform ?? osPlatform();
  const rawRun = deps.run ?? defaultRun;
  const run = (cmd, args, o) => { if (!allowed(cmd, args)) throw new Error(`refused by the read-only guard: ${cmd} ${args?.[0] ?? ''}`); return rawRun(cmd, args, o); };
  const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };

  const projects = (v.project ?? []).map((p, i) => ({ given: resolve(p), real: real(p), label: `project-${i + 1}` }));
  for (const p of projects) if (!existsSync(p.real)) return usageError(io, `--project ${basename(p.given)} does not exist`);
  const explicitCfg = v['config-dir'] ?? env.CLAUDE_CONFIG_DIR;
  const configDir = resolve(explicitCfg ?? join(home, '.claude'));
  const claudeJson = explicitCfg ? join(configDir, '.claude.json') : join(home, '.claude.json');
  const aliases = [...projects.flatMap((p) => [[p.real, `<${p.label}>`], [p.given, `<${p.label}>`]]), [configDir, '<config>'], [real(configDir), '<config>']];
  const logs = (v['debug-log'] ?? []).map((f, i) => ({ label: `log-${i + 1}`, file: resolve(f) }));
  logs.forEach((l) => aliases.push([l.file, `<${l.label}>`], [real(l.file), `<${l.label}>`]));
  if (v['store-dir']) aliases.push([resolve(v['store-dir']), '<store>'], [real(v['store-dir']), '<store>']);
  let user = ''; try { user = deps.user ?? userInfo().username; } catch { /* no user name */ }
  const R = makeRedactor({ home, user, aliases });

  const ctx = {
    run, platform, projects, configDir, claudeJson, retentionDays, expectNoRequests: !!v['expect-no-requests'], storeDir: v['store-dir'] ? resolve(v['store-dir']) : null,
    sinceMs: since ? Number(since[1]) * 86400000 : 0, alias: R, claudeEnv: { ...(explicitCfg ? { CLAUDE_CONFIG_DIR: configDir } : {}), DISABLE_AUTOUPDATER: '1', DISABLE_UPDATES: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, logs: [], installed: [],
  };
  for (const l of logs) {
    try {
      const st = statSync(l.file); if (ctx.sinceMs && Date.now() - st.mtimeMs > ctx.sinceMs) continue;
      if (st.size > MAX_LOG_BYTES) throw new Error('log larger than 200 MB; not read');
      l.parsed = parseDebugLog(readFileSync(l.file, 'utf8')); l.mode = st.mode; l.ageDays = (Date.now() - st.mtimeMs) / 86400000;
      l.insideProject = projects.some((p) => real(l.file).startsWith(p.real + sep));
    } catch (e) { l.error = e.code === 'ENOENT' ? 'file not found' : String(e.message).slice(0, 120); }
    ctx.logs.push(l);
  }

  const results = [];
  const guarded = async (name, fn) => { try { results.push(...(await fn())); } catch (e) { results.push(unknown(`ERR-${name}`, name, `the check failed internally: ${String(e.message).slice(0, 160)}`)); } };
  await guarded('ENV', () => checkEnv(ctx)); await guarded('INST', () => checkInstall(ctx)); await guarded('LOGS', () => checkLogs(ctx));
  await guarded('TRUST', () => checkTrust(ctx)); await guarded('PERM', () => checkPerms(ctx)); await guarded('OPTIONS', () => checkOptions(ctx)); await guarded('HISTORY', () => checkHistory(ctx));
  if (!projects.length) results.push(notChecked('GIT', 'Git and handoffs', 'no --project given'));
  for (const p of projects) await guarded(`PROJECT-${p.label}`, () => checkProject(ctx, p));

  const redacted = deepRedact(results, R);
  const rep = { tool: TOOL, generatedAt: (deps.now ?? new Date()).toISOString(), inputs: [`${projects.length} project(s)`, `${logs.length} debug log(s)`, `claude config <config>`, `format ${format}`], summary: summarise(redacted), results: redacted };
  const text = format === 'json' ? `${JSON.stringify(rep, null, 2)}\n` : renderMarkdown(rep);

  if (v.out) {
    const out = resolve(v.out); const parent = dirname(out);
    if (!existsSync(parent)) return usageError(io, '--out directory does not exist');
    if (existsSync(out)) return usageError(io, '--out already exists; this tool never overwrites');
    const rp = real(parent);
    if (projects.some((p) => rp === p.real || rp.startsWith(p.real + sep))) return usageError(io, '--out is inside a --project; refused');
    const inTree = rawRun('git', [...GIT, '-C', rp, 'rev-parse', '--is-inside-work-tree'], {});
    if (inTree.ok && inTree.stdout.trim() === 'true') return usageError(io, '--out is inside a git work tree; refused');
    writeFileSync(out, text, { flag: 'wx', mode: 0o600 });
    io.err(`report written to ${basename(out)} (mode 600)\n`);
  } else io.out(text);
  return v.strict && (rep.summary.HIGH > 0 || rep.summary.MEDIUM > 0) ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`health-check failed: ${String(e.message).slice(0, 200)}\n`); process.exitCode = 2; });
}

// Renders a handoff as Markdown with a machine-readable trailer.
import { redactText } from './redact.mjs';

export const META_OPEN = '<!-- session-handoff:meta ';
export const META_CLOSE = ' -->';
export const TOOL_VERSION = '0.2.0';

const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const bullets = (items) => items.map((i) => `- ${i}`).join('\n');
const counts = (c) => (!c ? '' : c.binary ? 'binary' : `+${c.added} −${c.deleted}`);

function section(title, body) {
  return body ? `## ${title}\n\n${body}\n` : '';
}

export function renderHandoff(snap, notes, { maxFiles = 60, resumeHint } = {}) {
  const L = [];
  const where = snap.isRepo ? `${snap.name} @ ${snap.branch ?? `detached ${snap.headShort ?? ''}`}` : snap.name;
  L.push(`# Session handoff: ${where}\n`);
  L.push(`Created ${snap.generatedAt} by session-handoff ${TOOL_VERSION}. Repository facts below were collected by script; narrative sections were written by the previous session.\n`);

  L.push(section('How to resume', [
    resumeHint || 'In a fresh Claude Code session in this repository, run `/session-handoff:resume`.',
    'The resume check compares the repository with the state recorded here and reports drift before any work starts.',
    'Do not discard, stash, reset or overwrite uncommitted changes: they belong to this handoff.',
  ].join('\n')));

  L.push(section('Task', notes.task));
  if (notes.status) L.push(section('Status', notes.status));
  L.push(section('Progress', bullets(notes.progress)));
  L.push(section('Decisions', bullets(notes.decisions.map((d) => d.rationale ? `${d.decision}. *Why:* ${d.rationale}` : d.decision))));
  L.push(section('Open questions', bullets(notes.open_questions)));
  L.push(section('Blockers', bullets(notes.blockers)));
  L.push(section('Pending approvals', bullets(notes.pending_approvals)));
  L.push(section('Next steps', notes.next_steps.length ? notes.next_steps.map((s, i) => `${i + 1}. ${s}`).join('\n') : '_None recorded._'));

  if (notes.validation.length) {
    const ver = notes.validation.filter((v) => v.evidence);
    const unv = notes.validation.filter((v) => !v.evidence);
    const rows = [];
    if (ver.length) rows.push('**Verified in the previous session** (with evidence):\n', ...ver.map((v) => `- \`${v.command}\`: ${v.result}. Evidence: ${v.evidence}`));
    if (unv.length) rows.push(`${ver.length ? '\n' : ''}**Unverified** (no evidence captured; re-run before relying on it):\n`, ...unv.map((v) => `- \`${v.command}\`: ${v.result}`));
    L.push(section('Validation', rows.join('\n')));
  } else {
    L.push(section('Validation', '_No validation results recorded. Treat the code as untested._'));
  }

  if (snap.isRepo) {
    const rows = [
      ['Root', `\`${snap.root}\``],
      ['Branch', snap.branch ? `\`${snap.branch}\`` : `detached HEAD`],
      ['HEAD', snap.head ? `\`${snap.headShort}\` ${snap.recent[0] ? esc(snap.recent[0].subject) : ''}` : 'no commits yet'],
      ['Upstream', snap.upstream ? `\`${snap.upstream}\` (ahead ${snap.ahead}, behind ${snap.behind}, as of last fetch)` : 'none'],
      ['In-progress operation', snap.operation ?? 'none'],
      ['Stashes', String(snap.stashCount)],
      ['Uncommitted', `${snap.fileCounts.total} files (${snap.fileCounts.staged} staged, ${snap.fileCounts.unstaged} unstaged, ${snap.fileCounts.untracked} untracked)`],
      ['Working-tree fingerprint', `\`${snap.fingerprint}\``],
      ['Detected stack', snap.stack.map((s) => s.stack).filter((v, i, a) => a.indexOf(v) === i).join(', ') || 'unknown'],
    ];
    L.push(section('Repository state', `| | |\n|---|---|\n${rows.map(([k, v]) => `| ${k} | ${v} |`).join('\n')}`));

    if (snap.files.length) {
      const shown = snap.files.slice(0, maxFiles);
      const table = ['| File | State | Staged | Unstaged |', '|---|---|---|---|',
        ...shown.map((f) => `| \`${esc(f.from ? `${f.from} → ${f.path}` : f.path)}\` | ${f.state}${f.sensitive ? ' · sensitive, contents not inspected' : ''} | ${counts(f.staged)} | ${counts(f.unstaged) || (f.bytes !== undefined ? `${f.bytes} B` : '')} |`)];
      if (snap.files.length > shown.length) table.push(`\n…and ${snap.files.length - shown.length} more files (run \`git status\`).`);
      L.push(section('Uncommitted changes', table.join('\n')));
    } else {
      L.push(section('Uncommitted changes', '_Working tree clean._'));
    }
    if (snap.recent.length) L.push(section('Recent commits', snap.recent.map((c) => `- \`${c.sha}\` ${c.subject}`).join('\n')));
  } else {
    L.push(section('Repository state', `\`${snap.root}\` is not a git repository; no change tracking is available.`));
  }
  if (notes.notes) L.push(section('Notes', notes.notes));

  const meta = {
    // root, name and branch are redacted like everything else written: a secret-shaped branch or directory name must not reach disk through the
    // trailer. Nothing derived from the raw value is stored (no digest), so the redacted text cannot be used to confirm a guess. The comparison
    // (compare.mjs) therefore cannot verify such an identity and says so; it never reports CURRENT for it.
    schema: 1, tool: TOOL_VERSION, createdAt: snap.generatedAt, isRepo: snap.isRepo, root: redactText(snap.root).text,
    name: redactText(snap.name).text, branch: snap.branch == null ? null : redactText(snap.branch).text, head: snap.head ?? null, rootCommits: snap.rootCommits ?? [],
    fingerprint: snap.fingerprint ?? null, operation: snap.operation ?? null,
    files: (snap.files || []).map((f) => ({ path: f.path, code: f.code })),
  };
  const body = L.filter(Boolean).join('\n');
  // Final guard: redact the whole document, whatever its source.
  const r = redactText(body);
  return { markdown: `${r.text}\n${META_OPEN}${JSON.stringify(meta)}${META_CLOSE}\n`, redactions: r.count };
}

/** Problems that make a stored trailer unusable for the comparison; [] when it is usable. */
export function validateMeta(meta) {
  const bad = [];
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return ['trailer is not an object'];
  if (typeof meta.isRepo !== 'boolean') bad.push('isRepo missing');
  if (typeof meta.createdAt !== 'string' || !Number.isFinite(Date.parse(meta.createdAt))) bad.push('createdAt missing or invalid');
  if (typeof meta.root !== 'string') bad.push('root missing');
  for (const k of ['branch', 'head', 'fingerprint', 'operation']) if (meta[k] != null && typeof meta[k] !== 'string') bad.push(`${k} is not text`);
  if (meta.isRepo) {
    if (!Array.isArray(meta.rootCommits) || meta.rootCommits.some((c) => typeof c !== 'string')) bad.push('rootCommits missing or not a list of ids');
    if (!Array.isArray(meta.files) || meta.files.some((f) => !f || typeof f.path !== 'string')) bad.push('files missing or not a list of paths');
  }
  return bad;
}

export function parseHandoff(text) {
  const i = text.lastIndexOf(META_OPEN);
  if (i < 0) return { meta: null, markdown: text };
  const j = text.indexOf(META_CLOSE, i + META_OPEN.length);
  let meta = null;
  try { meta = JSON.parse(text.slice(i + META_OPEN.length, j)); } catch { /* corrupt trailer */ }
  return { meta, markdown: text.slice(0, i).trimEnd() + '\n' };
}

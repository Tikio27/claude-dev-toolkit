// The model-written part of a handoff. Everything else is derived from git.
// Kept small and bounded so a handoff stays cheap to write and to read back.

const LIST_FIELDS = ['progress', 'open_questions', 'blockers', 'pending_approvals', 'next_steps'];
const MAX_STR = 2000;
const MAX_ITEMS = 40;

export const NOTES_FIELDS = ['task', 'status', ...LIST_FIELDS, 'decisions', 'validation', 'notes'];

function str(v, path, errors) {
  if (typeof v !== 'string') { errors.push(`${path} must be a string`); return ''; }
  const s = v.trim();
  return s.length > MAX_STR ? s.slice(0, MAX_STR) + ' …[truncated]' : s;
}

function list(v, path, errors, item) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) { errors.push(`${path} must be an array`); return []; }
  if (v.length > MAX_ITEMS) errors.push(`${path} has ${v.length} items; only the first ${MAX_ITEMS} are kept`);
  return v.slice(0, MAX_ITEMS).map((x, i) => item(x, `${path}[${i}]`)).filter((x) => x !== null && x !== '');
}

// Line format: "key: value", one item per line, repeated keys append; an
// indented line continues the previous value; "a | b | c" splits structured
// items. Needs no braces or quotes, so it passes Claude Code's Bash checks
// inside a heredoc, and costs fewer tokens than JSON.
const LINE_KEYS = {
  task: 'task', status: 'status', note: 'notes', notes: 'notes',
  progress: 'progress', done: 'progress',
  decision: 'decisions',
  question: 'open_questions', open_question: 'open_questions',
  blocker: 'blockers',
  approval: 'pending_approvals', pending_approval: 'pending_approvals',
  next: 'next_steps', next_step: 'next_steps',
  validation: 'validation', check: 'validation',
};

export function parseLineNotes(text) {
  const out = {}, warnings = [];
  let last = null;
  for (const [n, raw] of text.split(/\r?\n/).entries()) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (/^\s/.test(raw) && last) { last.append(raw.trim()); continue; }
    const m = raw.match(/^([A-Za-z_ -]+?)\s*:\s*(.*)$/);
    const key = m && LINE_KEYS[m[1].trim().toLowerCase().replace(/[ -]/g, '_')];
    if (!key) { warnings.push(`line ${n + 1} ignored (expected "key: value"): ${raw.slice(0, 60)}`); last = null; continue; }
    const value = m[2].trim();
    if (['task', 'status', 'notes'].includes(key)) {
      out[key] = out[key] ? `${out[key]} ${value}` : value;
      last = { append: (s) => { out[key] += ` ${s}`; } };
      continue;
    }
    const list = (out[key] ||= []);
    const build = () => {
      const parts = list[idx].raw.split(/\s+\|\s+/);
      if (key === 'decisions') list[idx].value = parts[1] ? { decision: parts[0], rationale: parts.slice(1).join(' | ') } : parts[0];
      else if (key === 'validation') list[idx].value = { command: parts[0], result: parts[1] ?? '', ...(parts[2] ? { evidence: parts.slice(2).join(' | ') } : {}) };
      else list[idx].value = list[idx].raw;
    };
    const idx = list.push({ raw: value }) - 1;
    build();
    last = { append: (s) => { list[idx].raw += ` ${s}`; build(); } };
  }
  for (const k of Object.keys(out)) if (Array.isArray(out[k])) out[k] = out[k].map((x) => x.value);
  return { notes: out, warnings };
}

// Accepts JSON (first character "{") or the line format.
export function parseNotesText(text) {
  if (text.trimStart().startsWith('{')) {
    try { return { notes: JSON.parse(text), warnings: [] }; }
    catch (e) { return { error: `notes are not valid JSON: ${e.message}` }; }
  }
  return parseLineNotes(text);
}

export function validateNotes(input) {
  const errors = [], warnings = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['notes must be a JSON object'], warnings, notes: null };
  }
  for (const k of Object.keys(input)) if (!NOTES_FIELDS.includes(k)) warnings.push(`unknown field "${k}" ignored`);
  const notes = {};
  if (typeof input.task !== 'string' || !input.task.trim()) errors.push('task is required (one or two sentences)');
  else notes.task = str(input.task, 'task', errors);
  if (input.status !== undefined) notes.status = str(input.status, 'status', errors);
  if (input.notes !== undefined) notes.notes = str(input.notes, 'notes', errors);

  const soft = [];
  for (const f of LIST_FIELDS) notes[f] = list(input[f], f, soft, (x, p) => str(x, p, errors));
  notes.decisions = list(input.decisions, 'decisions', soft, (x, p) => {
    if (typeof x === 'string') return { decision: str(x, p, errors) };
    if (x && typeof x.decision === 'string') {
      const d = { decision: str(x.decision, `${p}.decision`, errors) };
      if (x.rationale) d.rationale = str(x.rationale, `${p}.rationale`, errors);
      return d;
    }
    errors.push(`${p} must be a string or {decision, rationale}`); return null;
  });
  // Validation results are only "verified" when they carry evidence.
  notes.validation = list(input.validation, 'validation', soft, (x, p) => {
    if (!x || typeof x !== 'object' || typeof x.command !== 'string' || typeof x.result !== 'string') {
      errors.push(`${p} must be {command, result, evidence?}`); return null;
    }
    const v = { command: str(x.command, `${p}.command`, errors), result: str(x.result, `${p}.result`, errors) };
    if (typeof x.evidence === 'string' && x.evidence.trim()) v.evidence = str(x.evidence, `${p}.evidence`, errors);
    return v;
  });
  warnings.push(...soft);
  return { ok: errors.length === 0, errors, warnings, notes };
}

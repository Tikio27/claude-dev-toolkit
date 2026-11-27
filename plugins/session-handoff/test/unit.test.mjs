import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactText, redactDeep, isSensitivePath } from '../lib/redact.mjs';
import { validateNotes } from '../lib/notes.mjs';
import { renderHandoff, parseHandoff } from '../lib/render.mjs';

test('redacts known credential formats', () => {
  const secrets = [
    'sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'github_pat_11ABCDEFG0123456789_abcdefghijklmnop',
    'AKIAIOSFODNN7EXAMPLE',
    'xoxb-1234567890-abcdefghij',
    'AIzaSyA1234567890abcdefghijklmnopqrstuv',
    'sk_live_abcdefghijklmnop1234',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  ];
  for (const s of secrets) {
    const r = redactText(`value: ${s} end`);
    assert.ok(!r.text.includes(s), `leaked ${s}: ${r.text}`);
    assert.ok(r.count >= 1);
  }
});

test('redacts assignments, URLs with credentials, bearer tokens and key blocks', () => {
  const cases = [
    ['DATABASE_PASSWORD=hunter2-super-secret', 'hunter2-super-secret'],
    ['"client_secret": "abc123def456"', 'abc123def456'],
    ['https://user:p4ssw0rd@example.com/repo.git', 'p4ssw0rd'],
    ['https://x-access-token:tok3nvalue@github.com/o/r', 'tok3nvalue'],
    ['Authorization: Bearer abcdef0123456789xyz', 'abcdef0123456789xyz'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----', 'MIIEow'],
  ];
  for (const [input, secret] of cases) {
    const r = redactText(input);
    assert.ok(!r.text.includes(secret), `leaked from "${input}": ${r.text}`);
  }
  assert.match(redactText('API_TOKEN=abcdef123456').text, /^API_TOKEN=\[REDACTED\]$/);
});

test('does not redact git SHAs, ordinary prose or short values', () => {
  const safe = [
    'HEAD is 3f2a9c1e5b7d4a6f8e0c2b4d6f8a0c2e4b6d8f0a',
    'token usage: 12000 tokens per turn',
    'password reset flow is broken',
    'fingerprint 9a8b7c6d5e4f3a2b',
  ];
  for (const s of safe) assert.equal(redactText(s).text, s);
});

test('redactDeep walks objects and counts', () => {
  const tally = { count: 0, kinds: new Set() };
  const out = redactDeep({ a: ['ghp_abcdefghijklmnopqrstuvwxyz0123456789'], b: { c: 'fine' } }, tally);
  assert.equal(out.a[0], '[REDACTED]');
  assert.equal(out.b.c, 'fine');
  assert.equal(tally.count, 1);
});

test('sensitive paths', () => {
  for (const p of ['.env', 'config/.env.production', 'certs/server.key', 'id_rsa', '.npmrc', 'secrets.yaml', 'app/credentials.json', 'infra/terraform.tfstate'])
    assert.ok(isSensitivePath(p), p);
  for (const p of ['src/env.js', 'README.md', 'src/keyboard.ts', 'docs/secrets-management.md'])
    assert.ok(!isSensitivePath(p), p);
  assert.ok(isSensitivePath('conf/vault.hcl', [/vault\.hcl$/]));
});

test('notes validation: task required, shapes enforced, unknown fields warned', () => {
  assert.equal(validateNotes({}).ok, false);
  assert.equal(validateNotes([]).ok, false);
  const v = validateNotes({ task: 'x', extra: 1, decisions: ['d1', { decision: 'd2', rationale: 'r' }], validation: [{ command: 'c', result: 'ok' }] });
  assert.ok(v.ok);
  assert.deepEqual(v.notes.decisions, [{ decision: 'd1' }, { decision: 'd2', rationale: 'r' }]);
  assert.equal(v.notes.validation[0].evidence, undefined);
  assert.ok(v.warnings.some((w) => w.includes('extra')));
  assert.equal(validateNotes({ task: 'x', validation: [{ command: 'c' }] }).ok, false);
  assert.equal(validateNotes({ task: 'x', next_steps: 'not-a-list' }).ok, true); // soft: dropped with warning
});

test('render: evidence separates verified from unverified; trailer round-trips', () => {
  const snap = { isRepo: false, root: '/tmp/x', name: 'x', generatedAt: '2026-01-01T00:00:00.000Z', stack: [] };
  const { notes } = validateNotes({ task: 'T', validation: [{ command: 'a', result: 'pass', evidence: 'exit 0' }, { command: 'b', result: 'pass' }] });
  const { markdown } = renderHandoff(snap, notes);
  assert.match(markdown, /Verified in the previous session[\s\S]*`a`/);
  assert.match(markdown, /Unverified[\s\S]*`b`/);
  const { meta, markdown: body } = parseHandoff(markdown);
  assert.equal(meta.root, '/tmp/x');
  assert.ok(!body.includes('session-handoff:meta'));
});

import { parseLineNotes, parseNotesText } from '../lib/notes.mjs';

test('line-format notes: lists, structured items, continuations, comments, bad lines', () => {
  const { notes, warnings } = parseLineNotes([
    '# comment',
    'task: Add helpers',
    'status: sub done',
    'progress: Implemented sub()',
    'progress: Drafted mul()',
    'decision: Pure arrow functions | Matches add()',
    'decision: No classes',
    'question: BigInt for mul()?',
    'Next: Write tests for mul()',
    '  and run them',
    'next step: Wire the flag',
    "validation: node --test | 2 passed | exit 0 observed, it's fine",
    'validation: npm run lint | clean',
    'pending approval: Expose the flag',
    'garbage line without colon',
  ].join('\n'));
  assert.equal(notes.task, 'Add helpers');
  assert.deepEqual(notes.progress, ['Implemented sub()', 'Drafted mul()']);
  assert.deepEqual(notes.decisions, [{ decision: 'Pure arrow functions', rationale: 'Matches add()' }, 'No classes']);
  assert.deepEqual(notes.next_steps, ['Write tests for mul() and run them', 'Wire the flag']);
  assert.deepEqual(notes.validation[0], { command: 'node --test', result: '2 passed', evidence: "exit 0 observed, it's fine" });
  assert.deepEqual(notes.validation[1], { command: 'npm run lint', result: 'clean' });
  assert.deepEqual(notes.pending_approvals, ['Expose the flag']);
  assert.equal(warnings.length, 1);
  assert.ok(validateNotes(notes).ok);
  assert.equal(parseNotesText('{"task":"j"}').notes.task, 'j');
  assert.ok(parseNotesText('{bad').error);
});

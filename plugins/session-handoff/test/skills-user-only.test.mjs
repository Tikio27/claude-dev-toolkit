// Guards the control that keeps handoffs user-only: both skills must carry `disable-model-invocation: true` (verified effective on Claude Code 2.1.309 with the
// engine's own Skill-tool path; see docs/COMPATIBILITY.md). Dropping it would let the model start a handoff (which runs without a dialog in auto mode).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const SKILLS = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills');
const frontmatter = (name) => { const t = readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8'); assert.ok(t.startsWith('---\n'), `${name}: frontmatter`); return t.slice(4, t.indexOf('\n---\n', 4)); };

for (const name of ['handoff', 'resume']) {
  test(`skill ${name}: user-only (disable-model-invocation: true) and nothing that widens its reach`, () => {
    const fm = frontmatter(name);
    assert.match(fm, /^disable-model-invocation: true$/m);
    assert.match(fm, new RegExp(`^name: ${name}$`, 'm'));
    assert.doesNotMatch(fm, /^allowed-tools:/m, 'a skill must not pre-approve tools');
    assert.doesNotMatch(fm, /^user-invocable:\s*false/m, 'the user must still be able to invoke it');
  });
}

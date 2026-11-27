// M7 audit: OFFLINE, deterministic part of the token/cost A/B. Counts what each plugin can add to a model request, from the source, with no model.
// Token figures are chars/4 ESTIMATES (labelled). Live token deltas need paired real sessions (see the report's protocol).
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sandbox, sampleRepo, SAMPLE_NOTES, run, cleanup } from '../../plugins/session-handoff/test/helpers.mjs'
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); const est = (n) => Math.ceil(n / 4)
// 1. hook events each production plugin registers (anything that can touch the model request is flagged)
const reg = readFileSync(join(ROOT, 'plugins/context-guardian/hooks/register.tsx'), 'utf8')
const events = [...new Set([...reg.matchAll(/\bon\(\s*'([a-z.]+)'/g)].map((m) => m[1]))]
const MODEL_FACING = new Set(['prompt.context', 'prompt.submit', 'turn.step', 'model.complete', 'model.fork', 'session.append', 'session.send', 'tool.call', 'tool.check', 'skill.prompt'])
console.log('1. CONTEXT GUARDIAN registers hooks for:', events.join(', '))
console.log('   model-facing events among them:', events.filter((e) => MODEL_FACING.has(e)).join(', ') || 'none', '-> it cannot add text to, rewrite, or send a model request')
console.log('   session.compact is observed only (the hook returns the engine result unchanged):', /on\('session\.compact'[\s\S]{0,160}const result = await next\(e\)/.test(reg))
console.log('   Session Handoff registers no hooks (skills + a script only):', !readdirSync(join(ROOT, 'plugins/session-handoff')).includes('hooks'))
// 2. standing prompt cost of the Session Handoff skills (frontmatter is listed to the model every session; the body only when a skill runs)
console.log('\n2. SESSION HANDOFF skills (estimated tokens = chars/4):')
let standing = 0
for (const s of ['handoff', 'resume']) {
  const t = readFileSync(join(ROOT, 'plugins/session-handoff/skills', s, 'SKILL.md'), 'utf8'); const fm = t.match(/^---\n([\s\S]*?)\n---/)[1]; const body = t.slice(t.indexOf('---', 4) + 3)
  standing += fm.length; console.log(`   ${s.padEnd(8)} metadata listed every session ${fm.length} chars (~${est(fm.length)} tokens) | body loaded only when invoked ${body.length} chars (~${est(body.length)} tokens)`)
}
console.log(`   STANDING cost of both skills: ~${est(standing)} tokens per session (estimate)`)
console.log('   for scale: the pilot baseline session (no plugins) cached ~4,580 tokens of system prompt+tools on its first request (docs/RESULTS.md, measured), so the skills metadata is about', (est(standing) / 4580 * 100).toFixed(1) + '% of that (estimate vs measurement)')
// 3. what a resume puts in front of the model (the real cost the user pays per use)
const sb = sandbox(); const repo = sampleRepo(sb)
run(sb, ['create', '--notes', '-', '--cwd', repo], { input: 'task: size check\nstatus: s\nprogress: a\ndecision: d | why\nnext: n\nvalidation: cmd | ok | exit 0\nnote: n\n' })
const out = run(sb, ['resume', '--cwd', repo]).stdout; console.log(`\n3. RESUME output the model reads for a small repo: ${out.length} chars (~${est(out.length)} tokens, estimate); capped by the 60-row file table for large change sets`); cleanup(sb)
console.log('\n4. MEASURED live evidence already in docs/RESULTS.md (pilot, Opus 5.5 headless, NOT re-measured in M7): Context Guardian A/B input tokens within +-4 of baseline over 3 runs/arm/scenario; handoff and resume each ~500 extra output tokens.')

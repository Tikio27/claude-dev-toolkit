// A/B measurement of Context Guardian in real headless Claude Code sessions.
// Arm A: no mod. Arm B: --plugin-dir plugins/context-guardian. Runs alternate
// A,B,A,B... so drift in API latency affects both arms alike.
// Isolation: user settings/plugins not loaded, no MCP servers, no session
// persistence, budget-capped per run. Uses your Claude Code login.
//   node scripts/guardian-ab.mjs [runsPerArm=3]
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MOD = join(ROOT, 'plugins', 'context-guardian')
const RUNS = Number(process.argv[2] || 3)
const base = realpathSync(mkdtempSync(join(tmpdir(), 'guardian-ab-')))
const work = join(base, 'work'); mkdirSync(work)
writeFileSync(join(work, 'notes.txt'), 'alpha\nbeta\ngamma\n')

const SCENARIOS = {
  trivial: { prompt: 'Reply with exactly: OK', tools: [] },
  tools: { prompt: 'Use the Read tool to read notes.txt, then run `wc -l notes.txt` with Bash, then reply with the line count only.', tools: ['Read', 'Bash(wc:*)'] },
}

function run(arm, scenario, i) {
  const debug = join(base, `${scenario}-${arm}-${i}.log`)
  const args = ['-p', '--output-format', 'json', '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence',
    '--max-budget-usd', '0.5', '--debug-file', debug]
  if (arm === 'mod') args.push('--plugin-dir', MOD)
  if (SCENARIOS[scenario].tools.length) args.push('--allowedTools', ...SCENARIOS[scenario].tools)
  const t0 = Date.now()
  const r = spawnSync('claude', args, { cwd: work, input: SCENARIOS[scenario].prompt, encoding: 'utf8', timeout: 300_000 })
  const wall = Date.now() - t0
  const j = JSON.parse(r.stdout)
  const log = readFileSync(debug, 'utf8')
  const hooks = [...log.matchAll(/hooks module context-guardian@inline (\S+) settled in ([\d.]+)ms/g)].map((m) => ({ event: m[1], ms: Number(m[2]) }))
  const modProblems = log.split('\n').filter((l) => /context-guardian/.test(l) && /(error|fail|refus|skipped|did not load|threw)/i.test(l))
  const apiRequests = (log.match(/\[API:request\]|Sending request|API request/gi) || []).length
  return {
    arm, scenario, i, wall, ms: j.duration_ms, apiMs: j.duration_api_ms, turns: j.num_turns, cost: j.total_cost_usd, isError: j.is_error,
    input: j.usage.input_tokens, cacheWrite: j.usage.cache_creation_input_tokens, cacheRead: j.usage.cache_read_input_tokens, output: j.usage.output_tokens,
    models: Object.fromEntries(Object.entries(j.modelUsage || {}).map(([k, v]) => [k, (v.inputTokens ?? 0) + (v.outputTokens ?? 0) + (v.cacheReadInputTokens ?? 0) + (v.cacheCreationInputTokens ?? 0)])),
    hooks, modProblems, apiRequests,
  }
}

const results = []
for (const scenario of Object.keys(SCENARIOS)) {
  for (let i = 0; i < RUNS; i++) {
    for (const arm of ['base', 'mod']) {
      const r = run(arm, scenario, i)
      results.push(r)
      process.stderr.write(`${scenario} ${arm} #${i}: ${r.ms} ms, in ${r.input}+${r.cacheWrite}w+${r.cacheRead}r, out ${r.output}, models ${Object.keys(r.models).join('+')}\n`)
    }
  }
}
writeFileSync(join(base, 'results.json'), JSON.stringify(results, null, 2))

const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }
console.log(`Context Guardian A/B, ${RUNS} runs per arm per scenario (medians). Raw: ${join(base, 'results.json')}\n`)
console.log('| Scenario | Arm | Wall ms | API ms | Turns | Input (uncached/cache-write/cache-read) | Output | Cost USD | Models seen |')
console.log('|---|---|---|---|---|---|---|---|---|')
for (const scenario of Object.keys(SCENARIOS)) for (const arm of ['base', 'mod']) {
  const rs = results.filter((r) => r.scenario === scenario && r.arm === arm)
  const models = [...new Set(rs.flatMap((r) => Object.keys(r.models)))].join(', ')
  console.log(`| ${scenario} | ${arm} | ${med(rs.map((r) => r.wall))} | ${med(rs.map((r) => r.apiMs))} | ${med(rs.map((r) => r.turns))} | ${med(rs.map((r) => r.input))}/${med(rs.map((r) => r.cacheWrite))}/${med(rs.map((r) => r.cacheRead))} | ${med(rs.map((r) => r.output))} | ${med(rs.map((r) => r.cost)).toFixed(4)} | ${models} |`)
}
const hookRows = results.filter((r) => r.arm === 'mod').flatMap((r) => r.hooks)
console.log('\nHook settle times in the mod arm (engine debug log; "next() included", i.e. the engine\'s own step for that event is inside the figure):\n')
console.log('| Event | Calls | Median ms | Max ms |')
console.log('|---|---|---|---|')
for (const ev of [...new Set(hookRows.map((h) => h.event))]) {
  const xs = hookRows.filter((h) => h.event === ev).map((h) => h.ms)
  console.log(`| ${ev} | ${xs.length} | ${med(xs)} | ${Math.max(...xs)} |`)
}
const problems = results.flatMap((r) => r.modProblems)
console.log(`\nMod problems in debug logs: ${problems.length ? problems.join('\n') : 'none'}`)
const extraModels = results.filter((r) => r.arm === 'mod').flatMap((r) => Object.keys(r.models)).filter((m) => !results.some((b) => b.arm === 'base' && m in b.models))
console.log(`Models used only with the mod: ${extraModels.length ? [...new Set(extraModels)].join(', ') : 'none'}`)
console.log(`Errors: ${results.filter((r) => r.isError).length}`)

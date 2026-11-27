// M7 audit: hook durations from the REAL engine, mined from retained debug logs of live sessions (M2-M6 harness runs), grouped by what was loaded.
// The engine logs "hooks module <plugin>@inline <event> settled in N ms (worker hop, next() included)": that figure INCLUDES the engine's own step
// for the event and the worker hop, and these sessions ran under an emulated terminal with other load, so it is an upper bound on the plugin's cost.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
const root = join(homedir(), 'claude-toolkit-m2', 'logs'); const groups = new Map(); let logs = 0
const st = (a) => { if (!a.length) return 'no samples'; const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; return `n=${String(a.length).padStart(3)} median ${q(0.5).toFixed(1).padStart(5)} | p95 ${q(0.95).toFixed(1).padStart(5)} | max ${s[s.length - 1].toFixed(1).padStart(6)} ms` }
for (const run of readdirSync(root)) {
  const f = join(root, run, 'debug.log'); if (!existsSync(f)) continue; const t = readFileSync(f, 'utf8'); logs++
  const loaded = [...t.matchAll(/Loaded inline plugin from path: (\S+)/g)].map((m) => m[1]); const cg = loaded.find((n) => /^cg-/.test(n)) || (loaded.includes('context-guardian') ? 'context-guardian' : null); if (!cg) continue
  const others = loaded.filter((n) => n !== cg && !/^cg-/.test(n)); const fault = /fault/.test(cg) || loaded.some((n) => /^band-ctl/.test(n))
  const family = fault ? 'fault-injected or band-control copies (excluded from conclusions)' : (others.some((n) => /superpowers|codex|frontend/.test(n)) ? 'with third-party plugins (coexistence runs)' : (/\/v1\/messages/.test(t) ? `${/m[345]$/.test(cg) ? 'current build (cg-m3/4/5)' : 'earlier build (' + cg + ')'}, with real model turns` : `${/m[345]$/.test(cg) ? 'current build (cg-m3/4/5)' : 'earlier build (' + cg + ')'}, no model turn`))
  const g = groups.get(family) || { 'session.measure': [], 'turn.complete': [], runs: 0 }; g.runs++; groups.set(family, g)
  for (const m of t.matchAll(/hooks module context-guardian@inline (session\.measure|turn\.complete) settled in ([\d.]+)ms/g)) g[m[1]].push(+m[2])
}
console.log(`debug logs scanned: ${logs}`)
for (const [fam, g] of [...groups].sort()) { console.log(`\n${fam}  (${g.runs} runs)`); console.log('   session.measure ', st(g['session.measure'])); console.log('   turn.complete   ', st(g['turn.complete'])) }

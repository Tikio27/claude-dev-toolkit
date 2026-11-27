// M7 audit: handoffs written by earlier versions (pre-M6 = git 4f40336, and M6 = git f47ab25, which stored identity digests) are created with the REAL old code
// (extracted from git) and resumed with the current code.
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { sandbox, gitIn, write, cleanup, syntheticSecrets } from '../../plugins/session-handoff/test/helpers.mjs'
const ROOT = new URL('../..', import.meta.url).pathname
const extract = (rev) => { const d = mkdtempSync(join(tmpdir(), 'm7old-')); execFileSync('sh', ['-c', `git -C ${ROOT} archive ${rev} plugins/session-handoff | tar -x -C ${d}`]); return join(d, 'plugins/session-handoff/scripts/handoff.mjs') }
const VERSIONS = [['pre-M6 (4f40336)', extract('4f40336')], ['M6 (f47ab25)', extract('f47ab25')]]
let OLD = '', NEW = new URL('../../plugins/session-handoff/scripts/handoff.mjs', import.meta.url).pathname
const S = syntheticSecrets(3); const out = []
function scenario(label, dirName, branch, mutate) {
  for (const [vlabel, path] of VERSIONS) one(vlabel + ': ' + label, path, dirName, branch, mutate)
}
function one(label, oldPath, dirName, branch, mutate) {
  OLD = oldPath
  const sb = sandbox(); const repo = join(sb.base, dirName); mkdirSync(repo); gitIn(sb.env, repo, 'init', '-q'); write(repo, 'a.txt', '1\n'); gitIn(sb.env, repo, 'add', '.'); gitIn(sb.env, repo, 'commit', '-qm', 'one')
  if (branch !== 'main') gitIn(sb.env, repo, 'checkout', '-q', '-b', branch); write(repo, 'wip.txt', 'w\n')
  const env = { ...sb.env, SESSION_HANDOFF_DIR: undefined, XDG_STATE_HOME: join(sb.base, 'state') }; delete env.SESSION_HANDOFF_DIR      // the DEFAULT per-user store, as real users have
  const mk = spawnSync(process.execPath, [OLD, 'create', '--notes', '-', '--cwd', repo], { env, input: 'task: written by the old code\n', encoding: 'utf8' })
  if (mutate) mutate(sb, repo)
  const rs = spawnSync(process.execPath, [NEW, 'resume', '--cwd', repo, '--json'], { env, encoding: 'utf8' }); let v = '?', why = ''
  try { const j = JSON.parse(rs.stdout); v = j.verdict; why = (j.checks || []).filter((c) => c.level !== 'ok').map((c) => c.id).join(',') } catch { v = 'ERR ' + rs.stderr.slice(0, 80) }
  out.push([label, mk.status === 0 ? 'old create ok' : 'old create FAILED', v, why]); cleanup(sb)
}
scenario('ordinary repo and branch, unchanged', 'app', 'main')
scenario('ordinary repo, branch switched afterwards', 'app', 'main', (sb, repo) => gitIn(sb.env, repo, 'checkout', '-q', '-b', 'other'))
scenario('ordinary repo, new commit afterwards', 'app', 'main', (sb, repo) => { write(repo, 'b.txt', '2\n'); gitIn(sb.env, repo, 'add', 'b.txt'); gitIn(sb.env, repo, 'commit', '-qm', 'two') })
scenario('SECRET-SHAPED BRANCH (old code stored it raw), unchanged', 'app', 'rotate-' + S.stripe)
scenario('SECRET-SHAPED BRANCH, switched to a different secret-shaped one', 'app', 'rotate-' + S.stripe, (sb, repo) => gitIn(sb.env, repo, 'checkout', '-q', '-b', 'rotate-' + S.stripe2))
scenario('SECRET-SHAPED DIRECTORY NAME (store dir is keyed by the name), unchanged', 'proj-' + S.stripe, 'main')
console.log('OLD-CODE HANDOFF -> CURRENT-CODE RESUME'); for (const r of out) console.log(' ', r[0].padEnd(96), '|', r[1], '| verdict', r[2], r[3] ? '(' + r[3] + ')' : '')

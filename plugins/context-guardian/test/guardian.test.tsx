// Engine-level tests: the mod loaded by Claude Code's own test host
// (`claude plugin test plugins/context-guardian`). Hooks registered with the
// test's `on` stand for the engine beneath the mod, and record what it asked.
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const SURFACES = ['terminal', 'desktop'] as const

const BAND = {
  plugin: 'context-guardian',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

const PANE = {
  plugin: 'context-guardian',
  component: 'Pane',
  requestId: 'context-guardian',
  props: { title: 'Context Guardian', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

// Ops the mod must never trigger on its own.
const FORBIDDEN = ['prompt.submit', 'session.send', 'session.append', 'session.compact', 'model.complete', 'model.fork',
  'fs.read', 'fs.write', 'fs.list', 'process.spawn', 'store.get', 'store.set', 'config.set'] as const        // Phase 4: it never writes configuration

type World = { sessionId?: string | Error; configRows?: unknown[] | Error; commandNames?: string[] | Error; gate?: Promise<void>; breakdown?: unknown; breakdownCalls: string[]; allowCompact?: boolean; toasts: string[]; fills: Array<{ text: string; mode: string }>; opened: string[]; openOpts: Array<Record<string, unknown>>; forbidden: string[]; draft: string; fillRefusal?: 'no_composer' | 'dialog'; usage: unknown }

function world(on: On, init: Partial<World> = {}): World {
  const w: World = { breakdownCalls: [], toasts: [], fills: [], opened: [], openOpts: [], forbidden: [], draft: '', usage: { startedAt: 0, context: { window: 200000 }, rateLimits: [] }, ...init }
  let now = 1_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('command.register', () => ({ value: { command: 'guardian' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', async (_, e) => {
    if (e?.breakdown) {
      w.breakdownCalls.push(e.breakdown)
      const answer = w.breakdown            // what the engine knew when the read started
      if (w.gate) { const g = w.gate; w.gate = undefined; await g }
      if (answer instanceof Error) throw answer
      const base = (w.usage instanceof Error ? { startedAt: 0, context: { window: 200000 }, rateLimits: [] } : w.usage) as { context: object }
      return { value: { ...base, context: { ...base.context, ...(answer ? { breakdown: answer } : {}) } } as never }
    }
    if (w.usage instanceof Error) throw w.usage
    return { value: w.usage as never }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.id', () => { if (w.sessionId instanceof Error) throw w.sessionId; return { value: w.sessionId ?? 'session-1' } })
  // Phase 4A: the two local reads of /guardian setup
  on('config.list', () => { if (w.configRows instanceof Error) throw w.configRows; return { value: (w.configRows ?? []) as never } })
  on('command.list', () => { if (w.commandNames instanceof Error) throw w.commandNames; return { value: (w.commandNames ?? ['guardian', 'session-handoff:handoff']).map((name) => ({ name, description: '', source: 'plugin' })) as never } })
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('turn.complete', (_, e) => ({ text: e.answer, ...(e.usage ? { usage: e.usage } : {}) }))
  on('ui.toast', (_, e) => { w.toasts.push(e.text); return { value: undefined } })
  on('ui.open', (_, e) => { w.opened.push(e.id); w.openOpts.push(e as never); return { value: { isPlaced: true } } })
  on('prompt.read', () => ({ value: { text: w.draft, cursor: w.draft.length } }))
  on('prompt.fill', (_, e) => {
    if (w.fillRefusal) return { isFilled: false, refusal: w.fillRefusal, text: w.draft, cursor: 0 }
    w.fills.push({ text: e.text, mode: e.mode }); w.draft = e.text
    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  // The engine's own drawing beneath the mod, for when the band steps aside.
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })
  for (const name of FORBIDDEN) {
    if (name === 'session.compact' && w.allowCompact) continue
    if (name === 'process.spawn') {
      // A streaming event: its hook is an async generator.
      on(name, (async function* () { w.forbidden.push(name); return { deny: 'test: forbidden' } }) as never)
      continue
    }
    on(name as never, ((_: unknown, e: unknown) => { w.forbidden.push(name); return { deny: 'test: forbidden' } }) as never)
  }
  return w
}

const start = ($: any) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
const measure = ($: any, percent: number | undefined, tokens?: number, window = 200000) =>
  $.session.measure({ context: { window, ...(tokens !== undefined ? { tokens } : {}), ...(percent !== undefined ? { percent } : {}) }, rateLimits: [], changed: ['context'] })
const turn = ($: any, usage?: object, extra: object = {}) =>
  $.turn.complete({ answer: 'done', durationMs: 4200, isAborted: false, turnId: `t${Math.random()}`, reason: 'answer', ...(usage ? { usage } : {}), ...extra })
const USAGE = { input_tokens: 120, output_tokens: 900, cache_read_input_tokens: 48000, cache_creation_input_tokens: 2000, model: 'claude-test' }

async function bandText($: any, surface: typeof SURFACES[number]) {
  const ui = await $.ui.mount({ ...BAND, surface })
  const label = (await ui.find({ type: 'Text', text: /^CTX/ }))?.text
  // The band's other texts: the status word and the dim info line.
  const status = (await ui.find({ type: 'Text', text: /^(▲WARN|✖CRIT|OK|WARN|CRIT)$/ }))?.text ?? ''
  const info = (await ui.find({ type: 'Text', text: /waiting|\/|\bin \d|cache/ }))?.text ?? ''
  const detail = `${status} ${info}`.trim()
  const hasHandoff = (await ui.find({ key: 'handoff' })) !== undefined
  await ui.unmount()
  return { label, detail, hasHandoff }
}

test('band before any measurement: no invented figures', async ($, on) => {
  world(on)
  await start($)
  for (const s of SURFACES) {
    const b = await bandText($, s)
    expect(b.label).toBe('CTX —')
    expect(b.detail).toMatch(/waiting for the first response/)
    expect(b.hasHandoff).toBe(false)
  }
})

test('band shows real figures: fill, tokens, last turn and cache share', async ($, on) => {
  world(on)
  await start($)
  await measure($, 25, 50000)
  await turn($, USAGE)
  for (const s of SURFACES) {
    const b = await bandText($, s)
    expect(b.label).toBe('CTX 25%')
    expect(b.detail).toMatch(/50k\/200k/)
    expect(b.detail).toMatch(/in 50k out 900/) // 120 + 48000 + 2000 input
    expect(b.detail).toMatch(/cache 96%/)
    expect(b.hasHandoff).toBe(false)
  }
})

test('warning at 60%, critical at 80%, each once per crossing, re-armed after a drop', async ($, on) => {
  const w = world(on)
  await start($)
  await measure($, 59); expect(w.toasts.length).toBe(0)
  await measure($, 60); expect(w.toasts.length).toBe(1); expect(w.toasts[0]).toMatch(/Context at 60%/)
  await measure($, 70); await measure($, 79); expect(w.toasts.length).toBe(1) // suppressed
  await measure($, 80); expect(w.toasts.length).toBe(2); expect(w.toasts[1]).toMatch(/Consider a handoff now: \/session-handoff:handoff/)
  await measure($, 95); await measure($, 77); expect(w.toasts.length).toBe(2) // 77 is within hysteresis of 80
  await measure($, 30) // e.g. after /compact: both re-armed
  await measure($, 64); expect(w.toasts.length).toBe(3)
  await measure($, 85); expect(w.toasts.length).toBe(4)
  const b = await bandText($, 'terminal')
  expect(b.label).toBe('CTX 85%')
  expect(b.detail).toMatch(/✖CRIT/)
})

test('thresholds are configurable', { options: { warn_percent: 40, critical_percent: 50 } }, async ($, on) => {
  const w = world(on)
  await start($)
  await measure($, 45); expect(w.toasts).toHaveLength(1)
  await measure($, 50); expect(w.toasts).toHaveLength(2)
  expect(w.toasts[1]).toMatch(/Context at 50%/)
})

test('invalid thresholds fall back to defaults and say so', { options: { warn_percent: 90, critical_percent: 80 } }, async ($, on) => {
  const w = world(on)
  await start($)
  expect(w.toasts[0]).toMatch(/must be below critical_percent/)
  await measure($, 61); expect(w.toasts).toHaveLength(2)
})

test('missing or unavailable metrics degrade without errors', async ($, on) => {
  const w = world(on, { usage: new Error('usage unavailable') })
  await start($) // usage() fails at start
  expect((await bandText($, 'terminal')).label).toBe('CTX —')
  await measure($, undefined) // window only, no fill yet
  expect((await bandText($, 'terminal')).label).toBe('CTX —')
  await measure($, undefined, 150000) // tokens + window, no percent: derived
  expect((await bandText($, 'terminal')).label).toBe('CTX 75%')
  await turn($, undefined, { isAborted: true, reason: 'aborted' }) // interrupted: no usage
  await turn($, { input_tokens: 10, output_tokens: 5 }) // no cache figures
  const b = await bandText($, 'terminal')
  expect(b.detail).toMatch(/in 10 out 5/)
  expect(b.detail).not.toMatch(/cache/)
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /interrupted/ }))?.text).toMatch(/—/)
  expect((await ui.find({ type: 'Text', text: /rate limits: not reported/ }))).toBeDefined()
  await ui.unmount()
  // Rate limits are shown only when the API reported them.
  await $.session.measure({ context: { window: 200000, percent: 75 }, rateLimits: [{ kind: 'five_hour', percentUsed: 36, resetsAt: '2026-10-22T02:20:00.000Z' }], changed: ['rateLimits'] })
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /rate limit/ }))?.text).toBe('5-hour rate limit 36% used, resets 2026-10-22 02:20 UTC')
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('subagent turns are not counted as main-window turns', async ($, on) => {
  world(on)
  await start($)
  await turn($, USAGE, { agentId: 'agent-1' })
  expect((await bandText($, 'terminal')).detail).not.toMatch(/\bin \d/)
})

test('/clear resets the session: figures, history and alerts', async ($, on) => {
  const w = world(on)
  await start($)
  await measure($, 82, 164000); await turn($, USAGE)
  expect(w.toasts).toHaveLength(1)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } as never })
  const b = await bandText($, 'terminal')
  expect(b.label).toBe('CTX —')
  expect(b.detail).not.toMatch(/\bin \d/)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /No completed turns yet/ })).toBeDefined()
  await ui.unmount()
  await measure($, 81); expect(w.toasts).toHaveLength(2) // re-armed in the new conversation
})

test('Prepare handoff: only on press, only into an empty prompt, never sent', async ($, on) => {
  const w = world(on)
  await start($)
  await measure($, 65)
  expect(w.fills).toEqual([]) // threshold alone fills nothing
  for (const surface of SURFACES) {
    w.fills = []; w.draft = ''
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'handoff' })
    expect(w.fills).toEqual([{ text: '/session-handoff:handoff', mode: 'replace' }])
    await ui.unmount()
  }
  // A draft in the box is never overwritten.
  w.fills = []; w.draft = 'half-typed question'
  let ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'handoff' })
  expect(w.fills).toEqual([])
  expect(w.toasts.at(-1)).toMatch(/has a draft/)
  await ui.unmount()
  // A host with no prompt box: tell the person what to type instead.
  w.draft = ''; w.fillRefusal = 'no_composer'
  ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'handoff' })
  expect(w.toasts.at(-1)).toMatch(/Type \/session-handoff:handoff/)
  await ui.unmount()
  expect(w.forbidden).toEqual([]) // in particular: no prompt.submit
})

test('handoff command is configurable and can be turned off', { options: { handoff_command: '' } }, async ($, on) => {
  const w = world(on)
  await start($)
  await measure($, 90)
  expect((await bandText($, 'terminal')).hasHandoff).toBe(false)
  expect(w.toasts[0]).toMatch(/\/compact or a fresh session/)
})

test('pane: /guardian opens it; it lists per-turn rows and compactions', async ($, on) => {
  const w = world(on, { allowCompact: true })
  const MSG = [{ role: 'user', text: 'summary', toolUses: [] }] as never
  on('session.compact', () => ({ messages: MSG, tokensBefore: 170000, tokensAfter: 30000 }))
  await start($)
  await measure($, 40, 80000); await turn($, USAGE); await turn($, USAGE)
  await $.session.compact({ trigger: 'manual', messages: MSG } as never)
  const r = await $.command.run({ command: 'guardian', args: '' } as never)
  expect(w.opened).toEqual(['context-guardian'])
  expect((r as { text: string }).text).toMatch(/pane opened/)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /^\s+2\s+50k\s+900/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /compaction ·/ }))?.text).toBe('1 compaction · last manual: conversation 170k → 30k')
    expect((await ui.find({ type: 'Text', text: /not the full request/ }))?.text).toBe('(conversation size as Claude Code counts it, not the full request)')
    expect((await ui.find({ type: 'Text', text: /^trend/ }))?.text).toMatch(/trend [▁▂▃▄▅▆▇█·]+/)
    await ui.unmount()
  }
})

// ---- M3 dashboard (pane_layout auto) ----------------------------------------------------------------------------------
const paneAt = ($: any, columns: number, bodyRows: number, surface: 'terminal' | 'desktop' = 'terminal') =>
  $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns, scroll: { offset: 0, bodyRows } } })
const texts = async (ui: any, re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text
const REAL_USAGE = { input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 10000, cache_creation_input_tokens: 7500, model: 'claude-test' }

test('dashboard: full mode has the status header, the action row and every card', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await texts(ui, /^OK · CTX 2% · 18k of 1\.00M · AC ≈/)).toBeDefined()
    expect(await ui.find({ key: 'pane-handoff' })).toBeDefined()
    for (const t of ['Context', 'Auto-compaction', 'Last turn', 'Limits', 'Compactions', 'Session', 'Turns']) expect(await texts(ui, new RegExp(`^${t}$`))).toBe(t)   // exact title, not a substring of a note
    expect(await ui.find({ key: 'sec-overview' })).toBeUndefined()           // all cards are visible: no picker
    await ui.unmount()
  }
  expect(w.forbidden).toEqual([])
})

test('dashboard: sections mode shows one section at a time and the picker switches it', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  let ui = await paneAt($, 76, 11)
  for (const k of ['pane-handoff', 'sec-overview', 'sec-tokens', 'sec-limits', 'sec-compaction']) expect(await ui.find({ key: k })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: 'Context' }))?.text).toBe('Context')
  expect(await ui.find({ type: 'Text', text: 'Last turn' })).toBeUndefined()
  await ui.press({ key: 'sec-tokens' }); await ui.unmount()
  ui = await paneAt($, 76, 11)
  expect((await ui.find({ type: 'Text', text: 'Last turn' }))?.text).toBe('Last turn')
  expect(await ui.find({ type: 'Text', text: 'Context' })).toBeUndefined()
  expect(await ui.find({ key: 'pane-handoff' })).toBeDefined()               // still in the first rows after switching
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('dashboard: strip mode (very small pane) keeps the header and Prepare handoff, with no picker', async ($, on) => {
  world(on, { breakdown: AC_ENV })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  const ui = await paneAt($, 28, 8)
  expect(await ui.find({ key: 'pane-handoff' })).toBeDefined()
  expect(await ui.find({ key: 'sec-overview' })).toBeUndefined()
  expect(await texts(ui, /^OK · CTX 2%/)).toBeDefined()
  expect(await texts(ui, /^last in 18k out 4/)).toBeDefined()
  await ui.unmount()
})

test('dashboard: Prepare handoff works in every mode and never submits', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($); await measure($, 2, 18000, M)
  for (const [c, r] of [[100, 30], [76, 11], [28, 8]] as const) {
    w.draft = ''; w.fills = []
    const ui = await paneAt($, c, r); await ui.press({ key: 'pane-handoff' }); await ui.unmount()
    expect(w.fills).toEqual([{ text: '/session-handoff:handoff', mode: 'replace' }])
  }
  w.draft = 'half-written prompt'; w.fills = []; w.toasts = []
  const ui = await paneAt($, 76, 11); await ui.press({ key: 'pane-handoff' }); await ui.unmount()
  expect(w.fills).toEqual([]); expect(w.toasts[0]).toMatch(/has a draft/)      // a draft is never overwritten
  expect(w.forbidden).toEqual([])
})

test('dashboard: /guardian <section> opens that section; unknown arguments are ignored', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  await $.command.run({ command: 'guardian', args: 'limits' } as never)
  let ui = await paneAt($, 76, 11); expect((await ui.find({ type: 'Text', text: 'Limits' }))?.text).toBe('Limits'); await ui.unmount()
  await $.command.run({ command: 'guardian', args: 'help me' } as never)
  ui = await paneAt($, 76, 11); expect((await ui.find({ type: 'Text', text: 'Limits' }))?.text).toBe('Limits'); await ui.unmount()   // unchanged
  await $.command.run({ command: 'guardian', args: ' Tokens ' } as never)
  ui = await paneAt($, 76, 11); expect((await ui.find({ type: 'Text', text: 'Last turn' }))?.text).toBe('Last turn'); await ui.unmount()
  expect(w.opened).toEqual(['context-guardian', 'context-guardian', 'context-guardian'])
})

// ---- M4 composition and help --------------------------------------------------------------------------------------------
const CATS = [
  { name: 'System prompt', tokens: 4000, color: 'x', isDeferred: false, kind: 'used' },
  { name: 'Messages', tokens: 12000, color: 'x', isDeferred: false, kind: 'used' },
  { name: 'Free space', tokens: 900000, color: 'x', isDeferred: false, kind: 'free' },
]
const PRIVATE = { memoryFiles: [{ path: '/Users/someone/secret/CLAUDE.md', tokens: 5 }], mcpTools: [{ name: 'mcp__srv__tool', tokens: 5 }] }

test('composition: shown as an estimate next to the measured figure, from the same single local read; private lists never leak', async ($, on) => {
  const w = world(on, { breakdown: { ...AC_ENV, autoCompactThreshold: 967000, rawMaxTokens: M, categories: CATS, ...PRIVATE } })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  expect(w.breakdownCalls).toEqual(['summary'])
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await texts(ui, /^Composition \(estimate\)$/)).toBeDefined()
    expect(await texts(ui, /in use ≈16k \(estimate\) · measured 18k \(last response\)/)).toBeDefined()
    expect(await texts(ui, /^Messages\s+12k\s+75%/)).toBeDefined()
    expect(await texts(ui, /Not an exact attribution of tokens/)).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /secret|mcp__|CLAUDE\.md/ })).toBeUndefined()
    await ui.unmount()
  }
  expect(w.breakdownCalls).toEqual(['summary'])                     // opening the pane never reads again
  expect(w.forbidden).toEqual([])
})

test('composition: without categories the pane says it is not read yet; classic layout is unaffected', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await texts(ui, /not read yet/)).toBeDefined(); await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('help: /guardian help and /guardian composition navigate; Help and Back buttons switch the view', async ($, on) => {
  const w = world(on, { breakdown: { ...AC_ENV, categories: CATS } })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  await $.command.run({ command: 'guardian', args: 'help' } as never)
  let ui = await paneAt($, 100, 30)
  expect(await texts(ui, /^Help/)).toBeDefined(); expect(await ui.find({ key: 'pane-back' })).toBeDefined()
  expect(await texts(ui, /^Auto-compaction \(AC ≈\)$/)).toBeDefined(); expect(await texts(ui, /^Context % \(CTX\)$/)).toBeDefined()
  expect(await ui.find({ key: 'pane-handoff' })).toBeDefined()      // handoff stays reachable in Help
  await ui.press({ key: 'pane-back' }); await ui.unmount()
  ui = await paneAt($, 100, 30)
  expect(await ui.find({ key: 'pane-help' })).toBeDefined(); expect(await texts(ui, /^Composition \(estimate\)$/)).toBeDefined()
  await ui.press({ key: 'pane-help' }); await ui.unmount()
  ui = await paneAt($, 100, 30); expect(await ui.find({ key: 'pane-back' })).toBeDefined(); await ui.unmount()
  await $.command.run({ command: 'guardian', args: 'composition' } as never)
  ui = await paneAt($, 76, 11)
  expect(await texts(ui, /^Composition \(estimate\)$/)).toBeDefined()
  for (const k of ['sec-composition', 'sec-help']) expect(await ui.find({ key: k })).toBeDefined()
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('dashboard: the pane asks for keyboard focus and Escape-to-close; the band Details button does too', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($); await measure($, 2, 18000, M)
  await $.command.run({ command: 'guardian', args: '' } as never)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' }); await band.press({ key: 'details' }); await band.unmount()
  expect(w.openOpts).toHaveLength(2)
  for (const o of w.openOpts) { expect(o.focus).toBe(true); expect(o.closeOnEscape).toBe(true); expect(o.id).toBe('context-guardian') }
})

test('pane_layout classic keeps the earlier single-list pane and opens it as before', { options: { pane_layout: 'classic' } }, async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($); await measure($, 40, 80000); await turn($, USAGE)
  await $.command.run({ command: 'guardian', args: 'tokens' } as never)
  expect(w.openOpts[0].focus).toBeUndefined(); expect(w.openOpts[0].closeOnEscape).toBeUndefined()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await texts(ui, /^ctx 40%/)).toMatch(/80k of 200k tokens/)
  expect(await ui.find({ type: 'Text', text: 'Context' })).toBeUndefined()
  expect(await ui.find({ key: 'sec-tokens' })).toBeUndefined()
  expect(await ui.find({ key: 'pane-handoff' })).toBeDefined()
  await ui.unmount()
})

test('dashboard: after /compact the context figure is labelled stale until the next response', async ($, on) => {
  const w = world(on, { allowCompact: true, breakdown: AC_ENV })
  const MSG = [{ role: 'user', text: 'summary', toolUses: [] }] as never
  on('session.compact', () => ({ messages: MSG, tokensBefore: 60000, tokensAfter: 20000 }))
  await start($); await measure($, 30, 60000); await turn($, USAGE)
  await $.session.compact({ trigger: 'manual', messages: MSG } as never)
  let ui = await paneAt($, 100, 30)
  expect(await texts(ui, /60k of 200k tokens · as of the last response, before the compaction/)).toBeDefined()
  await ui.unmount()
  await measure($, 12, 24000)
  ui = await paneAt($, 100, 30)
  expect(await texts(ui, /before the compaction/)).toBeUndefined()
  expect(await texts(ui, /24k of 200k tokens$/)).toBeDefined()
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('dashboard: band_layout minimal draws ASCII bars and status', { options: { band_layout: 'minimal' } }, async ($, on) => {
  world(on)                                                               // no threshold reading: status follows the window (65% = warn)
  await start($); await measure($, 65, 130000)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await texts(ui, /^WARN \| CTX 65%/)).toBeDefined()
  const bar = await texts(ui, /^[#-]+ 65%$/)
  expect(bar).toBeDefined(); expect(bar).toMatch(/^#+-+ 65%$/)
  await ui.unmount()
})

test('dashboard: every mode and size renders on terminal and desktop with no forbidden operation and Prepare handoff present', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($); await measure($, 85, 170000); await turn($, USAGE); await turn($, USAGE, { isAborted: true })
  for (const surface of SURFACES) for (const [c, r] of [[160, 40], [100, 30], [46, 38], [76, 11], [50, 11], [30, 11], [28, 8], [20, 6]] as const) {
    const ui = await paneAt($, c, r, surface)
    expect(await ui.find({ key: 'pane-handoff' })).toBeDefined()
    expect(await texts(ui, /^(▲WARN|✖CRIT|OK|—)/)).toBeDefined()
    await ui.unmount()
  }
  expect(w.forbidden).toEqual([]); expect(w.fills).toEqual([])
})

test('band can be hidden, and stays out of the way of surveys', async ($, on) => {
  world(on)
  await start($)
  await measure($, 20)
  let ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, hasSurvey: true } })
  expect(await ui.find({ type: 'Text', text: /^ctx/ })).toBeUndefined()
  await ui.unmount()
  ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'hide' })
  await ui.unmount()
  ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^ctx/ })).toBeUndefined()
  await ui.unmount()
})

test('a whole session triggers no automatic command, model call, file or store access', async ($, on) => {
  const w = world(on)
  await start($)
  for (const p of [10, 45, 61, 70, 81, 92, 99]) { await measure($, p); await turn($, USAGE) }
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } as never })
  expect(w.forbidden).toEqual([])
  expect(w.fills).toEqual([])
  expect(w.opened).toEqual([]) // the pane opens only on /guardian or "Details"
})


// ---- Auto-compaction threshold -------------------------------------------
const AC_ENV = { isAutoCompactEnabled: true, autoCompactThreshold: 67000, rawMaxTokens: 100000, autocompactSource: 'env' }
const M = 1_000_000

async function compactText($: any) {
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const t = (await ui.find({ type: 'Text', text: /^AC / }))?.text
  const label = (await ui.find({ type: 'Text', text: /^CTX/ }))?.text
  await ui.unmount()
  return { t, label }
}

test('auto-compact: separate indicator, model-window figure preserved, one local read', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($)
  expect(w.breakdownCalls).toEqual([]) // not read at session start
  await measure($, 3, 33000, M)
  for (const s of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface: s })
    expect((await ui.find({ type: 'Text', text: /^CTX/ }))?.text).toBe('CTX 3%')
    expect((await ui.find({ type: 'Text', text: /^AC / }))?.text).toBe('AC ≈49%')
    await ui.unmount()
  }
  for (let i = 0; i < 5; i++) { await measure($, 3, 34000 + i, M); await turn($, USAGE) }
  expect(w.breakdownCalls).toEqual(['summary']) // once, never 'full', no per-turn reads
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^auto-compact at/ }))?.text).toBe('auto-compact at 67k tokens · compaction window 100k (set by CLAUDE_CODE_AUTO_COMPACT_WINDOW) · now ≈51% of the way')
  expect((await ui.find({ type: 'Text', text: /measured against/ }))?.text).toMatch(/the auto-compact threshold/)
  await ui.unmount()
})

test('auto-compact: 60/80 alerts measured against the threshold, once each, no duplicate from the window', async ($, on) => {
  const w = world(on, { breakdown: { ...AC_ENV, autoCompactThreshold: 500000, rawMaxTokens: M } })
  await start($)
  await measure($, 31, 310000, M)                 // ≈62% of threshold, 31% of window
  expect(w.toasts).toHaveLength(1); expect(w.toasts[0]).toMatch(/^Auto-compaction ≈62% of the way \(310k of the 500k-token threshold; approximate\)/)
  await measure($, 35, 350000, M); expect(w.toasts).toHaveLength(1)
  await measure($, 41, 410000, M)                 // ≈82% → critical
  expect(w.toasts).toHaveLength(2); expect(w.toasts[1]).toMatch(/Consider a handoff now/)
  await measure($, 62, 620000, M)                 // window crosses 60 too: still one memo, no new alert
  await measure($, 81, 810000, M)
  expect(w.toasts).toHaveLength(2)
  expect((await bandText($, 'terminal')).hasHandoff).toBe(true)
})

test('auto-compact: alert_basis "window" keeps the original alerting', { options: { alert_basis: 'window' } }, async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($)
  await measure($, 6, 60000, M)                    // ≈90% of threshold, 6% of window
  expect(w.toasts).toHaveLength(0)
  expect((await compactText($)).t).toBe('AC ≈90%') // still shown, just not alerting
  await measure($, 60, 600000, M); expect(w.toasts[0]).toMatch(/^Context at 60%/)
})

test('auto-compact: unavailable, disabled, invalid or failing reads degrade to the window, without retry loops', async ($, on) => {
  const w = world(on)
  await start($)
  for (const [breakdown, expectText, paneText] of [
    [undefined, undefined, /not available \(no breakdown reported\)/],
    [{ isAutoCompactEnabled: false, autocompactSource: 'settings' }, 'AC off', /auto-compaction is off \(settings\)/],
    [{ ...AC_ENV, autoCompactThreshold: -1 }, undefined, /not available \(no threshold reported\)/],
    [{ ...AC_ENV, autoCompactThreshold: 150000 }, undefined, /threshold above its compaction window/],
    [new Error('breakdown failed'), undefined, /breakdown could not be read/],
  ] as const) {
    w.breakdown = breakdown; w.breakdownCalls = []; w.toasts = []
    for (let i = 0; i < 4; i++) await measure($, 61, 610000, M)
    expect(w.breakdownCalls).toHaveLength(1)                          // remembered, not retried each turn
    expect((await compactText($)).t).toBe(expectText)
    expect(w.toasts.filter((t) => /Context at 61%/.test(t))).toHaveLength(1) // window basis fallback, once
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect((await ui.find({ type: 'Text', text: /auto-compact/ }))?.text).toMatch(paneText)
    await ui.unmount()
    await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } as never }) // next case starts fresh
  }
})

test('auto-compact: model switch re-reads once; /compact and /clear re-read on the next measurement', async ($, on) => {
  const w = world(on, { allowCompact: true, breakdown: { ...AC_ENV, autoCompactThreshold: 967000, rawMaxTokens: M, autocompactSource: 'model-default' } })
  const MSG = [{ role: 'user', text: 'summary', toolUses: [] }] as never
  on('session.compact', () => ({ messages: MSG, tokensBefore: 170000, tokensAfter: 30000 }))
  await start($)
  await measure($, 10, 100000, M)
  expect((await compactText($)).t).toBe('AC ≈10%')
  // Model switch: a 200k window with its own threshold.
  w.breakdown = { ...AC_ENV, autoCompactThreshold: 167000, rawMaxTokens: 200000, autocompactSource: 'model-default' }
  await measure($, 50, 100000, 200000)
  await measure($, 51, 102000, 200000)
  expect(w.breakdownCalls).toHaveLength(2)
  expect((await compactText($)).t).toBe('AC ≈61%')
  // /compact: threshold re-read after the next measurement.
  await $.session.compact({ trigger: 'manual', messages: MSG } as never)
  await measure($, 15, 30000, 200000)
  expect(w.breakdownCalls).toHaveLength(3)
  // Threshold changed by configuration between reads: the new value is used.
  w.breakdown = { ...AC_ENV, autoCompactThreshold: 67000, rawMaxTokens: 100000 }
  await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } as never })
  expect((await compactText($)).t).toBeUndefined()   // reset by /clear
  await measure($, 15, 30000, 200000)
  expect(w.breakdownCalls).toHaveLength(4)
  expect((await compactText($)).t).toBe('AC ≈45%')
  expect(w.forbidden).toEqual([])
})


// ---- Regression tests for review findings F1–F3 ---------------------------
test('F1 regression: a transient threshold failure and retry never repeat a critical alert', async ($, on) => {
  const AC200 = { ...AC_ENV, autoCompactThreshold: 167000, rawMaxTokens: 200000 }
  const w = world(on, { breakdown: AC200 })
  await start($)
  await measure($, 68, 137000, 200000)                         // ≈82% of threshold → critical
  w.breakdown = new Error('transient')
  await $.command.run({ command: 'guardian', args: '' } as never) // failed refresh
  await measure($, 68, 137000, 200000)
  w.breakdown = AC200
  await $.command.run({ command: 'guardian', args: '' } as never) // successful retry
  await measure($, 68, 137000, 200000)
  expect(w.toasts.filter((t) => /Consider a handoff now/.test(t))).toHaveLength(1)
  // A genuine drop of the firing measure re-arms; the next crossing alerts once more.
  await measure($, 40, 80000, 200000)
  await measure($, 68, 137000, 200000)
  expect(w.toasts.filter((t) => /Consider a handoff now/.test(t))).toHaveLength(2)
})

test('F1 regression: a resumed session escalates warn → critical but never repeats a level', async ($, on) => {
  const w = world(on, { usage: { startedAt: 0, context: { window: 200000, tokens: 137000, percent: 68 }, rateLimits: [] }, breakdown: { ...AC_ENV, autoCompactThreshold: 167000, rawMaxTokens: 200000 } })
  await start($)                                               // window basis: 68% → warn
  await measure($, 68, 137000, 200000)                         // threshold read: ≈82% → critical
  await measure($, 69, 138000, 200000)
  expect(w.toasts.map((t) => (/handoff now/.test(t) ? 'critical' : 'warn'))).toEqual(['warn', 'critical'])
})

test('F2 regression: a failed refresh keeps the valid threshold; a later success updates it; another window is never kept', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($)
  await measure($, 3, 33000, M)
  w.breakdown = new Error('transient')
  await $.command.run({ command: 'guardian', args: '' } as never)
  for (let i = 0; i < 3; i++) await measure($, 3, 34000, M)
  expect((await compactText($)).t).toBe('AC ≈51%')     // kept
  expect(w.breakdownCalls).toHaveLength(2)                         // no per-turn retries
  w.breakdown = { ...AC_ENV, autoCompactThreshold: 85000 }
  await $.command.run({ command: 'guardian', args: '' } as never) // later success wins
  expect((await compactText($)).t).toBe('AC ≈40%')
  // Model switch with a failing read: the old window's threshold must not be kept.
  w.breakdown = new Error('transient')
  await measure($, 20, 40000, 200000)
  expect((await compactText($)).t).toBeUndefined()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /auto-compact/ }))?.text).toMatch(/not available \(breakdown could not be read\)/)
  await ui.unmount()
})

test('F2 regression: /compact keeps the last valid reading while it is re-read', async ($, on) => {
  const w = world(on, { allowCompact: true, breakdown: AC_ENV })
  const MSG = [{ role: 'user', text: 'summary', toolUses: [] }] as never
  on('session.compact', () => ({ messages: MSG, tokensBefore: 60000, tokensAfter: 20000 }))
  await start($)
  await measure($, 3, 33000, M)
  await $.session.compact({ trigger: 'manual', messages: MSG } as never)
  expect((await compactText($)).t).toBe('AC ≈49%')      // still shown, marked for re-read
  w.breakdown = new Error('transient')
  await measure($, 2, 20000, M)                                     // re-read fails: valid reading kept
  await measure($, 2, 21000, M)
  expect(w.breakdownCalls).toHaveLength(2)                          // one re-read, not one per turn
  expect((await compactText($)).t).toBe('AC ≈31%')
})

test('F3 regression: a threshold for another window is never applied, even without a context change event', async ($, on) => {
  const w = world(on, { breakdown: { ...AC_ENV, autoCompactThreshold: 967000, rawMaxTokens: M } })
  await start($)
  await measure($, 10, 100000, M)
  w.breakdown = new Error('not ready')
  await $.session.measure({ context: { window: 200000, tokens: 150000, percent: 75 }, rateLimits: [], changed: ['cost'] })
  expect((await compactText($)).t).toBeUndefined()                 // not ≈16%
  expect(w.toasts.some((t) => /Context at 75%/.test(t))).toBe(true) // window fallback alerts
})

test('F3 regression: an older read that finishes late never overwrites a newer window\'s threshold', async ($, on) => {
  const w = world(on, { breakdown: { ...AC_ENV, autoCompactThreshold: 967000, rawMaxTokens: M } })
  await start($)
  await measure($, 3, 30000, M)
  let release!: () => void
  w.gate = new Promise<void>((r) => { release = r })              // the next read stalls
  const slow = $.command.run({ command: 'guardian', args: '' } as never) // old read for the 1M window, stalled
  w.breakdown = { ...AC_ENV, autoCompactThreshold: 167000, rawMaxTokens: 200000 }
  await measure($, 50, 100000, 200000)                             // model switch: newer read for 200k
  expect(w.breakdownCalls).toHaveLength(3)                         // both reads started; the old one is still stalled
  expect((await compactText($)).t).toBe('AC ≈60%')        // newer result already stored
  release(); await slow                                            // old read completes last
  expect((await compactText($)).t).toBe('AC ≈60%')        // 100k / 167k, not 100k / 967k
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^auto-compact at/ }))?.text).toMatch(/auto-compact at 167k tokens/)
  await ui.unmount()
})


test('F1 regression: measure switch via a definitive "off" reading does not re-arm', async ($, on) => {
  const AC200 = { ...AC_ENV, autoCompactThreshold: 167000, rawMaxTokens: 200000 }
  const w = world(on, { breakdown: AC200 })
  await start($)
  await measure($, 68, 137000, 200000)                          // ≈82% → critical (auto-compact measure)
  w.breakdown = { isAutoCompactEnabled: false, autocompactSource: 'settings' }
  await $.command.run({ command: 'guardian', args: '' } as never) // definitive: off → window measure (68%)
  await measure($, 68, 137000, 200000)
  w.breakdown = AC200
  await $.command.run({ command: 'guardian', args: '' } as never) // back on, same fill
  await measure($, 68, 137000, 200000)
  expect(w.toasts.filter((t) => /Consider a handoff now/.test(t))).toHaveLength(1)
})

test('F3 regression: after a restart on a new window, the old window\'s threshold is not applied before re-reading', async ($, on) => {
  const w = world(on, { breakdown: { ...AC_ENV, autoCompactThreshold: 967000, rawMaxTokens: M } })
  await start($)
  await measure($, 10, 100000, M)
  // A mod reload or resume: session.start reports a 200k window; the threshold is not read at start.
  w.usage = { startedAt: 0, context: { window: 200000, tokens: 150000, percent: 75 }, rateLimits: [] }
  await start($)
  expect((await compactText($)).t).toBeUndefined()                   // not ≈16%
  expect(w.toasts.some((t) => /Context at 75%/.test(t))).toBe(true)   // window fallback
})

// ---- Phase 1: responsive compact band ----------------------------------------
// Measures the MOUNTED tree independently of the view model: every Text's
// characters, each Button's "[ " + "h: " + label + " ]", and the gaps.
const ALL_SURFACES = ['terminal', 'vscode'] as const
const BAND_WIDTHS = [12, 20, 25, 30, 35, 39, 40, 50, 60, 70, 80, 90, 110, 140, 200]
type Node = { type: string; props: Record<string, unknown>; children?: unknown[] }
function measureBand(root: Node, surface: string = 'vscode') {
  const kids = (root.children ?? []) as Node[]
  const cells = (s: string) => [...s].length // the band draws only one-cell glyphs
  const widths = kids.map((k) => k.type === 'Button'
    ? cells(String(k.props.label)) + 4 + (k.props.hotkey && surface !== 'terminal' ? 3 : 0) // terminal draws no hotkey (measured)
    : cells((k.children ?? []).join('')))
  const gap = typeof root.props.gap === 'number' ? root.props.gap : 0
  const texts = kids.filter((k) => k.type === 'Text').map((k) => (k.children ?? []).join(''))
  return { width: widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, kids.length - 1), kids, texts }
}
// The mounted tree may wrap the band (e.g. beside the engine's own drawing), so
// select the Box that the context-guardian part drew, not the first Box found.
function findBand(tree: unknown, where: string): Node {
  const hits: Node[] = []
  const walk = (n: unknown) => {
    if (n === null || typeof n !== 'object') return
    const node = n as Node & { part?: { plugin?: string } }
    if (node.type === 'Box' && node.part?.plugin === 'context-guardian') { hits.push(node); return }
    for (const c of node.children ?? []) walk(c)
  }
  walk(tree)
  if (hits.length !== 1) throw new Error(`mountBand ${where}: expected exactly one context-guardian band Box, found ${hits.length}; drawn=${JSON.stringify(tree).slice(0, 400)}`)
  return hits[0]
}
async function mountBand($: any, surface: typeof ALL_SURFACES[number], columns: number) {
  const ui = await $.ui.mount({ ...BAND, surface, props: { ...BAND.props, bodyColumns: columns } })
  const tree = await ui.drawn()
  await ui.unmount()
  return findBand(tree, `${surface}/${columns}`)
}
async function checkWidths($: any, label: string) {
  for (const surface of ALL_SURFACES) for (const w of BAND_WIDTHS) {
    const root = await mountBand($, surface, w)
    expect(root.props.flexDirection).toBe('row')
    expect(root.props.flexWrap).toBe('nowrap')
    const m = measureBand(root, surface)
    if (m.kids.length > 1) expect(m.width <= w).toBe(true)           // fits, gaps and chrome included
    expect(m.texts[0]).toMatch(/^CTX /)                                 // CTX always first
    for (const t of m.texts) expect(/[\n\r]/.test(t)).toBe(false)
    for (const k of m.kids) if (k.type === 'Text') expect(k.props.wrap).toBe('truncate-end')
  }
}

test('band width: one row at every width on terminal and VS Code, in every data state', async ($, on) => {
  const MSG = [{ role: 'user', text: 'summary', toolUses: [] }] as never
  const w = world(on, { allowCompact: true, breakdown: AC_ENV })
  on('session.compact', () => ({ messages: MSG, tokensBefore: 60000, tokensAfter: 20000 }))
  await start($)
  await checkWidths($, 'no data')                                       // before the first response
  await measure($, undefined)
  await checkWidths($, 'window only')
  await measure($, 3, 33000, M); await turn($, USAGE)
  await checkWidths($, 'data, OK')
  await measure($, 6, 41000, M)                                         // ≈61% of threshold → WARN
  await checkWidths($, 'warn')
  await measure($, 8, 56000, M)                                         // ≈84% → CRIT
  await checkWidths($, 'critical')
  await $.session.compact({ trigger: 'manual', messages: MSG } as never)
  await checkWidths($, 'after /compact (reading stale)')
  w.breakdown = new Error('gone')
  await measure($, 2, 20000, M)
  await checkWidths($, 'after /compact, re-read failed (last valid kept)')
  await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } as never })
  await checkWidths($, 'after /clear')
})

test('band priority on surfaces: narrow keeps CTX, AC, status, Handoff before details', async ($, on) => {
  world(on, { breakdown: AC_ENV })
  await start($)
  await measure($, 8, 56000, M); await turn($, USAGE)
  for (const surface of ALL_SURFACES) {
    const tiny = measureBand(await mountBand($, surface, 30))
    expect(tiny.texts).toEqual(['CTX 8%', 'AC ≈84%', '✖CRIT'])
    const narrow = measureBand(await mountBand($, surface, 40))
    expect(narrow.kids.map((k) => (k.type === 'Button' ? k.props.key : (k.children ?? []).join('')))).toEqual(['CTX 8%', 'AC ≈84%', '✖CRIT', 'handoff'])
    const wide = measureBand(await mountBand($, surface, 140))
    expect(wide.kids.filter((k) => k.type === 'Button').map((k) => k.props.key)).toEqual(['handoff', 'details', 'hide'])
    expect(wide.texts.join(' ')).toMatch(/in 50k out 900 · cache 96% · 56k\/1\.00M/)
  }
})

test('band_layout minimal: stable plain ASCII, no colour, fits every width', { options: { band_layout: 'minimal' } }, async ($, on) => {
  world(on, { breakdown: AC_ENV })
  await start($)
  for (const surface of ALL_SURFACES) {
    const nd = measureBand(await mountBand($, surface, 80))
    expect(nd.texts[0]).toBe('CTX -')
  }
  await measure($, 6, 41000, M); await turn($, USAGE)
  await checkWidths($, 'minimal')
  for (const surface of ALL_SURFACES) {
    const m = measureBand(await mountBand($, surface, 140))
    expect(m.texts.slice(0, 3)).toEqual(['CTX 6%', 'AC ~61%', 'WARN'])
    for (const k of m.kids) {
      if (k.type !== 'Text') continue
      expect(k.props.color).toBeUndefined()
      expect(k.props.bold).toBe(false)
      expect(/^[\x20-\x7e]*$/.test((k.children ?? []).join(''))).toBe(true)
    }
  }
})

test('band_layout compact: essentials only at any width', { options: { band_layout: 'compact' } }, async ($, on) => {
  world(on, { breakdown: AC_ENV })
  await start($)
  await measure($, 6, 41000, M); await turn($, USAGE)
  for (const surface of ALL_SURFACES) {
    const m = measureBand(await mountBand($, surface, 200))
    expect(m.texts).toEqual(['CTX 6%', 'AC ≈61%', '▲WARN'])
    expect(m.kids.filter((k) => k.type === 'Button').map((k) => k.props.key)).toEqual(['handoff', 'details'])
  }
})

test('keyboard: band buttons use letter hotkeys only; Prepare handoff stays available in the pane at any level', async ($, on) => {
  const w = world(on, { breakdown: AC_ENV })
  await start($)
  await measure($, 1, 10000, M)                                        // OK level: no band Handoff
  for (const surface of ALL_SURFACES) {
    const m = measureBand(await mountBand($, surface, 200))
    expect(m.kids.some((k) => k.props.key === 'handoff')).toBe(false)
    for (const k of m.kids) if (k.type === 'Button' && k.props.hotkey !== undefined) expect(/^[a-z]$/.test(String(k.props.hotkey))).toBe(true)
  }
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'pane-handoff' })
  await ui.unmount()
  expect(w.fills).toEqual([{ text: '/session-handoff:handoff', mode: 'replace' }])
  expect(w.forbidden).toEqual([])                                       // never submitted
})

// ---- M5 absolute-token and compaction-count alerts ----------------------------------------------------------------------
const MSG5 = [{ role: 'user', text: 'summary', toolUses: [] }] as never
let before5 = 100000
const hookCompact = (on: On) => on('session.compact', () => ({ messages: MSG5, tokensBefore: (before5 += 1000), tokensAfter: 30000 }))
const compact = ($: any, trigger = 'manual') => $.session.compact({ trigger, messages: MSG5 } as never)
const m5Toasts = (w: World) => w.toasts.filter((t) => /^Context Guardian: /.test(t))
const percentToasts = (w: World) => w.toasts.filter((t) => !/^Context Guardian/.test(t))
async function handoffOnBand($: any) {
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' }); const b = await ui.find({ key: 'handoff' }); await ui.unmount(); return b !== undefined
}

// G2: the percent WARN/CRIT behaviour is identical whatever the M5 options are.
const PARITY: Record<string, { toasts: string[]; band: unknown }> = {}
async function parityScenario($: any, on: On, name: string) {
  const w = world(on, { allowCompact: true }); hookCompact(on)
  await start($)
  for (const [p, t] of [[10, 20000], [65, 130000], [70, 140000], [85, 170000], [90, 180000], [40, 80000], [65, 130000], [88, 176000]] as const) await measure($, p, t)
  await compact($); await measure($, 50, 100000)
  PARITY[name] = { toasts: percentToasts(w), band: await compactText($) }
  expect(w.forbidden).toEqual([])
}
test('M5 parity (off): percent alerts with every M5 mechanism off', { options: { alert_context_tokens: 0, alert_session_tokens: 0, alert_compactions: 0 } }, async ($, on) => { await parityScenario($, on, 'off') })
test('M5 parity (defaults): percent alerts with the M5 defaults', async ($, on) => { await parityScenario($, on, 'defaults') })
test('M5 parity (all on): percent alerts with every M5 mechanism armed low', { options: { alert_context_tokens: 1000, alert_session_tokens: 1000, alert_compactions: 1 } }, async ($, on) => { await parityScenario($, on, 'on') })
test('M5 parity: toasts and band text are identical across the three configurations', () => {
  expect(PARITY.off.toasts.length).toBeGreaterThanOrEqual(3)           // warn, critical, warn again: the scenario really alerts
  expect(PARITY.defaults).toEqual(PARITY.off); expect(PARITY.on).toEqual(PARITY.off)
})

test('M5 defaults: no token alerts; the compaction alert fires once at the third observed compaction', async ($, on) => {
  const w = world(on, { allowCompact: true, breakdown: AC_ENV }); hookCompact(on)
  await start($); await measure($, 10, 20000)
  await compact($); await compact($)
  expect(m5Toasts(w)).toEqual([])
  await compact($)
  expect(m5Toasts(w)).toHaveLength(1); expect(m5Toasts(w)[0]).toMatch(/^Context Guardian: 3 compactions observed this session \(alert at 3\)\. Consider a handoff \(\/session-handoff:handoff\)\. Nothing runs automatically\.$/)
  await compact($); await compact($)
  expect(m5Toasts(w)).toHaveLength(1)                                   // once
  expect(w.breakdownCalls.length).toBeLessThanOrEqual(2)                // no read was added for the counters
  expect(w.forbidden).toEqual([])
})
test('M5 default compaction alert never fires from history: a busy resume, no events, a precompute event', async ($, on) => {
  const w = world(on, { allowCompact: true, usage: { startedAt: 0, context: { window: 200000, tokens: 190000, percent: 95 }, rateLimits: [] } }); hookCompact(on)
  await start($); await measure($, 96, 192000)
  await turn($, USAGE); await turn($, USAGE); await turn($, USAGE)
  await compact($, 'precompute'); await compact($, 'precompute'); await compact($, 'precompute')
  expect(m5Toasts(w)).toEqual([])
})
test('M5 context-token alert: fires once, offers Handoff on the band, re-arms below 90%', { options: { alert_context_tokens: 150000 } }, async ($, on) => {
  const w = world(on); await start($)
  await measure($, 14, 140000, M)
  expect(m5Toasts(w)).toEqual([]); expect(await handoffOnBand($)).toBe(false)
  await measure($, 15, 152000, M)
  expect(m5Toasts(w)).toHaveLength(1); expect(m5Toasts(w)[0]).toMatch(/context is 152k tokens \(alert at 150k\)/); expect(await handoffOnBand($)).toBe(true)
  await measure($, 16, 160000, M); expect(m5Toasts(w)).toHaveLength(1)
  await measure($, 14, 140000, M); expect(await handoffOnBand($)).toBe(true)   // inside the hysteresis band: still reached
  await measure($, 13, 130000, M); expect(await handoffOnBand($)).toBe(false)
  await measure($, 15, 151000, M); expect(m5Toasts(w)).toHaveLength(2)
  expect(percentToasts(w)).toEqual([]); expect(w.forbidden).toEqual([])
})
test('M5 handoff from the band is still non-submitting after a token alert', { options: { alert_context_tokens: 150000 } }, async ($, on) => {
  const w = world(on); await start($); await measure($, 15, 152000, M)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' }); expect(await ui.find({ key: 'handoff' })).toBeDefined()
  await ui.press({ key: 'handoff' }); await ui.unmount()
  expect(w.fills).toEqual([{ text: '/session-handoff:handoff', mode: 'replace' }]); expect(w.forbidden).toEqual([])
})
test('M5 session-token alert: fresh = input + cache write + output; cache reads never count; a repeated turn id counts once', { options: { alert_session_tokens: 2000 } }, async ($, on) => {
  const w = world(on); await start($)
  await turn($, { input_tokens: 100, output_tokens: 100, cache_read_input_tokens: 900000, cache_creation_input_tokens: 0 })
  expect(m5Toasts(w)).toEqual([])                                       // 200 fresh; the 900k cache read is not counted
  await turn($, { input_tokens: 100, output_tokens: 500, cache_creation_input_tokens: 500 }, { turnId: 'dup' })
  expect(m5Toasts(w)).toEqual([])                                       // 200 + 1100 = 1300
  await turn($, { input_tokens: 100, output_tokens: 500, cache_creation_input_tokens: 500 }, { turnId: 'dup' })
  expect(m5Toasts(w)).toEqual([])                                       // the repeat is ignored (counted twice it would be 2400)
  await turn($, { input_tokens: 10, output_tokens: 700 })
  expect(m5Toasts(w)).toHaveLength(1)                                   // 2010 fresh >= 2000: exactly one alert
  expect(m5Toasts(w)[0]).toMatch(/2\.0k fresh tokens observed this session \(alert at 2\.0k\)/); expect(m5Toasts(w)[0]).not.toMatch(/Consider a handoff/)
  await turn($, USAGE); expect(m5Toasts(w)).toHaveLength(1)
})
test('M5 reset: /clear restarts the observed counters and re-arms; a turn that started before it is not counted afterwards', { options: { alert_session_tokens: 1000, alert_compactions: 2 } }, async ($, on) => {
  const w = world(on, { allowCompact: true }); hookCompact(on); on('turn.start', (_, e) => ({ text: e.text, turnId: e.turnId })); await start($)
  await compact($); await compact($)
  expect(m5Toasts(w).filter((t) => /compactions? observed/.test(t))).toHaveLength(1)
  await $.turn.start({ text: 'x', turnId: 'inflight' } as never)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } as never })
  await turn($, USAGE, { turnId: 'inflight' })                          // completes after the reset: stale, ignored
  expect(m5Toasts(w).filter((t) => /fresh tokens/.test(t))).toHaveLength(0)
  await turn($, USAGE)
  expect(m5Toasts(w).filter((t) => /fresh tokens/.test(t))).toHaveLength(1)
  await compact($); await compact($)
  expect(m5Toasts(w).filter((t) => /compactions? observed/.test(t))).toHaveLength(2)   // re-armed by the reset
  await $.session.end({ reason: 'resume', sessionId: 's2', resume: { id: 's2' } as never })
  await turn($, USAGE); expect(m5Toasts(w).filter((t) => /fresh tokens/.test(t))).toHaveLength(2)   // a resume starts the counters again
  expect(w.forbidden).toEqual([])
})
test('M5 dashboard lines say observed, keep cache read apart and never claim billing', { options: { alert_session_tokens: 2000, alert_context_tokens: 150000 } }, async ($, on) => {
  const w = world(on, { allowCompact: true }); hookCompact(on); await start($)
  await measure($, 15, 152000, M)
  await turn($, USAGE); await turn($, USAGE); await compact($); await compact($); await compact($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await texts(ui, /^token alert at 150k: reached \(measured context\)/)).toBeDefined()
    expect(await texts(ui, /^observed: 3 \(3 manual\) · alert at 3: reached/)).toBeDefined()
    expect(await texts(ui, /counts only what Context Guardian saw/)).toBeDefined()
    expect(await texts(ui, /^observed fresh tokens 6\.0k \(input \+ cache write \+ output\) · alert at 2\.0k: reached/)).toBeDefined()
    expect(await texts(ui, /^cache read 96k \(separate, not counted\) · calculated from reported turn usage; not billing/)).toBeDefined()
    await ui.unmount()
  }
  expect(w.forbidden).toEqual([])
})
test('M5 dashboard stays quiet when nothing is configured or observed, and fits every size', async ($, on) => {
  const w = world(on, { allowCompact: true }); await start($); await measure($, 15, 152000, M)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await texts(ui, /observed|token alert|fresh tokens/)).toBeUndefined(); await ui.unmount()
  for (const [c, r] of [[100, 30], [76, 11], [46, 11], [28, 8]] as const) { const p = await paneAt($, c, r); expect(await p.find({ key: 'pane-handoff' })).toBeDefined(); await p.unmount() }
  expect(w.forbidden).toEqual([])
})
test('M5 invalid options fall back with one warning', { options: { alert_context_tokens: 5, alert_compactions: 0.5 } }, async ($, on) => {
  const w = world(on); await start($)
  expect(w.toasts.some((t) => /alert_context_tokens must be 0 \(off\) or a whole number/.test(t) && /alert_compactions must be/.test(t))).toBe(true)
})

// ---- vNext Phase 3: provenance, diagnostics, glossary -----------------------------------------------------------------
test('phase 3: /guardian diagnostics opens Help with live diagnostics, data sources and six-part terms; no request, no extra read', async ($, on) => {
  const w = world(on, { breakdown: { ...AC_ENV, categories: CATS } })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  const reads = w.breakdownCalls.length
  await $.command.run({ command: 'guardian', args: 'diagnostics' } as never)
  expect(w.breakdownCalls.length).toBe(reads + 1)                // the same one local read /guardian always makes (summary, no request)
  expect(w.breakdownCalls.every((b) => b === 'summary')).toBe(true)
  const ui = await paneAt($, 100, 30)
  expect(await texts(ui, /^Help/)).toBeDefined()
  expect(await texts(ui, /^Diagnostics$/)).toBe('Diagnostics'); expect(await texts(ui, /^Data sources$/)).toBe('Data sources'); expect(await texts(ui, /^Terms$/)).toBe('Terms')
  expect(await texts(ui, /^Context % · OBSERVED · session\.measure or the start-up usage read \(last API response\) · current/)).toBeDefined()
  expect(await texts(ui, /^Turn tokens · OBSERVED · turn\.complete usage \(uncached input, output, cache read, cache write\) · turn 1/)).toBeDefined()
  expect(await texts(ui, /^Turn input \(in\) · DERIVED · uncached input \+ cache write \+ cache read · turn 1/)).toBeDefined()
  expect(await texts(ui, /^Cache hit · DERIVED · /)).toBeDefined()
  expect(await texts(ui, /^Session cost · UNAVAILABLE · /)).toBeDefined()
  expect(await texts(ui, /^Rate limits · UNAVAILABLE · .*not reported in this session/)).toBeDefined()
  expect(await texts(ui, /^Source: turn\.complete: the usage the API reported/)).toBeDefined()
  expect(await texts(ui, /^Example: /)).toBeDefined()
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 3: an invalid layout option is replaced by the host before the mod sees it: auto dashboard, no notice, nothing to diagnose', { options: { band_layout: 'tiny', pane_layout: 'nope' } }, async ($, on) => {
  // Observed on 2.1.317/2.1.318: options with a fixed list of values are validated by Claude Code, which reports the bad value itself.
  const w = world(on, { breakdown: { ...AC_ENV, categories: CATS } })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  expect(w.toasts).toEqual([])
  const ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^Context$/)).toBe('Context')           // auto layout, not classic
  expect(await texts(ui, /^! /)).toBeUndefined()
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 3: invalid thresholds keep their start-up notice and also appear as a diagnostic; alerts unchanged', { options: { warn_percent: 90, critical_percent: 80 } }, async ($, on) => {
  const w = world(on)
  await start($)
  expect(w.toasts).toHaveLength(1); expect(w.toasts[0]).toMatch(/must be below critical_percent/)
  await measure($, 61); expect(w.toasts).toHaveLength(2)          // defaults 60/80 apply, exactly as before
  const ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^! option ignored: warn_percent \(90\) must be below critical_percent \(80\)/)).toBeDefined()
  await ui.unmount()
})

test('phase 3: a threshold re-read without categories after a compaction keeps the old estimate; the diagnostic names the retry, and a later read clears it', async ($, on) => {
  const w = world(on, { allowCompact: true, breakdown: { ...AC_ENV, categories: CATS } })
  const MSG = [{ role: 'user', text: 'summary', toolUses: [] }] as never
  on('session.compact', () => ({ messages: MSG, tokensBefore: 170000, tokensAfter: 30000 }))
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  w.breakdown = { ...AC_ENV }                                    // the next reads return a threshold but no categories
  await $.session.compact({ trigger: 'manual', messages: MSG } as never)
  await measure($, 1, 9000, M)                                    // the stale threshold is re-read: it succeeds, Composition is kept
  await $.command.run({ command: 'guardian', args: 'help' } as never)
  let ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^· the Composition estimate is from before the latest compaction$/)).toBeDefined()
  expect(await texts(ui, /reopen \/guardian to retry/)).toBeDefined()
  await ui.unmount()
  w.breakdown = { ...AC_ENV, categories: CATS }
  await $.command.run({ command: 'guardian', args: 'help' } as never)
  ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^· the Composition estimate is from before the latest compaction$/)).toBeUndefined()
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 3: figures from the start-up usage read alone (no session.measure yet) are attributed to it', async ($, on) => {
  const w = world(on, { usage: { startedAt: 0, context: { window: 200000, tokens: 5000, percent: 3 }, rateLimits: [{ kind: 'five_hour', percentUsed: 12 }], cost: { usd: 0.25 } } })
  await start($)
  await $.command.run({ command: 'guardian', args: 'sources' } as never)
  const ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^Context % · OBSERVED · session\.measure or the start-up usage read \(last API response\) · current/)).toBeDefined()
  expect(await texts(ui, /^Rate limits · OBSERVED · session\.measure or the start-up usage read · 1 window/)).toBeDefined()
  expect(await texts(ui, /^Session cost · ESTIMATED · session\.measure or the start-up usage read/)).toBeDefined()
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 3: a turn with usage but no context figures is diagnosed; the band still shows ctx —', async ($, on) => {
  const w = world(on, { usage: { startedAt: 0, context: {}, rateLimits: [] } })
  await start($); await turn($, REAL_USAGE)
  const ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^! 1 turn completed but Claude Code reported no context figures · see Help$/)).toBeDefined()
  await ui.unmount()
  expect(w.forbidden).toEqual([])
})

// ---- vNext Phase 4: localization, configuration guide, counters across a reload -------------------------------------------
// The kit's element query has no `label` field (an unknown field is ignored, so it matched any element): find by key, then read the label.
const labelOf = (el: any): unknown => el?.props?.label ?? el?.label
const cfgRow = (field: string, value: unknown, isLocked = false) => ({ key: `context-guardian.${field}`, label: field, kind: 'text', value, provider: { plugin: 'context-guardian@inline', tier: 'user' }, isLocked })
const DEFAULT_ROWS = [cfgRow('warn_percent', 60), cfgRow('critical_percent', 80), cfgRow('handoff_command', '/session-handoff:handoff'), cfgRow('alert_basis', 'auto-compact'), cfgRow('language', 'en'), { key: 'theme', value: 'dark', isLocked: false }]

test('phase 4: language es: band, pane, Help and alerts in Spanish; hotkeys unchanged; no request', { options: { language: 'es' } }, async ($, on) => {
  const w = world(on, { breakdown: { ...AC_ENV, categories: CATS } })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  let ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(labelOf(await ui.find({ type: 'Button', key: 'details' }))).toBe('Detalle'); await ui.unmount()
  ui = await paneAt($, 100, 60)
  for (const t of ['Contexto', 'Autocompactación', 'Último turno', 'Turnos', 'Sesión', 'Límites', 'Compactaciones']) expect(await texts(ui, new RegExp(`^${t}$`))).toBe(t)
  expect(labelOf(await ui.find({ key: 'pane-handoff' }))).toBe('Preparar relevo')
  await ui.unmount()
  await $.command.run({ command: 'guardian', args: 'ayuda' } as never)
  ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^Diagnóstico$/)).toBe('Diagnóstico'); expect(await texts(ui, /^Fuentes de datos$/)).toBeDefined(); expect(await texts(ui, /^Contexto % · OBSERVADO · /)).toBeDefined()
  expect(await texts(ui, /^Origen: /)).toBeDefined(); await ui.unmount()
  await measure($, 70, 140000, 200000)
  expect(w.toasts.some((t) => /^Contexto al 70% \(140k de 200k\)\. Planea un relevo pronto/.test(t) || /^Autocompactación al ≈/.test(t))).toBe(true)
  expect(w.forbidden).toEqual([])
})

test('phase 4: /guardian setup shows the read-only configuration guide (current, recommended, scope, /config line), Close returns; never writes', async ($, on) => {
  const w = world(on, { configRows: [cfgRow('warn_percent', 90), cfgRow('critical_percent', 80), cfgRow('handoff_command', '/session-handoff:handoff'), cfgRow('history_turns', 50, true)] })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  await $.command.run({ command: 'guardian', args: 'setup' } as never)
  const ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^Configuration guide · recommendations$/)).toBeDefined()
  expect(await texts(ui, /^! warn_percent: 90 → 60$/)).toBeDefined()
  expect(await texts(ui, /^  \/config context-guardian\.warn_percent=60$/)).toBeDefined()
  expect(await texts(ui, /affects every project that uses this Claude Code user configuration/)).toBeDefined()
  expect(await texts(ui, /^history_turns = 50 · managed \(locked\)$/)).toBeDefined()
  expect(await texts(ui, /cannot be told apart|looks the same as one never set/)).toBeDefined()
  expect(labelOf(await ui.find({ key: 'pane-cancel' }))).toBe('Close')
  expect(await ui.find({ key: 'pane-help' })).toBeUndefined(); expect(await texts(ui, /Apply/)).toBeUndefined()   // Close is the guide's only own action
  await ui.press({ key: 'pane-cancel' }); await ui.unmount()
  const back = await paneAt($, 100, 60); expect(await texts(back, /^Context$/)).toBe('Context'); await back.unmount()
  expect(w.forbidden).toEqual([])                                      // config.set is forbidden: the guide never wrote anything
})

test('phase 4: setup guide when the settings cannot be read, and in Spanish', { options: { language: 'es' } }, async ($, on) => {
  const w = world(on, { configRows: new Error('no config'), commandNames: new Error('no commands') })
  await start($)
  await $.command.run({ command: 'guardian', args: 'setup' } as never)
  const ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^Guía de configuración · recomendaciones$/)).toBeDefined()
  expect(await texts(ui, /^No se pudo leer la configuración aquí/)).toBeDefined()
  expect(labelOf(await ui.find({ key: 'pane-cancel' }))).toBe('Cerrar')
  await ui.unmount(); expect(w.forbidden).toEqual([])
})

test('phase 4: a module reload after an option change (session.start again, same session) keeps the observed counters, the compaction count and the turn ids', { options: { alert_compactions: 2 } }, async ($, on) => {
  const w = world(on, { allowCompact: true })
  const MSG = [{ role: 'user', text: 'summary', toolUses: [] }] as never
  on('session.compact', () => ({ messages: MSG, tokensBefore: 170000, tokensAfter: 30000 }))
  await start($); await measure($, 5, 10000)
  await turn($, REAL_USAGE, { turnId: 'turn-a' }); await turn($, REAL_USAGE, { turnId: 'turn-b' })
  await $.session.compact({ trigger: 'manual', messages: MSG } as never)
  const before = await paneAt($, 100, 60); const fresh = await texts(before, /^observed fresh tokens /); const observed = await texts(before, /^observed: /); await before.unmount()
  expect(fresh).toMatch(/^observed fresh tokens 15k/); expect(observed).toMatch(/^observed: 1 \(1 manual\)/)
  await start($)                                                       // what Claude Code does on "options changed — reloaded"
  let ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^observed fresh tokens /)).toBe(fresh); expect(await texts(ui, /^observed: /)).toBe(observed); await ui.unmount()
  await turn($, REAL_USAGE, { turnId: 'turn-b' })                      // a replay of a turn seen before the reload: counted once
  // (The 2 s compaction de-duplication lives in the same kept record, but this host's clock advances 1 s per read, so a reload alone passes 2 s.)
  ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^observed fresh tokens /)).toBe(fresh); expect(await texts(ui, /^observed: /)).toBe(observed); await ui.unmount()
  expect(w.toasts.filter((t) => /compactions? observed/.test(t))).toHaveLength(0)
  expect(w.forbidden).toEqual([])
})

test('phase 4: a fired budget alert is not fired again after a reload; a new session, /clear and resume still start the counters again', { options: { alert_compactions: 1 } }, async ($, on) => {
  const w = world(on, { allowCompact: true })
  const MSG = [{ role: 'user', text: 'summary', toolUses: [] }] as never
  on('session.compact', (_, e) => ({ messages: MSG, tokensBefore: 170000 + Math.floor(Math.random() * 1000), tokensAfter: 30000 }))
  await start($); await turn($, REAL_USAGE, { turnId: 'x1' })
  await $.session.compact({ trigger: 'manual', messages: MSG } as never)
  expect(w.toasts.filter((t) => /^Context Guardian: 1 compaction observed this session \(alert at 1\)\./.test(t))).toHaveLength(1)
  await start($)                                                       // reload
  await $.session.compact({ trigger: 'auto', messages: MSG } as never)
  expect(w.toasts.filter((t) => /compactions? observed/.test(t))).toHaveLength(1)            // the flag survived: no second alert
  // a session.start under another session id is a new session: counters and flags start again
  w.sessionId = 'session-2'
  await start($)
  let ui = await paneAt($, 100, 60); expect(await texts(ui, /^observed: /)).toBeUndefined(); expect(await texts(ui, /^observed fresh tokens /)).toBeUndefined(); await ui.unmount()
  await turn($, REAL_USAGE, { turnId: 'x2' })
  await $.command.run({ command: 'guardian', args: 'setup' } as never)
  await $.session.end({ reason: 'clear', sessionId: 's' } as never)  // /clear: nothing of the previous conversation leaks, the guide's read included
  ui = await paneAt($, 100, 60); expect(await texts(ui, /^Run \/guardian setup to read the current settings/)).toBeDefined(); await ui.unmount()   // the guide's earlier read is gone
  await $.command.run({ command: 'guardian', args: 'overview' } as never)
  ui = await paneAt($, 100, 60); expect(await texts(ui, /^observed fresh tokens /)).toBeUndefined(); expect(await texts(ui, /^No completed turns yet\.$/)).toBeDefined(); await ui.unmount()
  await turn($, REAL_USAGE, { turnId: 'x3' }); await $.session.end({ reason: 'resume', sessionId: 's' } as never)
  ui = await paneAt($, 100, 60); expect(await texts(ui, /^observed fresh tokens /)).toBeUndefined(); await ui.unmount()
  expect(w.forbidden).toEqual([])
})

test('phase 4: reload detection: a failed usage read keeps the counters of the same session; without an id the start time decides; a later start resets', async ($, on) => {
  const w = world(on)
  await start($); await turn($, REAL_USAGE, { turnId: 'r1' })
  const fresh = async () => { const ui = await paneAt($, 100, 60); const t = await texts(ui, /^observed fresh tokens /); await ui.unmount(); return t }
  expect(await fresh()).toMatch(/^observed fresh tokens 7.5k/)
  w.usage = new Error('usage unavailable')                        // Codex P4-R1 #5: same session id, usage unreadable: kept
  await start($); expect(await fresh()).toMatch(/^observed fresh tokens 7.5k/)
  w.sessionId = new Error('no id'); w.usage = { startedAt: 0, context: { window: 200000 }, rateLimits: [] }
  await start($); expect(await fresh()).toMatch(/^observed fresh tokens 7.5k/)      // no id: counters began after the session started: kept
  w.usage = { startedAt: 1e12, context: { window: 200000 }, rateLimits: [] }
  await start($); expect(await fresh()).toBeUndefined()                               // no id: the session started after the counters: new session
  expect(w.forbidden).toEqual([])
})

test('phase 4: the configuration guide is shown with pane_layout classic too, and Close returns to the classic pane', { options: { pane_layout: 'classic' } }, async ($, on) => {
  const w = world(on, { configRows: [cfgRow('warn_percent', 90), cfgRow('critical_percent', 80)] })
  await start($); await measure($, 2, 18000, M); await turn($, REAL_USAGE)
  await $.command.run({ command: 'guardian', args: 'setup' } as never)
  let ui = await paneAt($, 100, 60)
  expect(await texts(ui, /^Configuration guide · recommendations$/)).toBeDefined(); expect(await texts(ui, /^! warn_percent: 90 → 60$/)).toBeDefined()
  await ui.press({ key: 'pane-cancel' }); await ui.unmount()
  ui = await paneAt($, 100, 60); expect(await texts(ui, /^trend /)).toBeDefined(); expect(await texts(ui, /^Configuration guide/)).toBeUndefined(); await ui.unmount()
  expect(w.forbidden).toEqual([])
})

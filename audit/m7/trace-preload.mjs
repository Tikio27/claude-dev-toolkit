// M7 audit instrument (NOT production code): preloaded with `node --import`, it records every filesystem, subprocess, network, DNS and timer call
// the traced program makes, as JSON lines in $M7_TRACE. Paths are not sanitised here; the report script does that.
import fs from 'node:fs'; import cp from 'node:child_process'; import net from 'node:net'; import dns from 'node:dns'; import http from 'node:http'; import https from 'node:https'; import { syncBuiltinESMExports } from 'node:module'
const out = process.env.M7_TRACE; const rawAppend = fs.appendFileSync; let busy = false   // the logger must not trace itself: appendFileSync reaches the patched fs functions internally
const log = (o) => { if (!out || busy) return; busy = true; try { rawAppend(out, JSON.stringify(o) + '\n') } finally { busy = false } }
const orig = {}
const wrap = (mod, name, kind, describe) => { const f = mod[name]; if (typeof f !== 'function') return; orig[kind + name] = f; mod[name] = function (...a) { try { log({ kind, op: name, ...describe(a) }) } catch {} return f.apply(this, a) } }
const p = (a) => (typeof a[0] === 'string' ? a[0] : typeof a[0] === 'number' ? `fd:${a[0]}` : String(a[0]?.pathname ?? a[0]))
for (const n of ['readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'existsSync', 'accessSync', 'realpathSync', 'readSync', 'openSync']) wrap(fs, n, 'fs.read', (a) => ({ path: p(a) }))
for (const n of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'unlinkSync', 'rmSync', 'rmdirSync', 'chmodSync', 'renameSync', 'copyFileSync', 'symlinkSync', 'utimesSync', 'writeSync', 'truncateSync']) wrap(fs, n, 'fs.write', (a) => ({ path: p(a), mode: typeof a[2] === 'object' ? a[2]?.mode : undefined, flag: typeof a[2] === 'object' ? a[2]?.flag : undefined }))
for (const n of ['execFile', 'execFileSync', 'spawn', 'spawnSync', 'exec', 'execSync', 'fork']) wrap(cp, n, 'process', (a) => ({ cmd: a[0], args: Array.isArray(a[1]) ? a[1].slice(0, 3) : undefined }))
wrap(dns, 'lookup', 'dns', (a) => ({ host: a[0] })); wrap(dns, 'resolve', 'dns', (a) => ({ host: a[0] }))
wrap(http, 'request', 'network', (a) => ({ target: String(a[0]?.href ?? a[0]?.host ?? a[0]) })); wrap(https, 'request', 'network', (a) => ({ target: String(a[0]?.href ?? a[0]?.host ?? a[0]) })); wrap(http, 'get', 'network', (a) => ({ target: String(a[0]) })); wrap(https, 'get', 'network', (a) => ({ target: String(a[0]) }))
const sc = net.Socket.prototype.connect; net.Socket.prototype.connect = function (...a) { log({ kind: 'network', op: 'socket.connect', target: JSON.stringify(a[0])?.slice(0, 80) }); return sc.apply(this, a) }
for (const n of ['setTimeout', 'setInterval', 'setImmediate']) { const f = globalThis[n]; globalThis[n] = function (...a) { log({ kind: 'timer', op: n, ms: typeof a[1] === 'number' ? a[1] : undefined }); return f.apply(this, a) } }
syncBuiltinESMExports()
process.on('exit', () => log({ kind: 'exit' }))

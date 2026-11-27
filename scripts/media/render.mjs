// Replay an asciicast from record.py into xterm.js in headless Chrome; write PNG stills (2x) and a GIF.
// Idle time is shortened; account notices (login expiry, plan name) are blanked with spaces of the same width.
// Usage: node scripts/media/render.mjs <file.cast> <file.marks.json> <outdir> <gif name>
// Needs `npm install` in scripts/media and Google Chrome (path in CHROME, default: the macOS app).
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const [castPath, marksPath, outdir, gifName = 'demo.gif'] = process.argv.slice(2)
const libdir = path.dirname(new URL(import.meta.url).pathname)
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const require = createRequire(path.join(libdir, 'package.json'))
const puppeteer = require('puppeteer-core')
const { PNG } = require('pngjs')
const { GIFEncoder, quantize, applyPalette } = require('gifenc')

const lines = fs.readFileSync(castPath, 'utf8').trim().split('\n')
const header = JSON.parse(lines[0])
// Blank account details (same length, so the layout is unchanged).
const MASKS = [/⚠(?=(?:\x1b\[[0-9;]*[A-Za-z]| )*Your login)/g, /Your login expires in \d+ days?/g, / · run \/login to renew/g, /· Claude (Pro|Max|Ultra|Team|Enterprise)(?! ?Proj)\b/g]
let masked = 0
const events = lines.slice(1).map((l) => JSON.parse(l)).map((e) => {
  let d = e[2]
  for (const re of MASKS) d = d.replace(re, (m) => { masked++; return ' '.repeat([...m].length) })
  return [e[0], e[1], d]
})
const leftover = events.map((e) => e[2]).join('')
console.log('masked', masked, 'left', /login expires|login to renew|⚠|Claude (Pro|Max|Ultra)\b/.test(leftover.replace(/Claude Proj/g,'')))
const marks = JSON.parse(fs.readFileSync(marksPath, 'utf8'))
fs.mkdirSync(outdir, { recursive: true })

const xtermJs = path.join(libdir, 'node_modules/@xterm/xterm/lib/xterm.js')
const xtermCss = path.join(libdir, 'node_modules/@xterm/xterm/css/xterm.css')
const html = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="file://${xtermCss}">
<style>
 body{margin:0;background:#0f1522}
 #win{display:inline-block;margin:0;background:#1a1f2b;border-radius:10px;overflow:hidden;box-shadow:0 0 0 1px #2b3243}
 #bar{height:30px;display:flex;align-items:center;gap:8px;padding:0 12px;background:#232a3a}
 #bar i{width:12px;height:12px;border-radius:50%;display:block}
 #bar span{margin-left:10px;color:#8b93a7;font:12px -apple-system,Helvetica,sans-serif}
 #term{padding:10px 12px 12px}
</style></head><body>
<div id="win"><div id="bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><span>~/projects/toolkit-demo — claude</span></div><div id="term"></div></div>
<script src="file://${xtermJs}"></script>
<script>
 const term = new Terminal({cols:${header.width},rows:${header.height},fontFamily:'Menlo, monospace',fontSize:14,lineHeight:1.15,
   theme:{background:'#1a1f2b',foreground:'#e6e9ef',cursor:'#e6e9ef'},allowTransparency:false,cursorBlink:false,scrollback:0})
 term.open(document.getElementById('term'))
 window.feed = (d) => new Promise((r) => term.write(d, r))
</script></body></html>`
const htmlPath = path.join(outdir, 'player.html')  // removed at the end
fs.writeFileSync(htmlPath, html)

async function open(scale) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--allow-file-access-from-files'] })
  const page = await browser.newPage()
  await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: scale })
  await page.goto('file://' + htmlPath)
  await page.waitForFunction('window.feed')
  const win = await page.$('#win')
  return { browser, page, win }
}

// Stills at 2x: replay up to each mark and capture.
async function stills() {
  const { browser, page, win } = await open(2)
  const named = Object.entries(marks).filter(([k]) => k.startsWith('still_')).map(([k, t]) => [k.slice(6), t])
  const targets = (named.length ? named : [['band', marks.screenshot], ['resume', marks.end]]).sort((a, b) => a[1] - b[1])
  let i = 0
  for (const [name, t] of targets) {
    while (i < events.length && events[i][0] <= t) await page.evaluate((d) => window.feed(d), events[i++][2])
    await win.screenshot({ path: path.join(outdir, `${name}.png`) })
    console.log('still', name)
  }
  await browser.close()
}

// GIF at 1x from handoff_start to end, idle gaps compressed.
async function gif() {
  const { browser, page, win } = await open(1)
  let i = 0
  const GSTART = marks.gif_start ?? marks.handoff_start, GEND = marks.gif_end ?? marks.end
  while (i < events.length && events[i][0] < GSTART) await page.evaluate((d) => window.feed(d), events[i++][2])
  const enc = GIFEncoder()
  const STEP = 0.12, MAXGAP = 0.9, MAXHOLD = 2.5
  let clock = GSTART, last = null, pendingDelay = 0, frames = 0
  const end = GEND + 1
  const grab = async () => {
    const buf = await win.screenshot()
    const png = PNG.sync.read(Buffer.from(buf))
    return png
  }
  const flush = (png, delayS) => {
    const palette = quantize(png.data, 256, { format: 'rgb444' })
    const index = applyPalette(png.data, palette, 'rgb444')
    enc.writeFrame(index, png.width, png.height, { palette, delay: Math.round(Math.min(delayS, MAXHOLD) * 1000) })
    frames++
  }
  while (clock < end) {
    // compress idle: if next event is far away, jump closer to it
    if (i < events.length && events[i][0] - clock > MAXGAP) clock = events[i][0] - MAXGAP
    const next = clock + STEP
    let changed = false
    while (i < events.length && events[i][0] <= next) { await page.evaluate((d) => window.feed(d), events[i++][2]); changed = true }
    clock = next
    if (changed || !last) {
      const png = await grab()
      if (last) flush(last, pendingDelay)
      last = png; pendingDelay = STEP
    } else pendingDelay += STEP
    if (i >= events.length) break
  }
  if (last) flush(last, MAXHOLD)
  enc.finish()
  fs.writeFileSync(path.join(outdir, gifName), enc.bytes())
  console.log('gif frames', frames, 'bytes', enc.bytes().length)
  await browser.close()
}

await stills()
await gif()
fs.rmSync(htmlPath)

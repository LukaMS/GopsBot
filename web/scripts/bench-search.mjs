// Time the search bot's decisions in Chromium (plan 2.1), with and without CPU throttling.
//
//   node scripts/bench-search.mjs [model.gmlp] [--games 20] [--throttle 1,4]
//
// Bundles src/bot/search.ts with esbuild, then plays games in a Web Worker (as the app does) and
// on the main thread: the search bot against a random bidder, timing every decision. Reports
// p50/p95/max per round and overall. Throttling uses DevTools' Emulation.setCPUThrottlingRate.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args.splice(index, 2)[1] : fallback
}
const games = Number(option('games', '20'))
const throttles = option('throttle', '1,4').split(',').map(Number)
const modelPath = resolve(args[0] ?? resolve(web, '../training/releases/value-deck13-i120.gmlp'))

const entry = `
import { parseMlp } from './src/bot/mlp'
import { encodePosition, chooseSearchBid } from './src/bot/search'

function seeded(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function run(base64, games, seed) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  const model = parseMlp(bytes.buffer)
  const random = seeded(seed)
  const timings = []
  for (let game = 0; game < games; game += 1) {
    const prizes = Array.from({ length: 13 }, (_, i) => i + 1)
    for (let i = 12; i > 0; i -= 1) { const j = Math.floor(random() * (i + 1)); [prizes[i], prizes[j]] = [prizes[j], prizes[i]] }
    let own = prizes.map((_, i) => i + 1), rival = [...own], carried = 0, ownScore = 0, rivalScore = 0
    for (let round = 1; round <= 13; round += 1) {
      const prize = prizes[round - 1]
      const position = { round, own, rival, unrevealed: prizes.slice(round).sort((a, b) => a - b), prize, carried, ownScore, rivalScore }
      const started = performance.now()
      const observation = Array.from(encodePosition(position, model.observationSize))
      const bid = chooseSearchBid(model, observation, own, random)
      timings.push({ round, ms: performance.now() - started })
      const answer = rival[Math.floor(random() * rival.length)]
      const pot = prize + carried
      if (bid > answer) { ownScore += pot; carried = 0 } else if (bid < answer) { rivalScore += pot; carried = 0 } else carried = pot
      own = own.filter((card) => card !== bid)
      rival = rival.filter((card) => card !== answer)
    }
  }
  return timings
}
`

const bundle = await build({
  stdin: { contents: entry, resolveDir: web, loader: 'ts' },
  bundle: true,
  format: 'iife',
  globalName: 'Bench',
  write: false,
  target: 'es2022',
})
const code = bundle.outputFiles[0].text
const model = readFileSync(modelPath).toString('base64')

function percentile(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
}

function summarize(label, timings) {
  const all = timings.map((t) => t.ms).sort((a, b) => a - b)
  console.log(`\n${label}: ${timings.length} decisions, p50 ${percentile(all, 50).toFixed(0)} ms, p95 ${percentile(all, 95).toFixed(0)} ms, max ${all.at(-1).toFixed(0)} ms`)
  const rows = []
  for (let round = 1; round <= 13; round += 1) {
    const times = timings.filter((t) => t.round === round).map((t) => t.ms).sort((a, b) => a - b)
    rows.push(`r${round} ${percentile(times, 50).toFixed(0)}/${percentile(times, 95).toFixed(0)}`)
  }
  console.log(`  per round, p50/p95 ms: ${rows.join('  ')}`)
}

const browser = await chromium.launch()
try {
  for (const rate of throttles) {
    const page = await browser.newPage()
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setCPUThrottlingRate', { rate })
    await page.setContent('<!doctype html><title>bench</title>')
    const inWorker = await page.evaluate(
      ({ code, model, games }) =>
        new Promise((done, fail) => {
          const source = `${code}\nself.onmessage = (e) => postMessage(Bench.run(e.data.model, e.data.games, 1))`
          const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })))
          worker.onmessage = (event) => done(event.data)
          worker.onerror = (event) => fail(new Error(event.message))
          worker.postMessage({ model, games })
        }),
      { code, model, games },
    )
    summarize(`Worker, CPU ${rate}x`, inWorker)
    await page.addScriptTag({ content: code })
    const onMain = await page.evaluate(({ model, games }) => window.Bench.run(model, games, 2), { model, games })
    summarize(`Main thread, CPU ${rate}x`, onMain)
    await page.close()
  }
} finally {
  await browser.close()
}

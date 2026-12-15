// Does Echo (plan 6.5) learn? Simulated players with fixed habits play runs of matches against
// Sable (the Expert) and Echo on the same deals; Echo learns from the earlier matches of each run.
//
//   node scripts/bench-adaptive.mjs [--styles noisy-match,hoarder] [--runs 4] [--matches 16] [--seed 1] [--json out.json]
//
// Prints the bots' mean score (win 1, draw 1/2) and margin per block of matches, so the gain from
// learning shows as Echo pulling ahead of Sable in later matches. Runs in Node, no browser.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}
const runs = Number(option('runs', '4'))
const matches = Number(option('matches', '16'))
const seed = Number(option('seed', '1'))
const jsonPath = option('json', null)

const folder = mkdtempSync(join(tmpdir(), 'gops-adaptive-'))
const outfile = join(folder, 'sim.mjs')
await build({ entryPoints: [resolve(web, 'scripts/adaptive-sim.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile })
const sim = await import(pathToFileURL(outfile).href)
rmSync(folder, { recursive: true, force: true })

const styles = option('styles', Object.keys(sim.STYLES).join(',')).split(',')
const model = readFileSync(resolve(web, 'public/models/expert-v2.gmlp')).toString('base64')
const blocks = [[0, 1], [1, 4], [4, Math.min(8, matches)], [8, matches]].filter(([from, to]) => from < to)

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / Math.max(values.length, 1)
const all = {}
for (const style of styles) {
  const started = performance.now()
  const results = sim.simulate(model, style, runs, matches, seed)
  all[style] = results
  const seconds = ((performance.now() - started) / 1000).toFixed(0)
  console.log(`\n${style}  (${runs} runs x ${matches} matches per bot, ${seconds} s)`)
  console.log(`  ${'matches'.padEnd(10)}${'Sable score'.padStart(12)}${'Echo score'.padStart(12)}${'Sable margin'.padStart(14)}${'Echo margin'.padStart(13)}`)
  for (const [from, to] of [...blocks, [0, matches]]) {
    const pick = (bot) => results.filter((result) => result.bot === bot && result.match >= from && result.match < to)
    const label = from === 0 && to === matches ? 'all' : `${from + 1}-${to}`
    console.log(
      `  ${label.padEnd(10)}${mean(pick('expert').map((r) => r.score)).toFixed(3).padStart(12)}${mean(pick('echo').map((r) => r.score)).toFixed(3).padStart(12)}`
      + `${mean(pick('expert').map((r) => r.margin)).toFixed(1).padStart(14)}${mean(pick('echo').map((r) => r.margin)).toFixed(1).padStart(13)}`,
    )
  }
}
if (jsonPath) writeFileSync(jsonPath, JSON.stringify({ runs, matches, seed, results: all }, null, 1))

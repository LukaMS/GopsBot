// How does the coach grade different kinds of player (plan 6.14)? Simulated players with fixed
// styles play seeded matches against the shipped rivals, and each match is reviewed as the app
// reviews it: every bid against the mix the rival actually played, with the loss against perfect
// play beside it.
//
//   node scripts/bench-coach.mjs [--rivals beginner,skilled] [--styles random,match-prize] [--games 30] [--seed 1] [--json out.json] [--markdown out.md]
//
// Prints, per rival and style: the player's score, the share of graded bids with each grade, the
// share at Mistake level or worse against the rival (a loss of 5% or more, whatever its name), the
// same two shares on the old perfect-play measure, and how many games had every bid Best. Since plan
// 6.15 also: the share of graded rounds that were flat (at least two thirds of the hand as good as
// the best card), the share of Best bids that came in such rounds, and, against the Expert and Echo,
// what their model made of the player (the read, in how many games, and the median round it dates
// from). Runs in Node, no browser.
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
const games = Number(option('games', '30'))
const seed = Number(option('seed', '1'))
const jsonPath = option('json', null)
const markdownPath = option('markdown', null)

const folder = mkdtempSync(join(tmpdir(), 'gops-coach-'))
const outfile = join(folder, 'sim.mjs')
await build({ entryPoints: [resolve(web, 'scripts/coach-sim.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile, logLevel: 'error' })
const sim = await import(pathToFileURL(outfile).href)
rmSync(folder, { recursive: true, force: true })

const rivals = option('rivals', 'beginner,casual,skilled,expert').split(',')
const styles = option('styles', Object.keys(sim.STYLES).join(',')).split(',')
const file = (name) => readFileSync(resolve(web, 'public/models', name))
const models = {
  beginner: file('beginner-v2.json').toString('utf8'),
  casual: file('casual-v2.gmlp').toString('base64'),
  skilled: file('skilled-v2.gmlp').toString('base64'),
  expert: file('expert-v2.gmlp').toString('base64'),
}

const NAMES = { beginner: 'Pip (Beginner)', casual: 'Juno (Casual)', skilled: 'Mara (Skilled)', expert: 'Sable (Expert)', echo: 'Echo (Adaptive)' }
const GRADES = ['best', 'good', 'inaccuracy', 'missed', 'mistake', 'blunder']
/** A loss of this much or more is at Mistake level (`GRADE_LIMITS.inaccuracy` in `game/review.ts`). */
const MISTAKE_LEVEL = 0.05
const percent = (share) => `${Math.round(share * 100)}%`

const rows = []
const all = {}
/** Write what has been played so far, so a run that is cut short still leaves its results. */
function save() {
  if (jsonPath) writeFileSync(jsonPath, JSON.stringify({ games, seed, results: all }))
  if (!markdownPath) return
  const lines = [
    `| Rival | Style | Score | Best | Good | Inaccuracy | Missed chance | Mistake | Blunder | Mistake level or worse | All-Best games | Perfect play: Best | Perfect play: mistake level or worse | Perfect play: all-Best games | Flat rounds | Best bids that were in flat rounds | The rival's read of the player |`,
    `|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|`,
    ...rows.map((row) => `| ${NAMES[row.rival]} | ${row.style} | ${percent(row.score)} | ${GRADES.map((grade) => percent(row.grades[grade])).join(' | ')} | ${percent(row.costly)} | ${row.allBest} of ${games} | ${percent(row.perfectBest)} | ${percent(row.perfectCostly)} | ${row.perfectAllBest} of ${games} | ${percent(row.flat)} | ${percent(row.flatBest)} | ${row.reads} |`),
  ]
  writeFileSync(markdownPath, `${lines.join('\n')}\n`)
}
for (const rival of rivals) {
  for (const style of styles) {
    const started = performance.now()
    const samples = sim.simulate(models, rival, style, games, seed)
    all[`${rival}/${style}`] = samples
    const bids = samples.flatMap((sample) => sample.bids)
    const share = (test) => bids.filter(test).length / Math.max(1, bids.length)
    const best = bids.filter((bid) => bid.grade === 'best')
    // What the rival's model made of the player: each read's games and the median round it dates from.
    const reads = samples.filter((sample) => sample.read)
    const kinds = {}
    for (const { read } of reads) (kinds[read.kind ?? 'none'] ??= []).push(read.round)
    const median = (values) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)]
    const readText = reads.length === 0
      ? 'keeps no model'
      : Object.entries(kinds).sort((a, b) => b[1].length - a[1].length).map(([kind, rounds]) => `${kind} ${rounds.length} of ${reads.length}${kind === 'none' ? '' : ` (median round ${median(rounds)})`}`).join(', ')
    rows.push({
      rival,
      style,
      score: samples.reduce((sum, sample) => sum + sample.score, 0) / samples.length,
      bids: bids.length,
      grades: Object.fromEntries(GRADES.map((grade) => [grade, share((bid) => bid.grade === grade)])),
      costly: share((bid) => bid.loss >= MISTAKE_LEVEL),
      allBest: samples.filter((sample) => sample.bids.every((bid) => bid.grade === 'best')).length,
      perfectBest: share((bid) => bid.perfectGrade === 'best'),
      perfectCostly: share((bid) => bid.perfectLoss >= MISTAKE_LEVEL),
      perfectAllBest: samples.filter((sample) => sample.bids.every((bid) => bid.perfectGrade === 'best')).length,
      flat: share((bid) => bid.flat),
      flatBest: best.filter((bid) => bid.flat).length / Math.max(1, best.length),
      reads: readText,
      drift: Math.max(...samples.map((sample) => sample.replayDrift)),
      seconds: (performance.now() - started) / 1000,
    })
    const row = rows.at(-1)
    console.log(
      `${NAMES[rival].padEnd(16)} ${style.padEnd(14)} score ${percent(row.score).padStart(4)}  `
      + GRADES.map((grade) => `${grade} ${percent(row.grades[grade]).padStart(4)}`).join('  ')
      + `  | mistake level+ ${percent(row.costly).padStart(4)}  all-Best games ${String(row.allBest).padStart(2)}/${games}`
      + `  | perfect play: best ${percent(row.perfectBest).padStart(4)}, mistake level+ ${percent(row.perfectCostly).padStart(4)}, all-Best ${String(row.perfectAllBest).padStart(2)}`
      + `  | flat rounds ${percent(row.flat).padStart(4)}, of the Bests ${percent(row.flatBest).padStart(4)}  | read: ${row.reads}`
      + `  (${row.seconds.toFixed(0)} s, replay drift ${row.drift.toExponential(1)})`,
    )
    save()
  }
}

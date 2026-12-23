// Can the coach's review be trusted (plan P8.3)?
//
//   node scripts/bench-coach.mjs [--rivals beginner,skilled] [--styles "best play,random"] [--games 30] [--seed 1] [--markdown out.md]
//   node scripts/bench-coach.mjs --check 7,8 [--seconds 50] [--seed 1] [--markdown out.md]
//
// The first form reviews matches of players with known ways of bidding, and prints how their bids
// were graded. The second judges every card of many hands twice, with the network's numbers and
// with the exact solver's, and prints how many of the bids the network calls an error really are
// one, how many real ones it finds, and how often it blames best play. Runs in Node, no browser.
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
const seed = Number(option('seed', '1'))
const markdownPath = option('markdown', null)

const folder = mkdtempSync(join(tmpdir(), 'gops-coach-'))
const outfile = join(folder, 'sim.mjs')
await build({ entryPoints: [resolve(web, 'scripts/coach-sim.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile, logLevel: 'error' })
const sim = await import(pathToFileURL(outfile).href)
rmSync(folder, { recursive: true, force: true })

const file = (name) => readFileSync(resolve(web, 'public/models', name))
const models = {
  beginner: file('beginner-v2.json').toString('utf8'),
  casual: file('casual-v2.gmlp').toString('base64'),
  skilled: file('skilled-v2.gmlp').toString('base64'),
  expert: file('expert-v2.gmlp').toString('base64'),
}
const percent = (share, digits = 0) => (Number.isFinite(share) ? `${(share * 100).toFixed(digits)}%` : '–')

/** Print the table as it grows, and keep the file up to date so that a run cut short leaves its results. */
const lines = []
function print(line) {
  console.log(line)
  lines.push(line)
  if (markdownPath) writeFileSync(markdownPath, `${lines.join('\n')}\n`)
}

if (option('check', null)) {
  print('| Cards in hand | Positions | Bids | Called an error | Really one (1% or more) | Real errors of 6% or more | Of those found | Best play called an error |')
  print('|---:|---:|---:|---:|---:|---:|---:|---:|')
  for (const cards of option('check').split(',').map(Number)) {
    const positions = sim.check(models, cards, Number(option('seconds', '50')), seed)
    const bids = positions.flat()
    const called = bids.filter((bid) => sim.gradeFor(bid.network) !== 'good')
    const large = bids.filter((bid) => bid.exact >= 0.06)
    const blamed = positions.reduce((sum, hand) => sum + hand.reduce((share, bid) => share + (sim.gradeFor(bid.network) !== 'good' ? bid.best : 0), 0), 0) / positions.length
    print(`| ${cards} | ${positions.length} | ${bids.length} | ${called.length} | ${percent(called.filter((bid) => bid.exact >= 0.01).length / called.length, 1)} | ${large.length} | ${percent(large.filter((bid) => sim.gradeFor(bid.network) !== 'good').length / large.length)} | ${percent(blamed, 2)} |`)
  }
} else {
  const NAMES = { beginner: 'Pip', casual: 'Juno', skilled: 'Mara', expert: 'Sable', echo: 'Echo' }
  const games = Number(option('games', '30'))
  const GRADES = ['good', 'inaccuracy', 'mistake', 'blunder']
  // The app doesn't show the missed reads against Sable and Echo; they are here to show why.
  print('| Rival | Player | Score | Good | Inaccuracy | Mistake | Blunder | Errors per match | Easy to read | Card guessed | Missed reads per match | Of those really better |')
  print('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
  for (const rival of option('rivals', 'beginner,casual,skilled,expert').split(',')) {
    for (const style of option('styles', Object.keys(sim.STYLES).join(',')).split(',')) {
      const samples = sim.simulate(models, rival, style, games, seed)
      const bids = samples.flatMap((sample) => sample.bids)
      const errors = bids.filter((bid) => bid.grade !== 'good').length
      const patterns = samples.flatMap((sample) => sample.pattern ?? [])
      const total = (key) => patterns.reduce((sum, pattern) => sum + pattern[key], 0)
      const reads = samples.flatMap((sample) => sample.reads)
      print(`| ${NAMES[rival]} | ${style} | ${percent(samples.reduce((sum, sample) => sum + sample.score, 0) / games)} | ${GRADES.map((grade) => percent(bids.filter((bid) => bid.grade === grade).length / bids.length, 1)).join(' | ')} | ${(errors / games).toFixed(1)} | ${percent(patterns.filter((pattern) => pattern.easy).length / patterns.length)} | ${percent(total('guessed') / total('rounds'))} | ${(reads.length / games).toFixed(1)} | ${percent(reads.filter((read) => read.real > 0).length / reads.length)} |`)
    }
  }
}

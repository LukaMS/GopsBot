// Ships finished, committed work: checks it, pushes it to `main` on GitHub (which deploys the site),
// brings the local `main` up to date and removes the task branch.
//
//   node scripts/ship.mjs             check, push and merge what is committed on this branch
//   node scripts/ship.mjs --all       the same, running every check whatever changed
//   node scripts/ship.mjs --dry-run   say what would happen, and change nothing
//   node scripts/ship.mjs --ci        wait (up to 9 minutes) for GitHub's checks and the deploy
//
// It works from the project folder and from a Control Center work folder. Nothing is pushed or
// merged unless every check passes, and it never force-pushes. Exit codes: 0 done, 1 stopped with
// the reason, 3 (only --ci) still going, so run --ci again.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { connect } from 'node:net'
import { join, resolve } from 'node:path'

const MAIN = 'main'
/** Where the browser tests may serve the site: the first of these that no other program is using. */
const E2E_PORTS = [4173, 4273, 4373, 4473]
const options = new Set(process.argv.slice(2))
const unknown = [...options].filter((option) => !['--all', '--dry-run', '--ci'].includes(option))

function stop(message) {
  console.error(`\nSTOPPED: ${message}`)
  process.exit(1)
}

/** Runs a program without a shell and returns its result; `cwd` defaults to this checkout. */
function run(program, args, cwd = top) {
  const result = spawnSync(program, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return { ok: result.status === 0, out: (result.stdout ?? '').trimEnd(), error: (result.stderr || result.error?.message || '').trim() }
}

function git(args, cwd) {
  const result = run('git', args, cwd)
  if (!result.ok) stop(`git ${args.join(' ')} failed:\n${result.error || result.out}`)
  return result.out
}

const lines = (text) => text.split(/\r?\n/).filter(Boolean)
const isAncestor = (older, newer) => run('git', ['merge-base', '--is-ancestor', older, newer]).ok
const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds))

function portInUse(port) {
  return new Promise((done) => {
    const socket = connect({ port, host: '127.0.0.1' })
    socket.on('connect', () => { socket.destroy(); done(true) })
    socket.on('error', () => done(false))
  })
}

/** Never a port in use: the tests would reuse what is served there, which could be another build or another site. */
async function freePort() {
  for (const port of E2E_PORTS) if (!await portInUse(port)) return port
  stop(`the browser tests need one of the ports ${E2E_PORTS.join(', ')}, and other programs are using them all.`)
}

if (unknown.length) stop(`unknown option ${unknown.join(', ')}`)
const top = resolve(git(['rev-parse', '--show-toplevel'], process.cwd()))

if (options.has('--ci')) await waitForCi()
else await ship()

async function ship() {
  const dryRun = options.has('--dry-run')
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch === 'HEAD') stop('this checkout is not on a branch.')
  const dirty = lines(git(['status', '--porcelain']))
  if (dirty.length) stop(`commit these first (or remove them if they don't belong in the project):\n${dirty.join('\n')}`)

  git(['fetch', 'origin', MAIN])
  const upstream = `origin/${MAIN}`

  // Test exactly what will be on main: bring in anything the branch doesn't have yet.
  for (const base of [upstream, MAIN]) {
    if (isAncestor(base, 'HEAD')) continue
    if (dryRun) { console.log(`Would merge ${base} into ${branch} first.`); continue }
    console.log(`Merging ${base} into ${branch}…`)
    const merge = run('git', ['merge', '--no-edit', base])
    if (merge.ok) continue
    const files = lines(git(['diff', '--name-only', '--diff-filter=U']))
    if (files.length) git(['merge', '--abort'])
    stop(files.length
      ? `${branch} conflicts with ${base} in ${files.join(', ')}. The merge was undone. Run "git merge ${base}", fix the conflicts, commit, and ship again.`
      : `couldn't merge ${base}:\n${merge.error || merge.out}`)
  }

  const head = git(['rev-parse', 'HEAD'])
  if (head === git(['rev-parse', upstream])) {
    console.log(`Nothing to push: GitHub already has everything on ${branch}.`)
  } else {
    const changed = lines(git(['diff', '--name-only', `${upstream}...HEAD`]))
    const checks = checksFor(changed)
    console.log(`${git(['log', '--oneline', `${upstream}..HEAD`])}\n\n${changed.length} changed files. Checks: ${checks.map((check) => check.name).join(', ') || 'none needed (no code changed)'}`)
    if (dryRun) return
    for (const check of checks) {
      const env = check.servesSite ? { ...process.env, GOPS_E2E_PORT: String(await freePort()) } : process.env
      console.log(`\n=== ${check.name}: ${check.command}`)
      const started = Date.now()
      const result = spawnSync(check.command, { cwd: join(top, check.folder), env, shell: true, stdio: 'inherit' })
      if (result.status !== 0) stop(`${check.name} failed. Nothing was pushed or merged.`)
      console.log(`=== ${check.name} passed in ${Math.round((Date.now() - started) / 1000)} s`)
    }
    if (git(['rev-parse', 'HEAD']) !== head || git(['status', '--porcelain'])) stop('files changed while the checks ran. Commit or undo that, and ship again.')
    git(['push', 'origin', `${head}:refs/heads/${MAIN}`])
    console.log(`\nPushed ${head.slice(0, 7)} to ${upstream}.`)
  }
  if (!dryRun) updateLocalMain(branch, head)
}

/** The checks a set of changed files needs, one at a time because of this computer's memory. */
function checksFor(changed) {
  const touches = (...folders) => options.has('--all') || changed.some((file) => folders.some((folder) => file.startsWith(folder)))
  const python = join(mainFolder(), '.venv', 'Scripts', 'python.exe')
  const checks = []
  if (touches('web/', 'contracts/', 'relay/')) {
    checks.push({ name: 'lint', folder: 'web', command: 'npm run lint' })
    checks.push({ name: 'unit tests', folder: 'web', command: 'npm test' })
  }
  if (existsSync(join(top, 'relay', 'package.json')) && touches('relay/')) checks.push({ name: 'relay tests', folder: 'relay', command: 'npm test' })
  if (touches('training/', 'contracts/')) checks.push({ name: 'training tests', folder: '.', command: `"${python}" -m pytest training/tests -q` })
  if (touches('web/', 'contracts/', 'relay/')) {
    // Playwright builds the app first, so this covers `npm run build` too.
    checks.push({ name: 'build and browser tests', folder: 'web', command: 'npx playwright test --project=chromium --project=mobile-chromium', servesSite: true })
  }
  return checks
}

/** The project folder itself: Git lists it before any other work folder. */
function mainFolder() {
  return resolve(lines(git(['worktree', 'list', '--porcelain']))[0].replace(/^worktree /, ''))
}

/** Fast-forwards the local main to what was pushed. The site is already updated, so problems here only warn. */
function updateLocalMain(branch, head) {
  const folder = mainFolder()
  if (branch === MAIN) return
  if (folder === top) {
    // Moving main first means switching to it changes no files, so the dashboard never sees an unticked plan.
    git(['fetch', '.', `${head}:${MAIN}`])
    git(['checkout', MAIN])
    if (branch.startsWith('cc/')) git(['branch', '-d', branch])
    console.log(`Now on ${MAIN}, which includes ${branch}.`)
    return
  }
  const moved = git(['rev-parse', '--abbrev-ref', 'HEAD'], folder) === MAIN
    ? run('git', ['merge', '--ff-only', head], folder)
    : run('git', ['fetch', '.', `${head}:${MAIN}`], folder)
  console.log(moved.ok ? `The project folder's ${MAIN} now includes ${branch}.` : `WARNING: pushed, but the project folder's ${MAIN} couldn't be updated; the next ship brings it in.\n${moved.error}`)
}

async function waitForCi() {
  git(['fetch', 'origin', MAIN])
  const head = git(['rev-parse', `origin/${MAIN}`])
  const deadline = Date.now() + 9 * 60_000
  while (Date.now() < deadline) {
    const list = run('gh', ['run', 'list', '--commit', head, '--branch', MAIN, '--limit', '1', '--json', 'databaseId,status,conclusion,url'])
    if (!list.ok) stop(`couldn't ask GitHub: ${list.error}`)
    const [ci] = JSON.parse(list.out)
    if (ci?.status === 'completed') {
      if (ci.conclusion === 'success') { console.log(`GitHub's checks passed and the site is live at ${head.slice(0, 7)}.`); return }
      if (ci.conclusion === 'cancelled') stop(`GitHub's run for ${head.slice(0, 7)} was cancelled, usually by a newer push: ${ci.url}`)
      const log = lines(run('gh', ['run', 'view', String(ci.databaseId), '--log-failed']).out).slice(-60).join('\n')
      stop(`GitHub's checks failed, so the site keeps the previous version: ${ci.url}\n${log}`)
    }
    await sleep(20_000)
  }
  console.log(`GitHub is still working on ${head.slice(0, 7)}. Run this again to keep waiting.`)
  process.exit(3)
}

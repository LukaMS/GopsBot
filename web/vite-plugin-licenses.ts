import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

/** Everything from npm that ends up in the site itself. Their licences ask for a copy of the notice. */
const SHIPPED = ['react', 'react-dom', 'scheduler', '@fontsource-variable/bricolage-grotesque', '@fontsource-variable/manrope']

/** Writes `licenses.txt`, which the About dialog links to. */
export function licensesPlugin(): Plugin {
  return {
    name: 'gops-licenses',
    apply: 'build',
    generateBundle() {
      const notices = SHIPPED.map((name) => {
        const folder = join(import.meta.dirname, 'node_modules', name)
        const file = readdirSync(folder).find((entry) => /^licen[cs]e/i.test(entry))
        if (!file) throw new Error(`${name} has no licence file.`)
        const { version } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { version: string }
        return `${name} ${version}\n\n${readFileSync(join(folder, file), 'utf8').trim()}\n`
      })
      this.emitFile({ type: 'asset', fileName: 'licenses.txt', source: `This site uses the following software and fonts.\n\n${notices.join(`\n${'-'.repeat(78)}\n\n`)}` })
    },
  }
}

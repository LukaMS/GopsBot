import type { MatchRules } from '../net/protocol'
import { loadManifest, modelsFolder } from './catalogue'

/** Where the tier files and manifest for these rules are served from. */
export function modelsBase({ deckSize, tieRule, prizeOrder }: MatchRules): string {
  return `${import.meta.env.BASE_URL}${modelsFolder(deckSize, tieRule, prizeOrder)}`
}

/** The rules as the bot's worker names them. */
export const engineRules = ({ deckSize, tieRule, prizeOrder }: MatchRules) => ({ deckSize, ties: tieRule, prizeOrder })

/** The coach works with the Expert's file for the deal's rules, loaded next to whichever rival is playing. */
export async function coachModel(played: MatchRules) {
  const base = modelsBase(played)
  const manifest = await loadManifest(`${base}manifest.json`)
  const entry = manifest.models.find((item) => item.difficulty === 'expert')
  if (!entry || (entry.engine !== 'search' && entry.engine !== 'exploit')) throw new Error('The coach is not available with these models.')
  return { url: `${base}${entry.file}`, sha256: entry.sha256, rules: engineRules(played) }
}

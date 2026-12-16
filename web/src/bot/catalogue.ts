import { FULL_DECK, isPrizeOrder, isTieRule, STANDARD_ORDER, STANDARD_TIES, type DeckSize, type Difficulty, type PrizeOrder, type TieRule } from '../game/engine'
import type { EngineVariant, ModelEntry, ModelManifest } from './types'

const MANIFEST_TIMEOUT_MS = 15000

/** Downloads per manifest URL: the full game's catalogue and each quick game's. */
const cached = new Map<string, Promise<ModelManifest>>()

/**
 * Where a deal's tiers live, relative to the site's `models/` folder: the full standard game's at the
 * top, each quick game's (plan 6.7) in its own folder with its own manifest, and each length under
 * the "ties discard" rule in a `-discard` folder (`models/discard/`, `models/quick9-discard/`), and
 * open-hand games in an `-open` folder (`models/open/`, `models/discard-open/`, `models/quick7-open/`).
 */
export function modelsFolder(deckSize: DeckSize = FULL_DECK, tieRule: TieRule = STANDARD_TIES, prizeOrder: PrizeOrder = STANDARD_ORDER): string {
  const parts = [
    ...(deckSize === FULL_DECK ? [] : [`quick${deckSize}`]),
    ...(tieRule === 'discard' ? ['discard'] : []),
    ...(prizeOrder === 'open' ? ['open'] : []),
  ]
  return parts.length ? `models/${parts.join('-')}/` : 'models/'
}

/** The manifest's prize order (`hidden` when it doesn't say). */
export function manifestPrizeOrder(manifest: ModelManifest): PrizeOrder {
  return manifest.prizeOrder ?? STANDARD_ORDER
}

/** The manifest's tie rule (`carry` when it doesn't say). */
export function manifestTieRule(manifest: ModelManifest): TieRule {
  return manifest.ties ?? STANDARD_TIES
}

/** The manifest's deal length (13 when it doesn't say). */
export function manifestDeckSize(manifest: ModelManifest): number {
  return manifest.deckSize ?? FULL_DECK
}

async function download(manifestUrl: string): Promise<ModelManifest> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MANIFEST_TIMEOUT_MS)
  try {
    const response = await fetch(manifestUrl, { signal: controller.signal })
    if (!response.ok) throw new Error('The model catalogue could not be downloaded.')
    const manifest = (await response.json()) as ModelManifest
    if (manifest.schemaVersion !== 1 || manifest.actionSize !== 13) {
      throw new Error('The model catalogue uses an unsupported contract version.')
    }
    const deckSize = manifestDeckSize(manifest)
    if (!Number.isInteger(deckSize) || deckSize < 2 || deckSize > 13) throw new Error('The model catalogue is for an unsupported deck.')
    if (manifest.ties !== undefined && !isTieRule(manifest.ties)) throw new Error('The model catalogue is for an unsupported tie rule.')
    if (manifest.prizeOrder !== undefined && !isPrizeOrder(manifest.prizeOrder)) throw new Error('The model catalogue is for an unsupported prize order.')
    return manifest
  } catch (error) {
    if (controller.signal.aborted) throw new Error('The model catalogue took too long to download.')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/** A model catalogue, downloaded once per visit. A failed download is not remembered, so the next try retries. */
export function loadManifest(manifestUrl: string): Promise<ModelManifest> {
  let attempt = cached.get(manifestUrl)
  if (!attempt) {
    const fresh = download(manifestUrl)
    attempt = fresh
    cached.set(manifestUrl, fresh)
    fresh.catch(() => {
      if (cached.get(manifestUrl) === fresh) cached.delete(manifestUrl)
    })
  }
  return attempt
}

/**
 * The file a rival plays and how. Echo (plan 6.5) plays the Expert's file with the adaptive
 * engine, and its matches are recorded under that file's version plus `-adaptive`.
 */
export function modelFor(manifest: ModelManifest, tier: Difficulty): { entry: ModelEntry; variant?: EngineVariant } | null {
  if (tier === 'adaptive') {
    // Echo learns from full games and plays only those.
    if (manifestDeckSize(manifest) !== FULL_DECK || manifestTieRule(manifest) !== STANDARD_TIES || manifestPrizeOrder(manifest) !== STANDARD_ORDER) return null
    const expert = manifest.models.find((item) => item.difficulty === 'expert')
    if (!expert || expert.engine !== 'exploit') return null
    return { entry: { ...expert, modelVersion: `${expert.modelVersion}-adaptive`, engine: 'adaptive' }, variant: 'adaptive' }
  }
  const entry = manifest.models.find((item) => item.difficulty === tier)
  return entry ? { entry } : null
}

/** Forget the cached catalogue, for tests and for recovering from a stale one. */
export function forgetManifest(): void {
  cached.clear()
}

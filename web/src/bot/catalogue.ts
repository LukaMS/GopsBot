import type { ModelManifest } from './types'

const MANIFEST_TIMEOUT_MS = 15000

let cached: Promise<ModelManifest> | null = null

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
    return manifest
  } catch (error) {
    if (controller.signal.aborted) throw new Error('The model catalogue took too long to download.')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/** The model catalogue, downloaded once per visit. A failed download is not remembered, so the next try retries. */
export function loadManifest(manifestUrl: string): Promise<ModelManifest> {
  if (!cached) {
    const attempt = download(manifestUrl)
    cached = attempt
    attempt.catch(() => {
      if (cached === attempt) cached = null
    })
  }
  return cached
}

/** Forget the cached catalogue, for tests and for recovering from a stale one. */
export function forgetManifest(): void {
  cached = null
}

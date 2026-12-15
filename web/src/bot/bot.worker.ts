/// <reference lib="webworker" />
import { analyzePosition } from './analysis'
import { createEngine, type TierEngine } from './engines'
import type { WorkerRequest, WorkerResponse } from './types'

/** Verified tier engines by URL, so several tiers can be loaded at once and kept for the whole visit. */
const engines = new Map<string, TierEngine>()

function post(message: WorkerResponse): void {
  self.postMessage(message)
}

async function fetchVerifiedModel(modelUrl: string, expectedSha256: string): Promise<ArrayBuffer> {
  const response = await fetch(modelUrl)
  if (!response.ok) throw new Error(`The policy download failed (${response.status}).`)
  const buffer = await response.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  const actualSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  if (actualSha256 !== expectedSha256.toLowerCase()) {
    throw new Error('The policy file did not pass its integrity check.')
  }
  return buffer
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const message = event.data
  try {
    if (message.type === 'init') {
      if (!engines.has(message.modelUrl)) engines.set(message.modelUrl, createEngine(await fetchVerifiedModel(message.modelUrl, message.sha256)))
      post({ type: 'ready', requestId: message.requestId })
      return
    }
    const engine = engines.get(message.modelUrl)
    if (!engine) throw new Error('The bot model has not loaded.')
    if (message.type === 'analyze') {
      if (!engine.searchModel) throw new Error('The coach needs a search model.')
      post({ type: 'analysis', requestId: message.requestId, analysis: analyzePosition(engine.searchModel, message.position) })
      return
    }
    if (message.legalRanks.length === 0) throw new Error('The bot has no legal bid.')
    const started = performance.now()
    const rank = engine.choose(message.observation, message.legalRanks)
    post({
      type: 'choice',
      requestId: message.requestId,
      rank,
      engine: engine.kind,
      latencyMs: performance.now() - started,
    })
  } catch (error) {
    post({ type: 'error', requestId: message.requestId, message: error instanceof Error ? error.message : 'Unknown bot error' })
  }
}

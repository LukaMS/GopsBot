/// <reference lib="webworker" />
import type { Rank } from '../game/engine'
import { Mlp, parseMlp } from './mlp'
import type { WorkerRequest, WorkerResponse } from './types'

/** Verified models by URL, so several tiers can be loaded at once and kept for the whole visit. */
const models = new Map<string, Mlp>()

function post(message: WorkerResponse): void {
  self.postMessage(message)
}

function sampleLegal(logits: Float32Array, legalRanks: readonly Rank[]): Rank {
  const legalLogits = legalRanks.map((rank) => logits[rank - 1])
  const maximum = Math.max(...legalLogits)
  const weights = legalLogits.map((value) => Math.exp(value - maximum))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  let threshold = Math.random() * total
  for (let index = 0; index < legalRanks.length; index += 1) {
    threshold -= weights[index]
    if (threshold <= 0) return legalRanks[index]
  }
  return legalRanks[legalRanks.length - 1]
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
      if (!models.has(message.modelUrl)) models.set(message.modelUrl, parseMlp(await fetchVerifiedModel(message.modelUrl, message.sha256)))
      post({ type: 'ready', requestId: message.requestId })
      return
    }
    const model = models.get(message.modelUrl)
    if (!model) throw new Error('The bot model has not loaded.')
    if (message.legalRanks.length === 0) throw new Error('The bot has no legal bid.')
    const started = performance.now()
    const { logits } = model.forward(message.observation)
    if (logits.length !== 13) throw new Error('The model returned an invalid action vector.')
    post({
      type: 'choice',
      requestId: message.requestId,
      rank: sampleLegal(logits, message.legalRanks),
      latencyMs: performance.now() - started,
    })
  } catch (error) {
    post({ type: 'error', requestId: message.requestId, message: error instanceof Error ? error.message : 'Unknown bot error' })
  }
}

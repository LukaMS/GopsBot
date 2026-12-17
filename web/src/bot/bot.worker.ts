/// <reference lib="webworker" />
import { analyzePosition } from './analysis'
import { AdaptiveEngine, createEngine, followRounds, replayMixes, type TierEngine } from './engines'
import type { EngineVariant, WorkerRequest, WorkerResponse } from './types'

/**
 * Verified tier engines by URL, so several tiers can be loaded at once and kept for the whole visit.
 * Echo plays the Expert's file with its own engine, kept under `<url>#adaptive`.
 */
const engines = new Map<string, TierEngine>()

function engineKey(modelUrl: string, variant?: EngineVariant): string {
  return variant ? `${modelUrl}#${variant}` : modelUrl
}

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
      const key = engineKey(message.modelUrl, message.variant)
      if (!engines.has(key)) engines.set(key, createEngine(await fetchVerifiedModel(message.modelUrl, message.sha256), message.variant, message.deckSize ?? 13, message.ties ?? 'carry', message.prizeOrder ?? 'hidden'))
      post({ type: 'ready', requestId: message.requestId })
      return
    }
    if (message.type === 'learn') {
      const adaptive = engines.get(engineKey(message.modelUrl, 'adaptive'))
      if (!(adaptive instanceof AdaptiveEngine)) throw new Error('The adaptive rival has not loaded.')
      post({ type: 'learned', requestId: message.requestId, bids: adaptive.learn(message.bids)?.bids ?? 0 })
      return
    }
    const engine = engines.get(message.type === 'analyze' ? message.modelUrl : engineKey(message.modelUrl, message.variant))
    if (!engine) throw new Error('The bot model has not loaded.')
    if (message.type === 'analyze') {
      if (!engine.searchModel) throw new Error('The coach needs a search model.')
      post({ type: 'analysis', requestId: message.requestId, analysis: analyzePosition(engine.searchModel, message.position, message.rivalMix) })
      return
    }
    if (message.type === 'mixes') {
      const replay = replayMixes(engine, message.rounds, message.lesson)
      const mixes = replay.map((mix) => Array.from(mix.strategy))
      // The Expert and Echo also say what their model of the player held in each round (plan 6.15).
      const beliefs = replay.length > 0 && replay.every((mix) => mix.belief) ? replay.map((mix) => mix.belief!) : undefined
      post({ type: 'mixes', requestId: message.requestId, mixes, ...(beliefs ? { beliefs } : {}) })
      return
    }
    if (message.type === 'follow') {
      followRounds(engine, message.rounds)
      post({ type: 'followed', requestId: message.requestId })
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

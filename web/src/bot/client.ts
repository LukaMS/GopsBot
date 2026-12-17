import type { PrizeOrder, Rank, TieRule } from '../game/engine'
import type { PlayerBid } from '../game/habits'
import type { PositionAnalysis } from './analysis'
import type { SearchPosition } from './search'
import type { BotEngine, EngineVariant, RivalReplay, RoundMessage, WorkerRequest, WorkerResponse } from './types'

type WorkerRequestPayload =
  | { type: 'init'; modelUrl: string; sha256: string; variant?: EngineVariant; deckSize?: number; ties?: TieRule; prizeOrder?: PrizeOrder }
  | { type: 'choose'; modelUrl: string; observation: number[]; legalRanks: Rank[]; variant?: EngineVariant }
  | { type: 'analyze'; modelUrl: string; position: SearchPosition; rivalMix?: number[] }
  | { type: 'learn'; modelUrl: string; bids: PlayerBid[] }
  | { type: 'mixes'; modelUrl: string; rounds: RoundMessage[]; variant?: EngineVariant; lesson?: PlayerBid[] }
  | { type: 'follow'; modelUrl: string; rounds: RoundMessage[]; variant?: EngineVariant }

interface PendingRequest {
  readonly resolve: (response: WorkerResponse) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface ModelRef {
  readonly url: string
  readonly sha256: string
  /** 'adaptive' plays an Expert file as Echo (plan 6.5), with an engine of its own. */
  readonly variant?: EngineVariant
  /** The deal length the file plays, from its manifest; 13 when absent. Each file belongs to one length. */
  readonly deckSize?: number
  /** The tie rule from its manifest; `carry` when absent (plan 6.7). */
  readonly ties?: TieRule
  /** The prize order from its manifest; `hidden` when absent (plan 6.7, open hand). */
  readonly prizeOrder?: PrizeOrder
}

/** The deal a model is loaded for: its manifest's length, tie rule and prize order, each left out when standard. */
export interface DealRules {
  readonly deckSize?: number
  readonly ties?: TieRule
  readonly prizeOrder?: PrizeOrder
}

function rulesOf(rules: DealRules = {}): DealRules {
  return {
    ...(rules.deckSize ? { deckSize: rules.deckSize } : {}),
    ...(rules.ties && rules.ties !== 'carry' ? { ties: rules.ties } : {}),
    ...(rules.prizeOrder && rules.prizeOrder !== 'hidden' ? { prizeOrder: rules.prizeOrder } : {}),
  }
}

/** Longest a model may take to download and verify. A slow phone connection needs this much. */
const LOAD_TIMEOUT_MS = 45000
const CHOOSE_TIMEOUT_MS = 15000

/**
 * Owns one Web Worker and the models loaded into it. The worker is created on first use and kept
 * across matches. Loading a model that is already loaded (or loading) does nothing, so "Play
 * again" and a preloaded tier cost no network. A crashed or stuck worker is thrown away at once
 * and replaced on the next call, which reloads whatever the match needs.
 */
export class BotClient {
  private worker: Worker | null = null
  private readonly pending = new Map<number, PendingRequest>()
  private readonly loaded = new Set<string>()
  private readonly loading = new Map<string, Promise<void>>()
  private active: ModelRef | null = null
  /** What Echo was last taught, so a replaced worker can be taught again. */
  private lesson: { readonly key: string; readonly bids: PlayerBid[] } | null = null
  private nextId = 1

  private static keyOf(model: ModelRef): string {
    return `${model.url}#${model.sha256}${model.variant ? `#${model.variant}` : ''}`
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('./bot.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (this.worker !== worker) return
      const request = this.pending.get(event.data.requestId)
      if (!request) return
      clearTimeout(request.timer)
      this.pending.delete(event.data.requestId)
      if (event.data.type === 'error') request.reject(new Error(event.data.message))
      else request.resolve(event.data)
    }
    worker.onerror = (event) => {
      if (this.worker !== worker) return
      this.discardWorker(new Error(event.message || 'The bot worker stopped unexpectedly.'))
    }
    this.worker = worker
    return worker
  }

  /** Terminate the worker and forget what it held, failing every request still waiting on it. */
  private discardWorker(error: Error): void {
    this.worker?.terminate()
    this.worker = null
    this.loaded.clear()
    this.loading.clear()
    const waiting = [...this.pending.values()]
    this.pending.clear()
    for (const request of waiting) {
      clearTimeout(request.timer)
      request.reject(error)
    }
  }

  private request(message: WorkerRequestPayload, timeoutMs: number): Promise<WorkerResponse> {
    const worker = this.ensureWorker()
    const requestId = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // A worker that stops answering is replaced instead of being waited on again.
        if (this.worker === worker) this.discardWorker(new Error('The bot took too long to respond.'))
        else reject(new Error('The bot took too long to respond.'))
      }, timeoutMs)
      this.pending.set(requestId, { resolve, reject, timer })
      worker.postMessage({ ...message, requestId } satisfies WorkerRequest)
    })
  }

  /** Make sure a model is in the worker, downloading it only if it isn't already there or on its way. */
  private ensureLoaded(model: ModelRef): Promise<void> {
    const key = BotClient.keyOf(model)
    if (this.loaded.has(key)) return Promise.resolve()
    const inFlight = this.loading.get(key)
    if (inFlight) return inFlight
    const init = { type: 'init', modelUrl: model.url, sha256: model.sha256, ...(model.variant ? { variant: model.variant } : {}), ...rulesOf(model) } as const
    const promise = this.request(init, LOAD_TIMEOUT_MS).then(
      (response) => {
        if (response.type !== 'ready') throw new Error('The bot did not finish loading.')
        this.loaded.add(key)
        this.loading.delete(key)
      },
      (error: unknown) => {
        if (this.loading.get(key) === promise) this.loading.delete(key)
        throw error
      },
    )
    this.loading.set(key, promise)
    return promise
  }

  /** Load a model in the background without selecting it. Failures are left for `initialize` to report. */
  preload(modelUrl: string, sha256: string, variant?: EngineVariant, rules?: DealRules): Promise<void> {
    return this.ensureLoaded({ url: modelUrl, sha256, ...(variant ? { variant } : {}), ...rulesOf(rules) }).catch(() => undefined)
  }

  /** Load a model and make it the one `choose` uses. `rules` are the deal length and tie rule its manifest is for. */
  async initialize(modelUrl: string, sha256: string, variant?: EngineVariant, rules?: DealRules): Promise<void> {
    const model: ModelRef = { url: modelUrl, sha256, ...(variant ? { variant } : {}), ...rulesOf(rules) }
    await this.ensureLoaded(model)
    this.active = model
  }

  /** Teach the active Echo the player's bids (oldest first); the next match starts from them. Returns how many it read. */
  async learn(bids: readonly PlayerBid[]): Promise<number> {
    const model = this.active
    if (model?.variant !== 'adaptive') throw new Error('Only the adaptive rival learns.')
    this.lesson = { key: BotClient.keyOf(model), bids: [...bids] }
    return this.teach(model, this.lesson.bids)
  }

  private async teach(model: ModelRef, bids: PlayerBid[]): Promise<number> {
    const response = await this.request({ type: 'learn', modelUrl: model.url, bids }, LOAD_TIMEOUT_MS)
    if (response.type !== 'learned') throw new Error('The adaptive rival did not finish learning.')
    return response.bids
  }

  async choose(observation: Float32Array, legalRanks: readonly Rank[]): Promise<{ rank: Rank; engine: BotEngine; latencyMs: number }> {
    const model = this.active
    if (!model) throw new Error('The bot model has not loaded.')
    // After a crash the worker is gone; this brings it back from the browser cache, and Echo relearns.
    const key = BotClient.keyOf(model)
    const reloading = !this.loaded.has(key)
    await this.ensureLoaded(model)
    if (reloading && this.lesson?.key === key) await this.teach(model, this.lesson.bids)
    const response = await this.request(
      { type: 'choose', modelUrl: model.url, observation: [...observation], legalRanks: [...legalRanks], ...(model.variant ? { variant: model.variant } : {}) },
      CHOOSE_TIMEOUT_MS,
    )
    if (response.type !== 'choice') throw new Error('The bot did not return a bid.')
    return response
  }

  /**
   * Bring the active model up to date with the rounds of a resumed match (as the bot saw them, from
   * round 1), so the Expert and Echo go on from what they had read of the player instead of starting
   * over. Teach Echo first. Engines that keep no match state ignore it.
   */
  async follow(rounds: readonly RoundMessage[]): Promise<void> {
    const model = this.active
    if (!model) throw new Error('The bot model has not loaded.')
    if (rounds.length === 0) return
    await this.ensureLoaded(model)
    const response = await this.request({ type: 'follow', modelUrl: model.url, rounds: [...rounds], ...(model.variant ? { variant: model.variant } : {}) }, LOAD_TIMEOUT_MS)
    if (response.type !== 'followed') throw new Error('The bot did not catch up with the match.')
  }

  /**
   * Ask the coach about a position (plan 6.1), using a search model that may differ from the
   * one playing: it is loaded alongside, and the active model stays as it is. With `rivalMix` (the
   * chance of each of the rival's cards, ascending) every bid is also valued against it (plan 6.14).
   */
  async analyze(modelUrl: string, sha256: string, position: SearchPosition, rules?: DealRules, rivalMix?: readonly number[]): Promise<PositionAnalysis> {
    await this.ensureLoaded({ url: modelUrl, sha256, ...rulesOf(rules) })
    const response = await this.request({ type: 'analyze', modelUrl, position, ...(rivalMix ? { rivalMix: [...rivalMix] } : {}) }, CHOOSE_TIMEOUT_MS)
    if (response.type !== 'analysis') throw new Error('The coach did not return an analysis.')
    return response.analysis
  }

  /**
   * The mix a rival played in each round of a finished match (plan 6.14): one array per round, over
   * the rival's cards ascending. The rounds are replayed from round 1 through an engine of the
   * rival's that has seen no match, so the playing engine is untouched; `lesson` is what Echo had
   * learned when the match began. The active model stays as it is. From the Expert and Echo the
   * replay also carries what their model of the player held in each round (plan 6.15).
   */
  async mixes(
    modelUrl: string,
    sha256: string,
    rounds: readonly RoundMessage[],
    options: { readonly variant?: EngineVariant; readonly rules?: DealRules; readonly lesson?: readonly PlayerBid[] } = {},
  ): Promise<RivalReplay> {
    const { variant, rules, lesson } = options
    await this.ensureLoaded({ url: modelUrl, sha256, ...(variant ? { variant } : {}), ...rulesOf(rules) })
    const response = await this.request(
      { type: 'mixes', modelUrl, rounds: [...rounds], ...(variant ? { variant } : {}), ...(lesson ? { lesson: [...lesson] } : {}) },
      LOAD_TIMEOUT_MS,
    )
    if (response.type !== 'mixes') throw new Error('The coach could not replay the rival.')
    return { mixes: response.mixes, beliefs: response.beliefs ?? null }
  }

  /** Stop the worker. The client stays usable: the next call starts a fresh one. */
  terminate(): void {
    this.discardWorker(new Error('Bot client closed.'))
  }
}

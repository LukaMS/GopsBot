import type { Rank } from '../game/engine'
import type { PositionAnalysis } from './analysis'
import type { SearchPosition } from './search'
import type { BotEngine, WorkerRequest, WorkerResponse } from './types'

type WorkerRequestPayload =
  | { type: 'init'; modelUrl: string; sha256: string }
  | { type: 'choose'; modelUrl: string; observation: number[]; legalRanks: Rank[] }
  | { type: 'analyze'; modelUrl: string; position: SearchPosition }

interface PendingRequest {
  readonly resolve: (response: WorkerResponse) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface ModelRef {
  readonly url: string
  readonly sha256: string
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
  private nextId = 1

  private static keyOf(model: ModelRef): string {
    return `${model.url}#${model.sha256}`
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
    const promise = this.request({ type: 'init', modelUrl: model.url, sha256: model.sha256 }, LOAD_TIMEOUT_MS).then(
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
  preload(modelUrl: string, sha256: string): Promise<void> {
    return this.ensureLoaded({ url: modelUrl, sha256 }).catch(() => undefined)
  }

  /** Load a model and make it the one `choose` uses. */
  async initialize(modelUrl: string, sha256: string): Promise<void> {
    const model = { url: modelUrl, sha256 }
    await this.ensureLoaded(model)
    this.active = model
  }

  async choose(observation: Float32Array, legalRanks: readonly Rank[]): Promise<{ rank: Rank; engine: BotEngine; latencyMs: number }> {
    const model = this.active
    if (!model) throw new Error('The bot model has not loaded.')
    // After a crash the worker is gone; this brings it back from the browser cache.
    await this.ensureLoaded(model)
    const response = await this.request(
      { type: 'choose', modelUrl: model.url, observation: [...observation], legalRanks: [...legalRanks] },
      CHOOSE_TIMEOUT_MS,
    )
    if (response.type !== 'choice') throw new Error('The bot did not return a bid.')
    return response
  }

  /**
   * Ask the coach about a position (plan 6.1), using a search model that may differ from the
   * one playing: it is loaded alongside, and the active model stays as it is.
   */
  async analyze(modelUrl: string, sha256: string, position: SearchPosition): Promise<PositionAnalysis> {
    await this.ensureLoaded({ url: modelUrl, sha256 })
    const response = await this.request({ type: 'analyze', modelUrl, position }, CHOOSE_TIMEOUT_MS)
    if (response.type !== 'analysis') throw new Error('The coach did not return an analysis.')
    return response.analysis
  }

  /** Stop the worker. The client stays usable: the next call starts a fresh one. */
  terminate(): void {
    this.discardWorker(new Error('Bot client closed.'))
  }
}

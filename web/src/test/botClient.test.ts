import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotClient } from '../bot/client'
import { forgetManifest, loadManifest } from '../bot/catalogue'
import type { SearchPosition } from '../bot/search'
import type { WorkerRequest, WorkerResponse } from '../bot/types'
import type { Rank } from '../game/engine'

class FakeWorker {
  static instances: FakeWorker[] = []
  /** Models each worker fetched, to count downloads. */
  readonly fetched: string[] = []
  readonly loadedModels = new Set<string>()
  /** How many bids each `learn` request carried. */
  readonly lessons: number[] = []
  /** Every request this worker was sent. */
  readonly requests: WorkerRequest[] = []
  terminated = false
  silent = false
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null

  constructor() {
    FakeWorker.instances.push(this)
  }

  postMessage(message: WorkerRequest) {
    if (this.terminated || this.silent) return
    this.requests.push(message)
    queueMicrotask(() => {
      if (message.type === 'init') {
        if (!this.loadedModels.has(message.modelUrl)) {
          this.fetched.push(message.modelUrl)
          this.loadedModels.add(message.modelUrl)
        }
        this.onmessage?.({ data: { type: 'ready', requestId: message.requestId } } as MessageEvent<WorkerResponse>)
      } else if (!this.loadedModels.has(message.modelUrl)) {
        this.onmessage?.({ data: { type: 'error', requestId: message.requestId, message: 'not loaded' } } as MessageEvent<WorkerResponse>)
      } else if (message.type === 'learn') {
        this.lessons.push(message.bids.length)
        this.onmessage?.({ data: { type: 'learned', requestId: message.requestId, bids: message.bids.length } } as MessageEvent<WorkerResponse>)
      } else if (message.type === 'analyze') {
        const cards = [...message.position.own].sort((a, b) => a - b)
        this.onmessage?.({
          data: { type: 'analysis', requestId: message.requestId, analysis: { cards, best: cards.map(() => 1 / cards.length), bidValues: cards.map(() => 0.5), value: 0.5, source: 'network' as const } },
        } as unknown as MessageEvent<WorkerResponse>)
      } else if (message.type === 'mixes') {
        const mixes = message.rounds.map((round) => round.legalRanks.map(() => 1 / round.legalRanks.length))
        // Echo keeps a model of the player, so its replay says what the model held in each round.
        const beliefs = message.variant === 'adaptive' ? message.rounds.map(() => ({ value: 0.4, rank: 0.1, uniform: 0.1, equilibrium: 0.3, habit: 0.1 })) : undefined
        this.onmessage?.({ data: { type: 'mixes', requestId: message.requestId, mixes, ...(beliefs ? { beliefs } : {}) } } as MessageEvent<WorkerResponse>)
      } else if (message.type === 'follow') {
        this.onmessage?.({ data: { type: 'followed', requestId: message.requestId } } as MessageEvent<WorkerResponse>)
      } else {
        this.onmessage?.({
          data: { type: 'choice', requestId: message.requestId, rank: message.legalRanks[0], engine: 'policy', latencyMs: 1 },
        } as MessageEvent<WorkerResponse>)
      }
    })
  }

  terminate() {
    this.terminated = true
  }

  crash() {
    this.onerror?.({ message: 'boom' } as ErrorEvent)
  }
}

const observation = new Float32Array(60)

describe('BotClient', () => {
  beforeEach(() => {
    FakeWorker.instances = []
    vi.stubGlobal('Worker', FakeWorker)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('loads a model once, however many matches ask for it', async () => {
    const bot = new BotClient()
    await bot.initialize('/m/a.gmlp', 'aa')
    await bot.initialize('/m/a.gmlp', 'aa')
    await Promise.all([bot.initialize('/m/a.gmlp', 'aa'), bot.preload('/m/a.gmlp', 'aa')])
    expect(FakeWorker.instances).toHaveLength(1)
    expect(FakeWorker.instances[0].fetched).toEqual(['/m/a.gmlp'])
    expect((await bot.choose(observation, [3, 5])).rank).toBe(3)
  })

  it('keeps a preloaded tier alongside the active one', async () => {
    const bot = new BotClient()
    await bot.initialize('/m/a.gmlp', 'aa')
    await bot.preload('/m/b.gmlp', 'bb')
    await bot.initialize('/m/b.gmlp', 'bb')
    await bot.initialize('/m/a.gmlp', 'aa')
    expect(FakeWorker.instances[0].fetched).toEqual(['/m/a.gmlp', '/m/b.gmlp'])
  })

  it('loads the coach model alongside the active one without switching the bot', async () => {
    const bot = new BotClient()
    await bot.initialize('/m/a.gmlp', 'aa')
    const position = { round: 12, own: [4, 9], rival: [2, 13], unrevealed: [5], prize: 7, carried: 0, ownScore: 40, rivalScore: 35 } satisfies SearchPosition
    const analysis = await bot.analyze('/m/expert.gmlp', 'ee', position)
    expect(analysis.cards).toEqual([4, 9])
    await bot.analyze('/m/expert.gmlp', 'ee', { ...position, own: [9, 4], rival: [2, 13], unrevealed: [5] })
    expect(FakeWorker.instances[0].fetched).toEqual(['/m/a.gmlp', '/m/expert.gmlp'])
    // The bot still bids with the model it was initialized with.
    const requests: WorkerRequest[] = []
    const post = FakeWorker.instances[0].postMessage.bind(FakeWorker.instances[0])
    FakeWorker.instances[0].postMessage = (message: WorkerRequest) => {
      requests.push(message)
      post(message)
    }
    await bot.choose(observation, [3, 5])
    expect(requests.map((request) => request.modelUrl)).toEqual(['/m/a.gmlp'])
  })

  it('replaces a crashed worker at once and reloads the model on the next bid', async () => {
    const bot = new BotClient()
    await bot.initialize('/m/a.gmlp', 'aa')
    FakeWorker.instances[0].crash()
    expect(FakeWorker.instances[0].terminated).toBe(true)
    expect((await bot.choose(observation, [7])).rank).toBe(7)
    expect(FakeWorker.instances).toHaveLength(2)
    expect(FakeWorker.instances[1].fetched).toEqual(['/m/a.gmlp'])
  })

  it('fails the waiting request when the worker crashes, then recovers', async () => {
    const bot = new BotClient()
    await bot.initialize('/m/a.gmlp', 'aa')
    FakeWorker.instances[0].silent = true
    const waiting = bot.choose(observation, [2])
    await Promise.resolve()
    await Promise.resolve()
    FakeWorker.instances[0].crash()
    await expect(waiting).rejects.toThrow('boom')
    expect((await bot.choose(observation, [2])).rank).toBe(2)
  })

  it('replaces a worker that stops answering instead of reusing it', async () => {
    vi.useFakeTimers()
    const bot = new BotClient()
    const loading = bot.initialize('/m/a.gmlp', 'aa')
    await vi.advanceTimersByTimeAsync(0)
    await loading
    FakeWorker.instances[0].silent = true
    const stuck = bot.choose(observation, [4])
    const rejection = expect(stuck).rejects.toThrow('too long')
    await vi.advanceTimersByTimeAsync(15001)
    await rejection
    expect(FakeWorker.instances[0].terminated).toBe(true)
    const again = bot.choose(observation, [4])
    await vi.advanceTimersByTimeAsync(0)
    expect((await again).rank).toBe(4)
    expect(FakeWorker.instances).toHaveLength(2)
  })

  it('teaches Echo, sends the variant with each bid, and teaches a replaced worker again', async () => {
    const bot = new BotClient()
    await expect(bot.learn([])).rejects.toThrow('Only the adaptive rival learns')
    await bot.initialize('/m/expert.gmlp', 'ee', 'adaptive')
    const bid = { hand: [1, 2] as Rank[], prize: 1 as Rank, carried: 0, unrevealed: [2] as Rank[], bid: 1 as Rank, weight: 1 }
    expect(await bot.learn([bid, bid, bid])).toBe(3)
    const sent: WorkerRequest[] = []
    const post = FakeWorker.instances[0].postMessage.bind(FakeWorker.instances[0])
    FakeWorker.instances[0].postMessage = (message: WorkerRequest) => {
      sent.push(message)
      post(message)
    }
    await bot.choose(observation, [6])
    expect(sent).toMatchObject([{ type: 'choose', modelUrl: '/m/expert.gmlp', variant: 'adaptive' }])
    FakeWorker.instances[0].crash()
    await bot.choose(observation, [6])
    expect(FakeWorker.instances[1].lessons).toEqual([3])
    // Switching to a plain tier stops the lessons.
    await bot.initialize('/m/a.gmlp', 'aa')
    FakeWorker.instances[1].crash()
    await bot.choose(observation, [6])
    expect(FakeWorker.instances[2].lessons).toEqual([])
  })

  it('sends the rival\'s mix along with a position for the coach', async () => {
    const bot = new BotClient()
    const position = { round: 12, own: [4, 9], rival: [2, 13], unrevealed: [5], prize: 7, carried: 0, ownScore: 40, rivalScore: 35 } satisfies SearchPosition
    await bot.analyze('/m/expert.gmlp', 'ee', position, undefined, [0.25, 0.75])
    await bot.analyze('/m/expert.gmlp', 'ee', position)
    const sent = FakeWorker.instances[0].requests.filter((request) => request.type === 'analyze')
    expect(sent[0]).toMatchObject({ rivalMix: [0.25, 0.75] })
    expect(sent[1]).not.toHaveProperty('rivalMix')
  })

  it('replays a rival\'s rounds for its mixes without switching the bot', async () => {
    const bot = new BotClient()
    await bot.initialize('/m/a.gmlp', 'aa')
    const rounds = [{ observation: [0, 1], legalRanks: [3, 5] as Rank[] }, { observation: [1, 0], legalRanks: [5] as Rank[] }]
    // A rival that keeps no model of the player has no beliefs to report.
    expect(await bot.mixes('/m/a.gmlp', 'aa', rounds)).toEqual({ mixes: [[0.5, 0.5], [1]], beliefs: null })
    // Echo is replayed with its own engine and what it had learned; a model not yet in the worker is loaded first.
    const bid = { hand: [1, 2] as Rank[], prize: 1 as Rank, carried: 0, unrevealed: [2] as Rank[], bid: 1 as Rank, weight: 1 }
    const echo = await bot.mixes('/m/expert.gmlp', 'ee', rounds, { variant: 'adaptive', lesson: [bid] })
    expect(echo.mixes).toEqual([[0.5, 0.5], [1]])
    expect(echo.beliefs).toEqual([1, 2].map(() => ({ value: 0.4, rank: 0.1, uniform: 0.1, equilibrium: 0.3, habit: 0.1 })))
    const worker = FakeWorker.instances[0]
    expect(worker.fetched).toEqual(['/m/a.gmlp', '/m/expert.gmlp'])
    const sent = worker.requests.filter((request) => request.type === 'mixes')
    expect(sent[0]).not.toHaveProperty('variant')
    expect(sent[0]).not.toHaveProperty('lesson')
    expect(sent[1]).toMatchObject({ modelUrl: '/m/expert.gmlp', variant: 'adaptive', lesson: [bid], rounds })
    await bot.choose(observation, [3, 5])
    expect(worker.requests.at(-1)).toMatchObject({ type: 'choose', modelUrl: '/m/a.gmlp' })
  })

  it('brings the active model up to date with a resumed match', async () => {
    const bot = new BotClient()
    await expect(bot.follow([{ observation: [0], legalRanks: [1] }])).rejects.toThrow('has not loaded')
    await bot.initialize('/m/expert.gmlp', 'ee', 'adaptive')
    const rounds = [{ observation: [0, 1], legalRanks: [3, 5] as Rank[] }]
    await bot.follow(rounds)
    // Nothing played yet means nothing to send.
    await bot.follow([])
    const sent = FakeWorker.instances[0].requests.filter((request) => request.type === 'follow')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ modelUrl: '/m/expert.gmlp', variant: 'adaptive', rounds })
  })

  it('starts a fresh worker after terminate', async () => {
    const bot = new BotClient()
    await bot.initialize('/m/a.gmlp', 'aa')
    bot.terminate()
    await bot.initialize('/m/a.gmlp', 'aa')
    expect(FakeWorker.instances).toHaveLength(2)
  })
})

describe('loadManifest', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    forgetManifest()
  })

  const manifest = { schemaVersion: 1, actionSize: 13, models: [] }

  it('downloads once and shares the result', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(manifest)))
    vi.stubGlobal('fetch', fetchMock)
    await Promise.all([loadManifest('/manifest.json'), loadManifest('/manifest.json')])
    await loadManifest('/manifest.json')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not remember a failure', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('no', { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(manifest)))
    vi.stubGlobal('fetch', fetchMock)
    await expect(loadManifest('/manifest.json')).rejects.toThrow('could not be downloaded')
    await expect(loadManifest('/manifest.json')).resolves.toMatchObject({ schemaVersion: 1 })
  })

  it('gives up on a catalogue that never arrives', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
      ),
    )
    const result = expect(loadManifest('/manifest.json')).rejects.toThrow('took too long')
    await vi.advanceTimersByTimeAsync(15001)
    await result
  })
})

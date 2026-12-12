import type { Difficulty, Rank } from '../game/engine'

export interface ModelEntry {
  readonly difficulty: Difficulty
  readonly label: string
  readonly file: string
  readonly sha256: string
  readonly modelVersion: string
  readonly trainingRun: string
  /** Features per observation: 56 for v1, 60 for v2. */
  readonly observationSize: number
  /** Which observation encoding the model reads (see game/observation.ts). */
  readonly observationVersion: number
  readonly metrics: {
    readonly arenaElo: number
    readonly baselineWinRate: number
    readonly games: number
  }
}

export interface ModelManifest {
  readonly schemaVersion: 1
  readonly generatedAt: string
  readonly actionSize: 13
  readonly models: readonly ModelEntry[]
}

/** How the worker picked the bid: by sampling a policy head, or by depth-1 search over a value network. */
export type BotEngine = 'policy' | 'search'

export type WorkerRequest =
  | { type: 'init'; requestId: number; modelUrl: string; sha256: string }
  | { type: 'choose'; requestId: number; modelUrl: string; observation: number[]; legalRanks: Rank[] }

export type WorkerResponse =
  | { type: 'ready'; requestId: number }
  | { type: 'choice'; requestId: number; rank: Rank; engine: BotEngine; latencyMs: number }
  | { type: 'error'; requestId: number; message: string }

import type { Difficulty, Rank } from '../game/engine'
import type { PositionAnalysis } from './analysis'
import type { SearchPosition } from './search'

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
  /** Which engine plays the tier (plan 2.3). Absent in older manifests, whose models are all policies. */
  readonly engine?: BotEngine
  readonly metrics?: Readonly<Record<string, number>>
}

export interface ModelManifest {
  readonly schemaVersion: 1
  readonly generatedAt: string
  readonly actionSize: 13
  readonly models: readonly ModelEntry[]
}

/**
 * How the worker picked the bid: a persona (Beginner), sampling a policy head (Casual, Skilled),
 * depth-1 search over a value network, or that search exploiting the rival (Expert).
 */
export type BotEngine = 'persona' | 'policy' | 'search' | 'exploit'

export type WorkerRequest =
  | { type: 'init'; requestId: number; modelUrl: string; sha256: string }
  | { type: 'choose'; requestId: number; modelUrl: string; observation: number[]; legalRanks: Rank[] }
  | { type: 'analyze'; requestId: number; modelUrl: string; position: SearchPosition }

export type WorkerResponse =
  | { type: 'ready'; requestId: number }
  | { type: 'choice'; requestId: number; rank: Rank; engine: BotEngine; latencyMs: number }
  | { type: 'analysis'; requestId: number; analysis: PositionAnalysis }
  | { type: 'error'; requestId: number; message: string }

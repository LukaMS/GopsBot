import type { LadderTier, PrizeOrder, Rank, TieRule } from '../game/engine'
import type { PlayerBid } from '../game/habits'
import type { BidAnalysis, Evidence, PositionAnalysis } from './analysis'
import type { SearchPosition } from './search'

export interface ModelEntry {
  /** The manifest lists the ladder; Echo plays the Expert's file (see `modelFor` in `catalogue.ts`). */
  readonly difficulty: LadderTier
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
  /** Cards in the deals these tiers play: 13 when absent, or a quick game's 9 or 7 (plan 6.7). */
  readonly deckSize?: number
  /** The tie rule these tiers play (plan 6.7): `carry` when absent. */
  readonly ties?: TieRule
  /** Whether these tiers play open-hand games, with the prize order face up (plan 6.7): `hidden` when absent. */
  readonly prizeOrder?: PrizeOrder
  readonly models: readonly ModelEntry[]
}

/**
 * How the worker picked the bid: a persona (Beginner), sampling a policy head (Casual, Skilled),
 * depth-1 search over a value network, or that search exploiting the rival (Expert).
 */
export type BotEngine = 'persona' | 'policy' | 'search' | 'exploit' | 'adaptive'

/** Another way to play a tier file: 'adaptive' plays an Expert file as Echo (plan 6.5). */
export type EngineVariant = 'adaptive'

/** One round of a match as the bot saw it: its observation and its hand (`BotRound` in `engines.ts`, as plain arrays). */
export interface RoundMessage {
  readonly observation: number[]
  readonly legalRanks: Rank[]
}

/**
 * - `analyze`: best play in a position, for a hint.
 * - `review`: judge a bid that was made; `evidence` is what the rounds before said about the rival.
 * - `follow`: bring the playing engine up to date with the rounds of a resumed match.
 */
export type WorkerRequest =
  | { type: 'init'; requestId: number; modelUrl: string; sha256: string; variant?: EngineVariant; deckSize?: number; ties?: TieRule; prizeOrder?: PrizeOrder }
  | { type: 'choose'; requestId: number; modelUrl: string; observation: number[]; legalRanks: Rank[]; variant?: EngineVariant }
  | { type: 'analyze'; requestId: number; modelUrl: string; position: SearchPosition }
  | { type: 'review'; requestId: number; modelUrl: string; position: SearchPosition; bid: Rank; rivalBid: Rank; evidence?: Evidence }
  | { type: 'learn'; requestId: number; modelUrl: string; bids: PlayerBid[] }
  | { type: 'follow'; requestId: number; modelUrl: string; rounds: RoundMessage[]; variant?: EngineVariant }

export type WorkerResponse =
  | { type: 'ready'; requestId: number }
  | { type: 'choice'; requestId: number; rank: Rank; engine: BotEngine; latencyMs: number }
  | { type: 'analysis'; requestId: number; analysis: PositionAnalysis }
  | { type: 'reviewed'; requestId: number; analysis: BidAnalysis }
  | { type: 'learned'; requestId: number; bids: number }
  | { type: 'followed'; requestId: number }
  | { type: 'error'; requestId: number; message: string }

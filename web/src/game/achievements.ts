import { dailyStats, type DailyResult } from './daily'
import type { Difficulty } from './engine'
import { personaFor } from './personas'
import { outcomeOf, recordStats, TIERS } from './stats'
import type { MatchSummary } from './storage'

/** A match in the record counts as a win for these achievements. */
const isWin = (match: MatchSummary) => outcomeOf(match) === 'win'

export const BIG_POT = 20
export const WIN_STREAK_GOAL = 5
export const DAILY_STREAK_GOAL = 7
export const REGULAR_GOAL = 10

export const ACHIEVEMENT_IDS = [
  'first-win',
  'beat-beginner',
  'beat-casual',
  'beat-skilled',
  'beat-expert',
  'rival-sweep',
  'clean-sheet',
  'final-pot',
  'big-pot',
  'win-streak',
  'daily-streak',
  'regular',
] as const

export type AchievementId = (typeof ACHIEVEMENT_IDS)[number]

/** An achievement that has been earned, with the time it was first earned (ISO 8601). */
export interface AchievementUnlock {
  readonly id: AchievementId
  readonly earnedAt: string
}

/** Everything an achievement can be judged from. `today` is the local date key, for daily streaks. */
export interface AchievementInput {
  readonly matches: readonly MatchSummary[]
  readonly daily: readonly DailyResult[]
  readonly today: string
}

export interface AchievementStatus {
  readonly id: AchievementId
  readonly title: string
  readonly description: string
  readonly earned: boolean
  /** When it was first earned, or null if it is earned but the date was not saved. */
  readonly earnedAt: string | null
}

interface Definition {
  readonly id: AchievementId
  readonly title: string
  readonly description: string
  readonly earned: (input: AchievementInput) => boolean
}

function beatTier(id: AchievementId, tier: Difficulty): Definition {
  const persona = personaFor(tier)
  return {
    id,
    title: `Beat ${persona.name}`,
    description: `Win a match against ${persona.name}, the ${persona.tier} rival.`,
    earned: ({ matches }) => matches.some((match) => match.difficulty === tier && isWin(match)),
  }
}

/**
 * The achievements (plan 6.9). Clean sheet, final pot and big pot need round data, which only
 * matches recorded from this version on carry, so older matches can't earn them.
 */
const DEFINITIONS: readonly Definition[] = [
  { id: 'first-win', title: 'First win', description: 'Win a match.', earned: ({ matches }) => matches.some(isWin) },
  beatTier('beat-beginner', 'beginner'),
  beatTier('beat-casual', 'casual'),
  beatTier('beat-skilled', 'skilled'),
  beatTier('beat-expert', 'expert'),
  {
    id: 'rival-sweep',
    title: 'Beat every rival',
    description: 'Win a match against each of the four rivals.',
    earned: ({ matches }) => TIERS.every((tier) => matches.some((match) => match.difficulty === tier && isWin(match))),
  },
  {
    id: 'clean-sheet',
    title: 'Clean sheet',
    description: 'Win a match without a single tied round.',
    earned: ({ matches }) => matches.some((match) => isWin(match) && match.ties === 0),
  },
  {
    id: 'final-pot',
    title: 'Final pot',
    description: 'Win the pot in the last round.',
    earned: ({ matches }) => matches.some((match) => match.tookFinalPot === true),
  },
  {
    id: 'big-pot',
    title: 'Big pot',
    description: `Win a single pot worth ${BIG_POT} points or more.`,
    earned: ({ matches }) => matches.some((match) => typeof match.biggestPot === 'number' && match.biggestPot >= BIG_POT),
  },
  {
    id: 'win-streak',
    title: 'On a roll',
    description: `Win ${WIN_STREAK_GOAL} matches in a row.`,
    earned: ({ matches }) => recordStats(matches).bestWinStreak >= WIN_STREAK_GOAL,
  },
  {
    id: 'daily-streak',
    title: 'Daily habit',
    description: `Finish the Daily Deal ${DAILY_STREAK_GOAL} days in a row.`,
    earned: ({ daily, today }) => dailyStats(daily, today).bestStreak >= DAILY_STREAK_GOAL,
  },
  {
    id: 'regular',
    title: 'Regular',
    description: `Play ${REGULAR_GOAL} matches.`,
    earned: ({ matches }) => matches.length >= REGULAR_GOAL,
  },
]

/** The achievements the current record earns. Stored unlocks are added on top by the caller. */
export function earnedAchievementIds(input: AchievementInput): Set<AchievementId> {
  return new Set(DEFINITIONS.filter((definition) => definition.earned(input)).map((definition) => definition.id))
}

/**
 * Adds the achievements the record now earns to the saved unlocks. An unlock keeps its first date,
 * and it is never removed, so an achievement survives its match falling off the saved history.
 */
export function unlockAchievements(stored: readonly AchievementUnlock[], input: AchievementInput, earnedAt: string): readonly AchievementUnlock[] {
  const known = new Set(stored.map((unlock) => unlock.id))
  const earned = earnedAchievementIds(input)
  const added = DEFINITIONS.filter((definition) => earned.has(definition.id) && !known.has(definition.id))
    .map((definition) => ({ id: definition.id, earnedAt }))
  return [...stored, ...added]
}

/**
 * The achievements one save just earned (plan 6.10): unlocked by the save and not already earned by
 * the record before it. The second check keeps out badges backfilled on the first save after an
 * update, which the earlier record had already earned.
 */
export function justUnlocked(
  before: { readonly achievements: readonly AchievementUnlock[]; readonly input: AchievementInput },
  after: readonly AchievementUnlock[],
): AchievementStatus[] {
  const known = new Set(before.achievements.map((unlock) => unlock.id))
  const earnedBefore = earnedAchievementIds(before.input)
  return DEFINITIONS.flatMap((definition) => {
    const unlock = after.find((item) => item.id === definition.id)
    if (!unlock || known.has(definition.id) || earnedBefore.has(definition.id)) return []
    return [{ id: definition.id, title: definition.title, description: definition.description, earned: true, earnedAt: unlock.earnedAt }]
  })
}

/** Every achievement, in display order, with whether it is earned. */
export function achievementStatus(input: AchievementInput & { readonly achievements: readonly AchievementUnlock[] }): AchievementStatus[] {
  const earned = earnedAchievementIds(input)
  return DEFINITIONS.map((definition) => {
    const unlock = input.achievements.find((item) => item.id === definition.id)
    return {
      id: definition.id,
      title: definition.title,
      description: definition.description,
      earned: unlock !== undefined || earned.has(definition.id),
      earnedAt: unlock?.earnedAt ?? null,
    }
  })
}

export function isAchievementId(value: unknown): value is AchievementId {
  return typeof value === 'string' && (ACHIEVEMENT_IDS as readonly string[]).includes(value)
}

export function isAchievementUnlock(value: unknown): value is AchievementUnlock {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<AchievementUnlock>
  return isAchievementId(item.id) && typeof item.earnedAt === 'string'
}

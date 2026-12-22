import { useRef, useState } from 'react'
import type { RoundResult } from '../game/engine'
import type { RevealSpeed, Settings } from '../game/storage'
import { usePrefersReducedMotion } from './motion'
import { playSound, type SoundName } from './sound'

/**
 * A round resolves in two beats: both bids flip face up over the prize (``flip``), then the
 * pot goes to the winner or carries forward (``settle``). The next prize is dealt afterwards.
 */
export interface Reveal {
  readonly result: RoundResult
  readonly stage: 'flip' | 'settle'
}

const FLIP_MS = 750
const SETTLE_MS = 1050
// When each sound lands, in seconds at normal speed, matched to styles.css: the bids turn face up
// at 70% of their 0.62 s flip, the pot sweep starts after 0.4 s, and the carry pulse after 0.2 s.
const FLIP_SOUND_S = 0.43
const SWEEP_SOUND_S = 0.4
const CARRY_SOUND_S = 0.2

/** Reveal timing and CSS animation durations are both scaled by the player's speed setting. */
export const REVEAL_SCALE: Record<RevealSpeed, number> = { relaxed: 1.4, normal: 1, fast: 0.5 }

/** The table's one reveal sequence, for a bot's match and a friend's alike (plan 7.2), and its sounds. */
export function useReveal(settings: Settings) {
  const [reveal, setReveal] = useState<Reveal | null>(null)
  const reducedMotion = usePrefersReducedMotion()
  /** Bumped by every reveal and every cancel, so a stale one stops at its next beat. */
  const runRef = useRef(0)
  const skipRef = useRef<(() => void) | null>(null)

  /** Play a table sound if the player turned sounds on; delays follow the animations they accompany. */
  function sound(name: SoundName, delaySeconds = 0) {
    if (settings.soundEffects) playSound(name, reducedMotion ? 0 : delaySeconds)
  }

  /** Wait for a beat; the player can cut it short by tapping the table. */
  function beat(milliseconds: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        if (skipRef.current === finish) skipRef.current = null
        resolve()
      }
      const timer = setTimeout(finish, milliseconds)
      skipRef.current = finish
    })
  }

  function skip() {
    skipRef.current?.()
  }

  function cancel() {
    runRef.current += 1
    skipRef.current?.()
    setReveal(null)
  }

  /** Shows a finished round. Resolves to `false` if it was cancelled on the way. */
  async function play(result: RoundResult): Promise<boolean> {
    const run = (runRef.current += 1)
    const scale = REVEAL_SCALE[settings.revealSpeed]
    setReveal({ result, stage: 'flip' })
    sound('flip', FLIP_SOUND_S * scale)
    await beat(FLIP_MS * scale)
    if (runRef.current !== run) return false
    setReveal({ result, stage: 'settle' })
    if (result.winner === 'tie') sound('carry', CARRY_SOUND_S * scale)
    else sound(result.winner === 'human' ? 'win' : 'lose', SWEEP_SOUND_S * scale)
    await beat(SETTLE_MS * scale)
    if (runRef.current !== run) return false
    setReveal(null)
    return true
  }

  return { reveal, play, skip, cancel, sound }
}

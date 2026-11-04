import { useEffect, useRef, useState } from 'react'

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

function reducedMotionQuery(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(REDUCED_MOTION) : null
}

/** Whether the player asked the OS for reduced motion; follows changes live. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => reducedMotionQuery()?.matches ?? false)
  useEffect(() => {
    const query = reducedMotionQuery()
    if (!query) return
    const update = () => setReduced(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return reduced
}

/**
 * A number that counts up (or down) to ``value`` while ``animate`` is on, starting from the
 * value it last settled on. With ``animate`` off it is always exactly ``value``, so skipping a
 * reveal or turning on reduced motion snaps it straight to the result.
 */
export function useTicker(value: number, animate: boolean, durationMs: number, delayMs = 0): number {
  const [shown, setShown] = useState(value)
  const settled = useRef(value)
  useEffect(() => {
    const from = settled.current
    settled.current = value
    if (!animate) return
    let frame = 0
    const start = performance.now() + delayMs
    const step = (now: number) => {
      const progress = durationMs > 0 ? Math.min(1, Math.max(0, (now - start) / durationMs)) : 1
      setShown(Math.round(from + (value - from) * (1 - (1 - progress) ** 3)))
      if (progress < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value, animate, durationMs, delayMs])
  return animate ? shown : value
}

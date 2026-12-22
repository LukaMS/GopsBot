import { useEffect, useState } from 'react'

/** Whether `ms` have passed since `since`, a time from `Date.now()`; never while that is `null`. */
export function useElapsed(since: number | null, ms: number): boolean {
  /** The start whose time is up, so that a new start begins again at once. */
  const [over, setOver] = useState<number | null>(null)
  useEffect(() => {
    if (since === null) return
    const timer = setTimeout(() => setOver(since), Math.max(0, since + ms - Date.now()))
    return () => clearTimeout(timer)
  }, [since, ms])
  return since !== null && over === since
}

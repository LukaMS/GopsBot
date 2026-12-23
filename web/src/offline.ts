/**
 * The service worker (`vite-plugin-offline.ts`) keeps a copy of the app for offline play. A new
 * version is downloaded in the background and waits: the page keeps the version it started with
 * until the player reloads through the notice, or closes every tab of the game.
 */
const CHECK_EVERY_MS = 60 * 60_000

let waiting: ServiceWorker | null = null
const listeners = new Set<() => void>()

function announce(worker: ServiceWorker) {
  waiting = worker
  for (const listener of listeners) listener()
}

/** For `useSyncExternalStore`: whether a new version is waiting. */
export const updateReady = () => waiting !== null
export function onUpdateReady(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Hands over to the new version, and reloads once it is in charge. */
export function applyUpdate() {
  if (waiting?.state !== 'installed') {
    // Another tab has handed over already.
    window.location.reload()
    return
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true })
  waiting.postMessage('activate')
}

async function register() {
  const registration = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
  // Without a controller this is the first visit, and the worker being installed is this very version.
  if (registration.waiting && navigator.serviceWorker.controller) announce(registration.waiting)
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) announce(worker)
    })
  })
  // An installed app can stay open for weeks, so look again when the player comes back to it.
  let checked = Date.now()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - checked < CHECK_EVERY_MS) return
    checked = Date.now()
    registration.update().catch(() => undefined)
  })
}

/** Production only: the dev server serves unhashed modules that must never be cached. */
export function keepOfflineCopy() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    // Offline play is optional; the game works the same without it.
    register().catch(() => undefined)
  })
}

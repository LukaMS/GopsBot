/// <reference types="vite/client" />

/** The version in package.json, filled in by vite.config.ts. */
declare const __APP_VERSION__: string

interface ImportMetaEnv {
  /** The online relay's address (plan P7.3), for example `https://gops-relay.<account>.workers.dev`. Unset: no online play. */
  readonly VITE_RELAY_URL?: string
}

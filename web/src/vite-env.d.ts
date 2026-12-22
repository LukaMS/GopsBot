/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The online relay's address (plan P7.3), for example `https://gops-relay.<account>.workers.dev`. Unset: no online play. */
  readonly VITE_RELAY_URL?: string
}

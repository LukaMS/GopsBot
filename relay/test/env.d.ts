declare namespace Cloudflare {
  interface Env {
    readonly ROOMS: DurableObjectNamespace<import('../src/room').Room>
    readonly ALLOWED_ORIGINS: string
  }
  interface GlobalProps {
    readonly mainModule: typeof import('../src/index')
  }
}

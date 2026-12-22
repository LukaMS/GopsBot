import { SUBPROTOCOL } from './frames'
import { Room, type Env } from './room'

export { Room }

const ROOM_PATH = /^\/room\/([A-Z0-9]{4,12})$/
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]']

/** Only the game's own pages may open rooms. This stops other sites, not a determined program. */
function originAllowed(origin: string | null, allowed: string): boolean {
  if (!origin || !URL.canParse(origin)) return false
  return allowed.split(/\s+/).includes(origin) || LOCAL_HOSTS.includes(new URL(origin).hostname)
}

const refuse = (status: number, text: string) => new Response(`${text}\n`, { status })

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/') return new Response('The GOPS relay is running.\n')
    const code = ROOM_PATH.exec(url.pathname)?.[1]
    if (!code) return refuse(404, 'Not found')
    if (!originAllowed(request.headers.get('Origin'), env.ALLOWED_ORIGINS)) return refuse(403, 'This site may not use the relay')
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return refuse(426, 'Expected a WebSocket')

    const [protocol, token = ''] = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((part) => part.trim())
    const since = url.searchParams.get('since') ?? '0'
    const open = url.searchParams.get('open')
    if (protocol !== SUBPROTOCOL || !TOKEN.test(token) || !/^\d{1,6}$/.test(since) || (open !== null && open !== 'create' && open !== 'join')) {
      return refuse(400, 'Bad request')
    }
    return env.ROOMS.getByName(code).fetch(request)
  },
} satisfies ExportedHandler<Env>

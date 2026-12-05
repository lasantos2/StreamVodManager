/**
 * A small local HTTP endpoint for the Meta (Instagram) integration.
 *
 * One port, one tunnel, two jobs:
 *   GET  /webhook   – Meta's webhook verification (echo hub.challenge) and POST events
 *   GET  /callback  – the OAuth redirect for Instagram login
 *   GET  /          – health text
 *
 * Electron-free so `scripts/e2e-publish.mts` can start it and hit it for real.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type CallbackPlatform = 'youtube' | 'tiktok' | 'instagram'

const CALLBACK_PLATFORMS: CallbackPlatform[] = ['youtube', 'tiktok', 'instagram']

export interface EndpointEvent {
  topic: string
  body: unknown
}

export interface LocalEndpointOptions {
  port: number
  host?: string
  verifyToken: string
  /** Called with the platform and the full redirect URL when a provider sends the user back. */
  onOAuthCallback?: (platform: CallbackPlatform, url: string) => void
  onEvent?: (event: EndpointEvent) => void
  /** App secret used to check X-Hub-Signature-256 on POSTs (skipped when empty). */
  getAppSecret?: () => string | undefined
  log?: (message: string) => void
}

/** Decision for Meta's `hub.challenge` handshake. Pure so it can be unit tested. */
export function webhookVerification(params: URLSearchParams, verifyToken: string): { status: number; body: string } {
  const mode = params.get('hub.mode') ?? ''
  const token = params.get('hub.verify_token') ?? ''
  const challenge = params.get('hub.challenge') ?? ''
  if (mode !== 'subscribe') return { status: 400, body: 'expected hub.mode=subscribe' }
  if (!verifyToken || token !== verifyToken) return { status: 403, body: 'verify token mismatch' }
  if (!challenge) return { status: 400, body: 'missing hub.challenge' }
  return { status: 200, body: challenge }
}

/** `sha256=<hex>` check of an X-Hub-Signature-256 header. */
export function verifySignature(rawBody: string, header: string | undefined, appSecret: string): boolean {
  if (!appSecret) return true // nothing to check against
  if (!header || !header.startsWith('sha256=')) return false
  const expected = createHash('sha256').update(rawBody).digest()
  const provided = Buffer.from(header.slice(7), 'hex')
  if (provided.length !== expected.length) return false
  return timingSafeEqual(provided, expected)
}

function send(res: ServerResponse, status: number, body: string, contentType = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body), Connection: 'close' })
  res.end(body)
}

function page(res: ServerResponse, status: number, title: string, message: string): void {
  send(
    res,
    status,
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>` +
      `<body style="font-family:system-ui,Segoe UI,sans-serif;background:#0b0d12;color:#e8eaf0;display:grid;place-items:center;height:100vh;margin:0">` +
      `<div style="text-align:center;max-width:460px;padding:24px"><h1 style="font-size:19px;margin:0 0 8px">${title}</h1>` +
      `<p style="color:#8b93a8;margin:0;line-height:1.55">${message}</p></div></body></html>`,
    'text/html; charset=utf-8'
  )
}

export class LocalEndpointServer {
  /** IPv4 and IPv6 loopback, so http://localhost:<port>/ also reaches us. */
  private servers: Server[] = []
  private readonly options: LocalEndpointOptions
  port = 0

  constructor(options: LocalEndpointOptions) {
    this.options = options
  }

  get running(): boolean {
    return this.servers.length > 0
  }

  async start(): Promise<number> {
    if (this.servers.length > 0) return this.port
    // Bind both loopback families so http://localhost:<port>/ works too.
    const hosts = this.options.host ? [this.options.host] : ['127.0.0.1', '::1']
    for (const host of hosts) {
      const server = createServer((req, res) => this.handle(req, res))
      const port = this.servers.length === 0 ? this.options.port : this.port || this.options.port
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: Error): void => reject(error)
          server.once('error', onError)
          server.listen(port, host, () => {
            server.removeListener('error', onError)
            resolve()
          })
        })
      } catch {
        continue
      }
      this.servers.push(server)
      if (this.port === 0) this.port = (server.address() as AddressInfo).port
    }
    if (this.servers.length === 0) throw new Error('could not listen on 127.0.0.1')
    this.options.log?.(`endpoint listening on 127.0.0.1:${this.port}`)
    return this.port
  }

  stop(): void {
    const servers = this.servers
    this.servers = []
    for (const server of servers) {
      server.closeAllConnections?.()
      server.close()
    }
    if (servers.length > 0) this.options.log?.('endpoint stopped')
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port || 80}`)
    const path = url.pathname.replace(/\/+$/, '') || '/'

    if (path === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      send(res, 200, 'Stream VOD Manager endpoint is running')
      return
    }

    if (path === '/webhook') {
      if (req.method === 'GET') {
        const result = webhookVerification(url.searchParams, this.options.verifyToken)
        this.options.log?.(`webhook verification → ${result.status}`)
        send(res, result.status, result.body)
        return
      }
      if (req.method === 'POST') {
        this.handleEvent(req, res)
        return
      }
      send(res, 405, 'method not allowed')
      return
    }

    if ((path === '/callback' || path.startsWith('/callback/')) && req.method === 'GET') {
      const handler = this.options.onOAuthCallback
      if (!handler) {
        send(res, 404, 'no OAuth handler configured')
        return
      }
      // /callback (Instagram, the path Meta knows) and /callback/<platform>.
      const requested = path === '/callback' ? 'instagram' : path.slice('/callback/'.length).toLowerCase()
      const platform = CALLBACK_PLATFORMS.find((candidate) => candidate === requested)
      if (!platform) {
        page(res, 404, 'Unknown callback', `There is no OAuth flow for “${requested}”. Use /callback, /callback/tiktok or /callback/youtube.`)
        return
      }
      this.options.log?.(`oauth callback received (${platform})`)
      handler(platform, url.toString())
      page(res, 200, 'Sign-in received', 'You can close this tab and go back to Stream VOD Manager.')
      return
    }

    send(res, 404, 'not found')
  }

  private handleEvent(req: IncomingMessage, res: ServerResponse): void {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      raw += chunk
      if (raw.length > 1_000_000) req.destroy()
    })
    req.on('end', () => {
      const secret = this.options.getAppSecret?.() ?? ''
      if (!verifySignature(raw, req.headers['x-hub-signature-256'] as string | undefined, secret)) {
        this.options.log?.('webhook POST rejected: bad signature')
        send(res, 403, 'invalid signature')
        return
      }
      let body: unknown = raw
      try {
        body = JSON.parse(raw)
      } catch {
        /* keep the raw string */
      }
      const topic = (body as { object?: string } | null)?.object ?? 'unknown'
      this.options.onEvent?.({ topic, body })
      this.options.log?.(`webhook event received (${topic})`)
      send(res, 200, '{"success":true}', 'application/json')
    })
  }
}

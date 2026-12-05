/**
 * OAuth helpers for the social platforms: PKCE, authorize URLs, redirect parsing
 * and a loopback listener that catches the `code=` callback. Electron-free.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export function base64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** RFC 7636 S256 pair. */
export function pkceChallenge(verifier: string): string {
  return base64Url(createHash('sha256').update(verifier).digest())
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(48))
  return { verifier, challenge: pkceChallenge(verifier) }
}

export function randomState(): string {
  return base64Url(randomBytes(24))
}

/** Custom protocol the app registers so a hosted callback page can hand back the code. */
export const OAUTH_PROTOCOL = 'streamvodmanager'

export interface DeepLinkResult {
  platform?: 'youtube' | 'tiktok' | 'instagram'
  code?: string
  state?: string
  error?: string
  errorDescription?: string
}

/**
 * Parses `streamvodmanager://oauth/instagram?code=…&state=…` (and the other
 * shapes a redirect page might produce). Returns null for other URLs.
 */
export function parseOAuthDeepLink(rawUrl: string): DeepLinkResult | null {
  const text = (rawUrl ?? '').trim()
  if (!text.toLowerCase().startsWith(`${OAUTH_PROTOCOL}://`)) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  const known = ['youtube', 'tiktok', 'instagram'] as const
  const candidates = [url.searchParams.get('platform') ?? '', url.hostname, ...url.pathname.split('/').filter(Boolean)]
  const platform = candidates
    .map((candidate) => candidate.toLowerCase())
    .find((candidate): candidate is (typeof known)[number] => (known as readonly string[]).includes(candidate))
  return {
    platform,
    code: url.searchParams.get('code') ?? undefined,
    state: url.searchParams.get('state') ?? undefined,
    error: url.searchParams.get('error') ?? undefined,
    errorDescription: url.searchParams.get('error_description') ?? undefined
  }
}

export function buildAuthorizeUrl(base: string, params: Record<string, string | undefined>): string {
  const url = new URL(base)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, value)
  }
  return url.toString()
}

export interface RedirectPayload {
  code?: string
  state?: string
  error?: string
  errorDescription?: string
}

/**
 * Accepts a full redirect URL, a bare query string, or just the pasted code —
 * the browser may have failed to load the callback page but kept the URL.
 */
export function parseRedirectInput(input: string): RedirectPayload {
  const text = (input ?? '').trim()
  if (!text) return {}
  if (!text.includes('=') && !text.includes('?') && !text.includes('://')) return { code: text }

  let url: URL | null = null
  try {
    url = new URL(text)
  } catch {
    try {
      url = new URL(text.startsWith('?') ? `http://127.0.0.1/callback${text}` : `http://127.0.0.1/callback?${text}`)
    } catch {
      url = null
    }
  }
  if (!url) return {}

  const params = url.searchParams
  const hash = url.hash.startsWith('#') ? new URLSearchParams(url.hash.slice(1)) : null
  const pick = (key: string): string | undefined => params.get(key) ?? hash?.get(key) ?? undefined
  return {
    code: pick('code'),
    state: pick('state'),
    error: pick('error'),
    errorDescription: pick('error_description')
  }
}

const PAGE_STYLE =
  'font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#0b0d12;color:#e8eaf0;display:grid;place-items:center;height:100vh;margin:0'

function page(res: ServerResponse, status: number, heading: string, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
  res.end(
    `<!doctype html><html><head><meta charset="utf-8"><title>${heading}</title></head>` +
      `<body style="${PAGE_STYLE}"><div style="text-align:center;max-width:420px;padding:24px">` +
      `<h1 style="font-size:20px;margin:0 0 8px">${heading}</h1>` +
      `<p style="color:#8b93a8;margin:0;line-height:1.5">${body}</p></div></body></html>`
  )
}

export interface LoopbackOptions {
  /** Preferred port; falls back to a random free port when 0 is passed. */
  port: number
  path?: string
  timeoutMs?: number
}

/**
 * Local HTTP listener that receives the OAuth redirect on 127.0.0.1.
 * A manual `submit()` covers the cases where the browser cannot reach the port.
 */
export class LoopbackListener {
  /** Both loopback families, so http://localhost:<port> works as well as 127.0.0.1. */
  private servers: Server[] = []
  private expectedState = ''
  private settle: { resolve: (value: { code: string; state: string }) => void; reject: (error: Error) => void } | null = null
  private timer: NodeJS.Timeout | null = null
  private readonly options: LoopbackOptions
  port = 0
  readonly redirectPath: string

  constructor(options: LoopbackOptions) {
    this.options = options
    this.redirectPath = options.path ?? '/callback'
  }

  /** Starts listening on IPv4 and IPv6 loopback and returns the bound port. */
  async start(): Promise<number> {
    let bound = 0
    for (const host of ['127.0.0.1', '::1']) {
      const server = createServer((req, res) => this.handle(req, res))
      const port = bound === 0 ? this.options.port : this.port || this.options.port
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
        // IPv6 loopback is optional; the IPv4 listener is the one that matters.
        continue
      }
      this.servers.push(server)
      if (bound === 0) this.port = (server.address() as AddressInfo).port
      bound += 1
    }
    if (bound === 0) throw new Error('could not listen on 127.0.0.1')
    return this.port
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port || 80}`)
    if (url.pathname !== this.redirectPath && url.pathname !== `${this.redirectPath}/`) {
      page(res, 404, 'Not found', 'This is only the OAuth callback for Stream VOD Manager.')
      return
    }
    const payload: RedirectPayload = {
      code: url.searchParams.get('code') ?? undefined,
      state: url.searchParams.get('state') ?? undefined,
      error: url.searchParams.get('error') ?? undefined,
      errorDescription: url.searchParams.get('error_description') ?? undefined
    }
    const result = this.accept(payload)
    if (result.ok) page(res, 200, 'Connected', 'You can close this tab and go back to Stream VOD Manager.')
    else page(res, 400, 'Could not connect', result.message)
    // Close once the browser has the page; closing earlier truncates the response.
    res.on('close', () => this.close())
  }

  private accept(payload: RedirectPayload): { ok: boolean; message: string } {
    if (payload.error) {
      const message = payload.errorDescription ? `${payload.error}: ${payload.errorDescription}` : payload.error
      this.fail(new Error(`Authorisation was refused by the platform (${message}).`))
      return { ok: false, message }
    }
    if (!payload.code) return { ok: false, message: 'The redirect did not contain a code.' }
    if (this.expectedState && payload.state && payload.state !== this.expectedState) {
      this.fail(new Error('The redirect did not match this login attempt (state mismatch). Please start again.'))
      return { ok: false, message: 'State mismatch — start the connection again from the app.' }
    }
    this.finish({ code: payload.code, state: payload.state ?? '' })
    return { ok: true, message: '' }
  }

  /** Waits for the browser redirect or a manual submission. */
  waitForCode(expectedState: string, timeoutMs = this.options.timeoutMs ?? 5 * 60_000): Promise<{ code: string; state: string }> {
    this.expectedState = expectedState
    return new Promise((resolve, reject) => {
      this.settle = { resolve, reject }
      this.timer = setTimeout(() => {
        this.fail(new Error('The login timed out. Start the connection again.'))
        this.close()
      }, timeoutMs)
      this.timer.unref?.()
    })
  }

  /** Manual fallback: the user pastes the redirect URL or code. */
  submit(input: string): { ok: boolean; message: string } {
    const payload = parseRedirectInput(input)
    if (!payload.code && !payload.error) {
      return { ok: false, message: 'That does not look like the redirect URL or an authorisation code.' }
    }
    const result = this.accept(payload)
    // There is no HTTP response to flush here, so the listener can stop now.
    if (result.ok) this.close()
    return result
  }

  private finish(value: { code: string; state: string }): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const settle = this.settle
    this.settle = null
    settle?.resolve(value)
  }

  private fail(error: Error): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const settle = this.settle
    this.settle = null
    settle?.reject(error)
  }

  cancel(reason = 'Cancelled'): void {
    this.fail(new Error(reason))
    this.close()
  }

  close(): void {
    const servers = this.servers
    this.servers = []
    for (const server of servers) {
      server.closeAllConnections?.()
      server.close()
    }
  }
}

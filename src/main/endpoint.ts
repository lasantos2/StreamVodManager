/**
 * Runs the optional local endpoint that Meta can reach through a tunnel:
 * the Instagram OAuth redirect (/callback) and webhook verification (/webhook).
 */
import type { EndpointStatus, SocialPlatform } from '@shared/types'
import { LocalEndpointServer } from '@core/publish/webhooks.mts'
import type { AccountsLike } from './publish/accounts'
import type { Store } from './store'

export const ENDPOINT_PORT = 51236

export interface EndpointDeps {
  store: Store
  accounts: AccountsLike
  toast: (kind: 'info' | 'success' | 'error', message: string) => void
}

export class EndpointService {
  private server: LocalEndpointServer | null = null
  private error: string | undefined

  constructor(private deps: EndpointDeps) {}

  private urls(): Pick<EndpointStatus, 'oauthUrl' | 'webhookUrl'> {
    const base = (this.deps.store.settings.publicBaseUrl ?? '').trim().replace(/\/+$/, '')
    if (!base) return {}
    return { oauthUrl: `${base}/callback`, webhookUrl: `${base}/webhook` }
  }

  status(): EndpointStatus {
    return {
      running: Boolean(this.server?.running),
      port: this.server?.port || ENDPOINT_PORT,
      publicBaseUrl: this.deps.store.settings.publicBaseUrl,
      verifyToken: this.deps.store.settings.webhookVerifyToken,
      error: this.error,
      ...this.urls()
    }
  }

  /** Starts (or restarts) the endpoint with the current settings. */
  async start(): Promise<EndpointStatus> {
    this.stop()
    this.error = undefined
    const settings = this.deps.store.settings
    const verifyToken = settings.webhookVerifyToken || randomToken()
    if (!settings.webhookVerifyToken) {
      await this.deps.store.saveSettings({ webhookVerifyToken: verifyToken })
    }
    const server = new LocalEndpointServer({
      port: ENDPOINT_PORT,
      verifyToken,
      log: (message) => console.log(`[endpoint] ${message}`),
      getAppSecret: () => {
        // Only the Instagram app secret is stored here; webhooks belong to Meta.
        const candidates = ['instagram'] as SocialPlatform[]
        for (const platform of candidates) {
          const credentials = this.deps.accounts.credentials(platform)
          if (credentials?.clientSecret) return credentials.clientSecret
        }
        return undefined
      },
      onOAuthCallback: (platform, url) => {
        // The account manager reports success/failure through the accounts event.
        void this.deps.accounts.submitRedirect(platform, url).catch(() => undefined)
      },
      onEvent: (event) => {
        this.deps.toast('info', `Meta webhook received (${event.topic})`)
      }
    })
    try {
      await server.start()
      this.server = server
      await this.deps.store.saveSettings({ localEndpointEnabled: true })
      this.deps.toast('success', `Endpoint listening on 127.0.0.1:${server.port}`)
    } catch (err) {
      this.error = describe(err)
      this.deps.toast('error', `Could not start the endpoint: ${this.error}`)
    }
    return this.status()
  }

  stop(): void {
    this.server?.stop()
    this.server = null
  }

  async stopAndRemember(): Promise<EndpointStatus> {
    this.stop()
    this.error = undefined
    await this.deps.store.saveSettings({ localEndpointEnabled: false })
    return this.status()
  }
}

function randomToken(): string {
  const bytes = new Uint8Array(18)
  globalThis.crypto.getRandomValues(bytes)
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/EADDRINUSE/i.test(message)) {
    return `port ${ENDPOINT_PORT} is already in use — close the other app using it (or the Instagram login in progress) and try again.`
  }
  return message
}

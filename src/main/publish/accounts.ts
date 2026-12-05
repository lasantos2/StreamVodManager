/**
 * Account manager for the publishing platforms: encrypted credential/token
 * storage, the OAuth round-trip (browser + loopback listener + paste fallback),
 * token refresh and profile lookups.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { safeStorage } from 'electron'
import type { AccountState, ConnectStart, SocialPlatform } from '@shared/types'
import { LoopbackListener, createPkce, parseRedirectInput, randomState } from '@core/publish/oauth.mts'
import { credentialIssues } from '@core/publish/credentials.mts'
import type { Credentials, PlatformAdapter, Profile, TokenSet } from './adapters'

export interface StoredAccount {
  credentials: Credentials
  token?: TokenSet
  profile?: Profile
}

type AccountsFile = Partial<Record<SocialPlatform, StoredAccount>>

export interface AccountsLike {
  list(): AccountState[]
  credentials(platform: SocialPlatform): Credentials | undefined
  saveCredentials(
    platform: SocialPlatform,
    input: { clientId: string; clientSecret?: string; configId?: string; loginMode?: 'instagram' | 'facebook' }
  ): Promise<AccountState[]>
  connect(platform: SocialPlatform): Promise<ConnectStart>
  submitRedirect(platform: SocialPlatform, input: string): Promise<AccountState[]>
  cancelConnect(platform: SocialPlatform): Promise<void>
  disconnect(platform: SocialPlatform): Promise<AccountState[]>
  test(platform: SocialPlatform): Promise<AccountState[]>
  accessToken(platform: SocialPlatform): Promise<{ creds: Credentials; token: TokenSet }>
  adapter(platform: SocialPlatform): PlatformAdapter
}

export interface AccountsOptions {
  openExternal: (url: string) => void
  onChange: (accounts: AccountState[]) => void
  onResult?: (platform: SocialPlatform, state: AccountState) => void
  /** Optional per-platform redirect URI override from Settings ('' = built-in loopback). */
  resolveRedirect?: (platform: SocialPlatform) => string
}

interface PendingSession {
  listener: LoopbackListener | null
  state: string
  verifier?: string
  redirectUri: string
}

const PLATFORMS: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']

export class AccountsManager implements AccountsLike {
  private data: AccountsFile = {}
  private errors: Partial<Record<SocialPlatform, string>> = {}
  private sessions = new Map<SocialPlatform, PendingSession>()

  constructor(
    private filePath: string,
    private adapters: Record<SocialPlatform, PlatformAdapter>,
    private options: AccountsOptions
  ) {}

  adapter(platform: SocialPlatform): PlatformAdapter {
    return this.adapters[platform]
  }

  async init(): Promise<void> {
    this.data = await this.readFile()
    this.emit()
    // Validate tokens in the background so the app starts instantly.
    void this.refreshProfiles()
  }

  private async refreshProfiles(): Promise<void> {
    for (const platform of PLATFORMS) {
      const account = this.data[platform]
      if (!account?.token) continue
      try {
        const { token } = await this.accessToken(platform)
        const profile = await this.adapters[platform].profile(account.credentials, token)
        account.profile = profile
        this.errors[platform] = undefined
        await this.persist()
      } catch (err) {
        this.errors[platform] = message(err)
      }
      this.emit()
    }
  }

  list(): AccountState[] {
    return PLATFORMS.map((platform) => this.stateFor(platform))
  }

  private stateFor(platform: SocialPlatform): AccountState {
    const adapter = this.adapters[platform]
    const account = this.data[platform]
    const token = account?.token
    return {
      platform,
      configured: Boolean(account?.credentials.clientId),
      connected: Boolean(token?.accessToken),
      clientId: account?.credentials.clientId,
      hasSecret: Boolean(account?.credentials.clientSecret),
      loginMode: account?.credentials.loginMode,
      configId: account?.credentials.configId,
      displayName: account?.profile?.name,
      accountId: account?.profile?.id ?? token?.accountId,
      avatarUrl: account?.profile?.avatarUrl,
      expiresAt: token?.expiresAt,
      note: adapter.note,
      error: this.errors[platform]
    }
  }

  credentials(platform: SocialPlatform): Credentials | undefined {
    return this.data[platform]?.credentials
  }

  async saveCredentials(
    platform: SocialPlatform,
    input: { clientId: string; clientSecret?: string; configId?: string; loginMode?: 'instagram' | 'facebook' }
  ): Promise<AccountState[]> {
    const existing = this.data[platform]
    const credentials: Credentials = {
      clientId: input.clientId.trim(),
      clientSecret: input.clientSecret === undefined ? existing?.credentials.clientSecret : input.clientSecret.trim() || undefined,
      configId: input.configId === undefined ? existing?.credentials.configId : input.configId.trim() || undefined,
      loginMode: input.loginMode ?? existing?.credentials.loginMode
    }
    // Catch the classic mistakes before they cost a round trip to the provider.
    const issues = credentialIssues(platform, {
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret ?? '',
      configId: credentials.configId,
      loginMode: credentials.loginMode
    })
    if (issues.length > 0) throw new Error(issues[0])
    if (!credentials.clientId) {
      delete this.data[platform]
    } else {
      this.data[platform] = { credentials, token: existing?.token, profile: existing?.profile }
    }
    this.errors[platform] = undefined
    await this.persist()
    this.emit()
    return this.list()
  }

  /** Starts the browser flow and keeps waiting for the callback in the background. */
  async connect(platform: SocialPlatform): Promise<ConnectStart> {
    const adapter = this.adapters[platform]
    const creds = this.data[platform]?.credentials
    if (!creds?.clientId) throw new Error(`Add your ${adapter.label} app credentials in Settings first.`)
    if (!creds.clientSecret) throw new Error(`${adapter.label} also needs the app secret from the same developer page.`)
    const issues = credentialIssues(platform, {
      clientId: creds.clientId,
      clientSecret: creds.clientSecret,
      configId: creds.configId,
      loginMode: creds.loginMode
    })
    if (issues.length > 0) throw new Error(issues[0])
    if (this.sessions.has(platform)) this.sessions.get(platform)?.listener?.cancel('Superseded by a new attempt')

    const state = randomState()
    const pkce = adapter.usesPkce ? createPkce() : undefined

    let listener: LoopbackListener | null = new LoopbackListener({ port: adapter.port })
    let port = adapter.port
    let listening = false
    try {
      port = await listener.start()
      listening = true
    } catch {
      listener = null
      if (adapter.allowAnyPort) {
        const fallback = new LoopbackListener({ port: 0 })
        try {
          port = await fallback.start()
          listener = fallback
          listening = true
        } catch {
          listener = null
        }
      }
    }

    // An override (a tunnel pointed at this port, or a hosted callback page) replaces the loopback URI.
    const override = (this.options.resolveRedirect?.(platform) ?? '').trim()
    const redirectUri = override || `http://127.0.0.1:${port}/callback`
    const authUrl = adapter.authorize(creds, redirectUri, state, pkce?.challenge)
    const session: PendingSession = { listener, state, verifier: pkce?.verifier, redirectUri }
    this.sessions.set(platform, session)
    this.errors[platform] = undefined
    this.emit()

    if (!listener) {
      // Nothing is listening; the user has to paste the redirect URL back here.
    } else {
      void this.finishConnect(platform, session)
    }
    this.options.openExternal(authUrl)
    return { platform, authUrl, redirectUri, port, listening }
  }

  /** Called by the renderer with the redirect URL the browser landed on. */
  async submitRedirect(platform: SocialPlatform, input: string): Promise<AccountState[]> {
    const session = this.sessions.get(platform)
    if (!session) throw new Error('Start the connection first, then paste the redirect URL.')
    if (!session.listener) {
      // No listener: parse, check the state we issued, and exchange directly.
      const parsed = parseRedirectInput(input)
      if (parsed.error) throw new Error(parsed.errorDescription ?? parsed.error)
      if (!parsed.code) throw new Error('That does not look like the redirect URL or an authorisation code.')
      if (session.state && parsed.state && parsed.state !== session.state) {
        throw new Error('The redirect does not belong to this login attempt (state mismatch). Start again.')
      }
      void this.exchangeAndStore(platform, session, parsed.code)
      return this.list()
    }
    const result = session.listener.submit(input)
    if (!result.ok) throw new Error(result.message)
    return this.list()
  }

  private async finishConnect(platform: SocialPlatform, session: PendingSession): Promise<void> {
    try {
      if (!session.listener) return
      const { code } = await session.listener.waitForCode(session.state)
      await this.exchangeAndStore(platform, session, code)
    } catch (err) {
      this.sessions.delete(platform)
      this.errors[platform] = message(err)
      this.emit()
      this.options.onResult?.(platform, this.stateFor(platform))
    }
  }

  private async exchangeAndStore(platform: SocialPlatform, session: PendingSession, code: string): Promise<void> {
    const adapter = this.adapters[platform]
    const creds = this.data[platform]?.credentials
    if (!creds) throw new Error('Credentials disappeared — save them in Settings again.')
    try {
      const token = await adapter.exchange(creds, { code, redirectUri: session.redirectUri, verifier: session.verifier })
      const profile = await adapter.profile(creds, token)
      this.data[platform] = {
        credentials: creds,
        token: { ...token, accountId: token.accountId ?? profile.id, graphHost: profile.graphHost ?? token.graphHost },
        profile
      }
      this.errors[platform] = undefined
      await this.persist()
      this.sessions.get(platform)?.listener?.close()
      this.sessions.delete(platform)
      this.emit()
      this.options.onResult?.(platform, this.stateFor(platform))
    } catch (err) {
      this.sessions.delete(platform)
      this.errors[platform] = message(err)
      this.emit()
      this.options.onResult?.(platform, this.stateFor(platform))
      throw err
    }
  }

  async cancelConnect(platform: SocialPlatform): Promise<void> {
    const session = this.sessions.get(platform)
    session?.listener?.cancel('Cancelled')
    this.sessions.delete(platform)
    this.errors[platform] = undefined
    this.emit()
  }

  async disconnect(platform: SocialPlatform): Promise<AccountState[]> {
    const account = this.data[platform]
    if (account) this.data[platform] = { credentials: account.credentials }
    this.errors[platform] = undefined
    await this.persist()
    this.emit()
    return this.list()
  }

  async test(platform: SocialPlatform): Promise<AccountState[]> {
    const account = this.data[platform]
    if (!account?.token) throw new Error(`Connect ${this.adapters[platform].label} first.`)
    const { token } = await this.accessToken(platform)
    const profile = await this.adapters[platform].profile(account.credentials, token)
    account.profile = profile
    this.errors[platform] = undefined
    await this.persist()
    this.emit()
    return this.list()
  }

  /** Returns a usable token, refreshing it when it is about to expire. */
  async accessToken(platform: SocialPlatform): Promise<{ creds: Credentials; token: TokenSet }> {
    const account = this.data[platform]
    const adapter = this.adapters[platform]
    if (!account?.token) throw new Error(`Connect your ${adapter.label} account in Settings first.`)
    let token = account.token
    const expiring = token.expiresAt !== undefined && token.expiresAt - 120_000 < Date.now()
    if (expiring) {
      try {
        token = await adapter.refresh(account.credentials, token)
        account.token = token
        this.errors[platform] = undefined
        await this.persist()
        this.emit()
      } catch (err) {
        this.errors[platform] = message(err)
        this.emit()
        throw new Error(`${adapter.label}: ${message(err)}`)
      }
    }
    return { creds: account.credentials, token }
  }

  // ---- persistence -------------------------------------------------------

  private async readFile(): Promise<AccountsFile> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8')) as { encrypted?: string; plain?: AccountsFile }
      if (raw.encrypted && (await safeStorage.isAsyncEncryptionAvailable())) {
        const decrypted = await safeStorage.decryptStringAsync(Buffer.from(raw.encrypted, 'base64'))
        return JSON.parse(decrypted.result) as AccountsFile
      }
      if (raw.encrypted && safeStorage.isEncryptionAvailable()) {
        return JSON.parse(safeStorage.decryptString(Buffer.from(raw.encrypted, 'base64'))) as AccountsFile
      }
      return raw.plain ?? {}
    } catch {
      return {}
    }
  }

  private async persist(): Promise<void> {
    const serialised = JSON.stringify(this.data)
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const encrypted = await safeStorage.encryptStringAsync(serialised)
      await writeFile(this.filePath, JSON.stringify({ encrypted: encrypted.toString('base64') }), 'utf8')
    } else if (safeStorage.isEncryptionAvailable()) {
      await writeFile(this.filePath, JSON.stringify({ encrypted: safeStorage.encryptString(serialised).toString('base64') }), 'utf8')
    } else {
      await writeFile(this.filePath, JSON.stringify({ plain: this.data }), 'utf8')
    }
  }

  private emit(): void {
    this.options.onChange(this.list())
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

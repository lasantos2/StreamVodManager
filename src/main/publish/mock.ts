/**
 * Fake accounts for `SVM_MOCK=1`: everything is connected so the publishing UI
 * can be exercised without real developer apps.
 */
import type { AccountState, ConnectStart, SocialPlatform } from '@shared/types'
import type { AccountsLike } from './accounts'
import type { Credentials, PlatformAdapter, TokenSet } from './adapters'

const PLATFORMS: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']

const NAMES: Record<SocialPlatform, { name: string; id: string }> = {
  youtube: { name: 'TestStreamer', id: 'UCmock000000000000000' },
  tiktok: { name: 'teststreamer', id: 'mock-open-id' },
  instagram: { name: 'teststreamer', id: '17841400000000000' }
}

/**
 * `SVM_MOCK_ACCOUNTS=youtube` (or a comma list) simulates a user who has only
 * set up some platforms — useful for checking that publishing works without the
 * others ever being connected.
 */
function mockConnectedPlatforms(): Record<SocialPlatform, boolean> {
  const raw = (process.env.SVM_MOCK_ACCOUNTS ?? '').trim().toLowerCase()
  if (!raw) return { youtube: true, tiktok: true, instagram: true }
  const chosen = raw.split(',').map((item) => item.trim())
  return {
    youtube: chosen.includes('youtube'),
    tiktok: chosen.includes('tiktok'),
    instagram: chosen.includes('instagram')
  }
}

export class MockAccounts implements AccountsLike {
  private connected: Record<SocialPlatform, boolean> = mockConnectedPlatforms()
  private clientIds: Partial<Record<SocialPlatform, string>> = {
    youtube: '123456789012-abcdefghijklmnopqrstuv012345.apps.googleusercontent.com',
    tiktok: 'aw1234567890abcdefghijkl',
    instagram: '123456789012345'
  }
  private secretPresent: Record<SocialPlatform, boolean> = { youtube: true, tiktok: true, instagram: true }
  private errors: Partial<Record<SocialPlatform, string>> = {}

  constructor(private adapters: Record<SocialPlatform, PlatformAdapter>) {}

  list(): AccountState[] {
    return PLATFORMS.map((platform) => ({
      platform,
      configured: Boolean(this.clientIds[platform]),
      connected: this.connected[platform] && Boolean(this.clientIds[platform]),
      clientId: this.clientIds[platform],
      hasSecret: this.secretPresent[platform],
      displayName: this.connected[platform] ? NAMES[platform].name : undefined,
      accountId: NAMES[platform].id,
      expiresAt: Date.now() + 30 * 24 * 3600 * 1000,
      note: this.adapters[platform].note,
      error: this.errors[platform]
    }))
  }

  credentials(platform: SocialPlatform): Credentials | undefined {
    const clientId = this.clientIds[platform]
    const secret = platform === 'youtube' ? 'GOCSPX-mock-secret' : 'mock-secret'
    return clientId ? { clientId, clientSecret: this.secretPresent[platform] ? secret : undefined } : undefined
  }

  async saveCredentials(
    platform: SocialPlatform,
    input: { clientId: string; clientSecret?: string; configId?: string; loginMode?: 'instagram' | 'facebook' }
  ): Promise<AccountState[]> {
    this.clientIds[platform] = input.clientId.trim() || undefined
    if (input.clientSecret !== undefined) this.secretPresent[platform] = Boolean(input.clientSecret.trim())
    return this.list()
  }

  async connect(platform: SocialPlatform): Promise<ConnectStart> {
    this.connected[platform] = true
    this.errors[platform] = undefined
    return {
      platform,
      authUrl: 'https://example.com/mock-authorize',
      redirectUri: `http://127.0.0.1:${this.adapters[platform].port}/callback`,
      port: this.adapters[platform].port,
      listening: true
    }
  }

  async submitRedirect(): Promise<AccountState[]> {
    return this.list()
  }

  async cancelConnect(): Promise<void> {
    /* nothing to cancel in mock mode */
  }

  async disconnect(platform: SocialPlatform): Promise<AccountState[]> {
    this.connected[platform] = false
    return this.list()
  }

  async test(platform: SocialPlatform): Promise<AccountState[]> {
    if (!this.connected[platform]) this.errors[platform] = 'Not connected'
    return this.list()
  }

  async accessToken(platform: SocialPlatform): Promise<{ creds: Credentials; token: TokenSet }> {
    const creds = this.credentials(platform)
    if (!creds) throw new Error('Mock account has no credentials')
    return { creds, token: { accessToken: 'mock-access-token', accountId: NAMES[platform].id } }
  }

  adapter(platform: SocialPlatform): PlatformAdapter {
    return this.adapters[platform]
  }
}

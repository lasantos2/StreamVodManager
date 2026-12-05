/**
 * Twitch OAuth via Device Code Flow.
 *
 * The device flow needs only a Client ID (no client secret), so the app never
 * ships or stores a secret. The streamer registers their own app once at
 * https://dev.twitch.tv/console/apps and pastes the Client ID into Settings.
 */
import type { AuthState, DeviceFlow, StoredToken, User } from '@shared/types'
import type { PollResult } from '@shared/api'
import type { DeviceResponse, OAuthErrorBody, TokenResponse, ValidateResponse } from './types'
import type { Store } from '../store'

const ID_BASE = 'https://id.twitch.tv/oauth2'
const HELIX_BASE = 'https://api.twitch.tv/helix'
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

/** `user:read:broadcast` is what unlocks GET /streams/markers. */
export const REQUIRED_SCOPES = ['user:read:broadcast']

export class NotAuthorizedError extends Error {
  constructor(message = 'Not connected to Twitch') {
    super(message)
    this.name = 'NotAuthorizedError'
  }
}

async function postForm(url: string, body: Record<string, string>): Promise<{ ok: boolean; status: number; json: unknown }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString()
  })
  let json: unknown = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  return { ok: res.ok, status: res.status, json }
}

export class AuthManager {
  state: AuthState = { status: 'disconnected', scopes: [] }
  private token: StoredToken | null = null
  private refreshing: Promise<void> | null = null

  constructor(
    private store: Store,
    private emit: (state: AuthState) => void
  ) {}

  private setState(next: AuthState): AuthState {
    this.state = next
    this.emit(next)
    return next
  }

  private clientId(): string {
    const id = this.store.settings.clientId.trim()
    if (!id) throw new Error('Add your Twitch Client ID in Settings first.')
    return id
  }

  get isConnected(): boolean {
    return this.state.status === 'connected' && this.token !== null
  }

  async init(): Promise<AuthState> {
    this.token = await this.store.loadToken()
    if (!this.token) {
      this.setState({ status: 'disconnected', scopes: [] })
      return this.state
    }
    const valid = await this.validate()
    if (valid) {
      this.setState({
        status: 'connected',
        user: { id: valid.user_id, login: valid.login, displayName: this.token.login || valid.login, profileImageUrl: '' },
        scopes: valid.scopes,
        expiresAt: Date.now() + valid.expires_in * 1000
      })
      // Avatar/display name are cosmetic: fill them in when we can.
      void this.refreshProfile().catch(() => undefined)
      return this.state
    }
    try {
      await this.refresh(true)
      const afterRefresh = await this.validate()
      if (afterRefresh) {
        this.setState({
          status: 'connected',
          user: { id: afterRefresh.user_id, login: afterRefresh.login, displayName: this.token?.login || afterRefresh.login, profileImageUrl: '' },
          scopes: afterRefresh.scopes,
          expiresAt: Date.now() + afterRefresh.expires_in * 1000
        })
        void this.refreshProfile().catch(() => undefined)
        return this.state
      }
    } catch {
      /* fall through to expired */
    }
    this.setState({ status: 'expired', scopes: [], message: 'Your Twitch login expired. Please connect again.' })
    return this.state
  }

  private async validate(): Promise<ValidateResponse | null> {
    if (!this.token) return null
    try {
      const res = await fetch(`${ID_BASE}/validate`, {
        headers: { Authorization: `OAuth ${this.token.accessToken}` }
      })
      if (!res.ok) return null
      return (await res.json()) as ValidateResponse
    } catch {
      return null
    }
  }

  private async refreshProfile(): Promise<void> {
    if (!this.token) return
    const token = await this.getAccessToken()
    const res = await fetch(`${HELIX_BASE}/users`, {
      headers: { 'Client-Id': this.clientId(), Authorization: `Bearer ${token}` }
    })
    if (!res.ok) return
    const json = (await res.json()) as { data?: Array<{ id: string; login: string; display_name: string; profile_image_url: string }> }
    const raw = json.data?.[0]
    if (!raw) return
    const user: User = {
      id: raw.id,
      login: raw.login,
      displayName: raw.display_name,
      profileImageUrl: raw.profile_image_url
    }
    this.setState({ ...this.state, user, scopes: this.state.scopes })
  }

  /** Step 1 of the device flow: get the code to show the user. */
  async startDeviceFlow(): Promise<DeviceFlow> {
    const clientId = this.clientId()
    this.setState({ ...this.state, status: this.state.status === 'connected' ? 'connected' : 'pending', message: 'Waiting for you to approve the code…' })
    const { ok, json } = await postForm(`${ID_BASE}/device`, {
      client_id: clientId,
      scopes: REQUIRED_SCOPES.join(' ')
    })
    if (!ok || !json) {
      const message = (json as OAuthErrorBody | null)?.message ?? 'Could not start the Twitch login'
      this.setState({ ...this.state, status: 'disconnected', message })
      throw new Error(
        /client/i.test(message)
          ? `${message} — double-check the Client ID in Settings (it is on your app page at dev.twitch.tv/console/apps).`
          : message
      )
    }
    const device = json as DeviceResponse
    return {
      deviceCode: device.device_code,
      userCode: device.user_code,
      verificationUri: device.verification_uri,
      expiresIn: device.expires_in,
      interval: device.interval
    }
  }

  /** Step 2: the renderer calls this every `interval` seconds until it resolves. */
  async poll(deviceCode: string): Promise<PollResult> {
    const clientId = this.clientId()
    const { ok, json } = await postForm(`${ID_BASE}/token`, {
      client_id: clientId,
      scopes: REQUIRED_SCOPES.join(' '),
      device_code: deviceCode,
      grant_type: DEVICE_GRANT
    })
    if (ok && json) {
      await this.storeToken(json as TokenResponse)
      this.setState({
        status: 'connected',
        user: this.state.user,
        scopes: (json as TokenResponse).scope ?? REQUIRED_SCOPES,
        expiresAt: Date.now() + (json as TokenResponse).expires_in * 1000
      })
      await this.refreshProfile()
      return { status: 'connected', auth: this.state }
    }
    const message = (json as OAuthErrorBody | null)?.message ?? 'authorization_pending'
    if (message === 'authorization_pending') return { status: 'pending' }
    if (message === 'slow_down') return { status: 'slow_down' }
    if (message === 'expired_token') {
      this.setState({ ...this.state, status: 'disconnected', message: 'The code expired — start again.' })
      return { status: 'expired', message: 'The code expired. Click Connect to try again.' }
    }
    if (message === 'access_denied') {
      this.setState({ ...this.state, status: 'disconnected', message: 'Authorisation was denied.' })
      return { status: 'denied', message: 'Authorisation was denied on Twitch.' }
    }
    this.setState({ ...this.state, status: 'disconnected', message })
    return { status: 'denied', message }
  }

  private async storeToken(json: TokenResponse): Promise<void> {
    this.token = {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: Date.now() + json.expires_in * 1000,
      scopes: json.scope ?? REQUIRED_SCOPES,
      userId: this.state.user?.id ?? '',
      login: this.state.user?.login ?? ''
    }
    await this.store.saveToken(this.token)
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    if (!this.token) throw new NotAuthorizedError()
    const stillValid = this.token.expiresAt - 60_000 > Date.now()
    if (!stillValid || forceRefresh) {
      await this.refresh(forceRefresh)
    }
    if (!this.token) throw new NotAuthorizedError()
    return this.token.accessToken
  }

  private async refresh(force = false): Promise<void> {
    if (this.refreshing) return this.refreshing
    if (!this.token) throw new NotAuthorizedError()
    const run = (async () => {
      const clientId = this.clientId()
      const { ok, json } = await postForm(`${ID_BASE}/token`, {
        client_id: clientId,
        grant_type: 'refresh_token',
        refresh_token: this.token!.refreshToken
      })
      if (!ok || !json) {
        this.token = null
        await this.store.saveToken(null)
        this.setState({ status: 'expired', scopes: [], message: 'Your Twitch login expired. Please connect again.' })
        throw new NotAuthorizedError()
      }
      const tokenJson = json as TokenResponse
      this.token = {
        ...this.token!,
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token ?? this.token!.refreshToken,
        expiresAt: Date.now() + tokenJson.expires_in * 1000,
        scopes: tokenJson.scope ?? this.token!.scopes
      }
      await this.store.saveToken(this.token)
      this.setState({ ...this.state, status: 'connected', expiresAt: this.token.expiresAt, message: undefined })
    })()
    this.refreshing = run
    try {
      await run
    } finally {
      this.refreshing = null
    }
    void force
  }

  async disconnect(): Promise<AuthState> {
    const token = this.token
    this.token = null
    await this.store.saveToken(null)
    if (token) {
      // Best effort: revoke server side so the token does not linger.
      try {
        await postForm(`${ID_BASE}/revoke`, { client_id: this.store.settings.clientId, token: token.accessToken })
      } catch {
        /* offline is fine */
      }
    }
    return this.setState({ status: 'disconnected', scopes: [] })
  }

  async status(): Promise<AuthState> {
    return this.state
  }
}

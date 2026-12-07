/** The contract every social platform implements. */
import type { PostMetrics, PostRecord, PublishTargetInput, SocialPlatform } from '@shared/types'

export interface Credentials {
  clientId: string
  clientSecret?: string
  /** Facebook Login for Business configuration id (Instagram "unified login"). */
  configId?: string
  /** Which Instagram auth flow the credentials belong to. */
  loginMode?: 'instagram' | 'facebook'
}

export interface TokenSet {
  accessToken: string
  /** Graph host the token belongs to (Instagram or Facebook), set at discovery. */
  graphHost?: string
  refreshToken?: string
  /** epoch ms */
  expiresAt?: number
  scopes?: string[]
  accountId?: string
}

export interface Profile {
  id: string
  name: string
  avatarUrl?: string
  /** Which Graph host serves this account (instagram.com vs facebook.com). */
  graphHost?: string
}

export interface PublishInput {
  filePath: string
  fileName: string
  sizeBytes: number
  /** 'video' posts the plain watch URL instead of a Shorts URL (archives). */
  kind?: 'short' | 'video'
  target: PublishTargetInput
  /** Account display name, used to build post URLs where the API does not return one. */
  accountName?: string
  /** Instagram only: turn the clip into a public HTTPS URL. */
  hostVideo: (onProgress: (percent: number) => void) => Promise<string>
}

export interface PublishContext {
  onProgress: (percent: number, phase: string, status?: 'uploading' | 'processing') => void
  signal: AbortSignal
  /** An upload session from an earlier run, so a long upload can be resumed. */
  resume?: { url: string; bytesSent: number }
  /** Reports the resumable session after each accepted chunk. */
  onSession?: (session: { url: string; bytesSent: number }) => void
}

export interface VerifyResult {
  ok: boolean
  url?: string
  note?: string
}

export interface PublishResult {
  postId: string
  postUrl?: string
  thumbnailUrl?: string
  /** Extra context for the UI (e.g. "sent to your TikTok inbox"). */
  note?: string
}

export interface PlatformAdapter {
  platform: SocialPlatform
  label: string
  /** Fixed loopback port; TikTok and Meta require the exact redirect URI to be registered. */
  port: number
  /** Google accepts any loopback port, so a busy port is not a problem there. */
  allowAnyPort: boolean
  /** Meta's Instagram Login exchanges the code with the app secret and has no PKCE. */
  usesPkce: boolean
  scopes: string[]
  /** Shown under the account card in Settings. */
  note: string
  authorize(creds: Credentials, redirectUri: string, state: string, pkceChallenge?: string): string
  exchange(creds: Credentials, input: { code: string; redirectUri: string; verifier?: string }): Promise<TokenSet>
  refresh(creds: Credentials, token: TokenSet): Promise<TokenSet>
  profile(creds: Credentials, token: TokenSet): Promise<Profile>
  publish(creds: Credentials, token: TokenSet, input: PublishInput, ctx: PublishContext): Promise<PublishResult>
  analytics(creds: Credentials, token: TokenSet, records: PostRecord[]): Promise<Map<string, PostMetrics>>
  /** Optional: re-query the platform to confirm that the posts still exist. */
  verifyPosts?(creds: Credentials, token: TokenSet, records: PostRecord[]): Promise<Map<string, VerifyResult>>
}

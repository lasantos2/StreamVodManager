/**
 * TikTok adapter: Login Kit with PKCE, chunked direct post and the Display API
 * for per-video metrics.
 */
import type { PostMetrics, PostRecord } from '../../shared/types'
import { buildAuthorizeUrl } from '../../core/publish/oauth.mts'
import { planTiktokChunks, tiktokInitBody } from '../../core/publish/plans.mts'
import type { PlatformAdapter, Profile, PublishContext, PublishInput, PublishResult, TokenSet, VerifyResult } from './adapters'
import { bearer, describeBody, formBody, HttpError, requestJson, requestJsonBigIds, sleep } from './http.ts'
import { describeTikTokOAuthError } from '../../core/publish/meta-errors.mts'
import { putFileRange } from './upload.ts'

const AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/'
const TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/'
const API = 'https://open.tiktokapis.com/v2'

const SCOPES = ['user.info.basic', 'video.upload', 'video.publish', 'video.list']

interface TikTokEnvelope<T> {
  data?: T
  error?: { code?: string; message?: string; log_id?: string }
}

interface TikTokToken {
  access_token: string
  expires_in?: number
  refresh_token?: string
  open_id?: string
  scope?: string
}

interface TikTokProfile {
  user?: { open_id?: string; display_name?: string; avatar_url?: string }
}

interface TikTokInit {
  publish_id?: string
  upload_url?: string
}

interface TikTokStatus {
  status?: string
  fail_reason?: string
  publicaly_available_post_id?: Array<string | number>
}

interface TikTokVideo {
  id?: string
  view_count?: number
  like_count?: number
  comment_count?: number
  share_count?: number
  cover_image_url?: string
  share_url?: string
}

function unwrap<T>(envelope: TikTokEnvelope<T>, what: string): T {
  const code = envelope.error?.code
  if (code && code !== 'ok') {
    throw new Error(friendlyTikTokError(code, envelope.error?.message ?? '', what))
  }
  if (!envelope.data) throw new Error(`TikTok returned no data while ${what}.`)
  return envelope.data
}

function friendlyTikTokError(code: string, message: string, what: string): string {
  const lower = `${code} ${message}`.toLowerCase()
  if (lower.includes('scope')) {
    return `TikTok refused the request: ${message || code}. Make sure the app has the Content Posting API and Display API products and the video.publish, video.upload and video.list scopes.`
  }
  if (lower.includes('unaudited')) {
    return 'This TikTok app is not audited yet, so TikTok only allows private posts to the creator’s inbox. Apply for the Content Posting API audit in the TikTok developer portal, or post privately for now.'
  }
  if (lower.includes('rate_limit') || lower.includes('spam')) {
    return 'TikTok is rate limiting this account — wait a few minutes and try again.'
  }
  if (lower.includes('access_token') || lower.includes('expired')) {
    return 'The TikTok login expired — reconnect the account in Settings.'
  }
  return `TikTok error while ${what}: ${message || code}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function tokenSet(json: TikTokToken, previous?: TokenSet): TokenSet {
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? previous?.refreshToken,
    expiresAt: json.expires_in ? Date.now() + json.expires_in * 1000 : previous?.expiresAt,
    scopes: json.scope ? json.scope.split(',') : previous?.scopes,
    accountId: json.open_id ?? previous?.accountId
  }
}

export const tiktokAdapter: PlatformAdapter = {
  platform: 'tiktok',
  label: 'TikTok',
  port: 51235,
  allowAnyPort: false,
  usesPkce: true,
  scopes: SCOPES,
  note: 'Direct posts need the app to pass TikTok’s audit; until then TikTok only accepts private posts (they land in your inbox). Analytics cover the videos this app created.',

  authorize(creds, redirectUri, state, pkceChallenge) {
    return buildAuthorizeUrl(AUTH_URL, {
      client_key: creds.clientId,
      scope: SCOPES.join(','),
      response_type: 'code',
      redirect_uri: redirectUri,
      state,
      code_challenge: pkceChallenge,
      code_challenge_method: pkceChallenge ? 'S256' : undefined
    })
  },

  async exchange(creds, input) {
    const json = await requestJson<TikTokToken>(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody({
        client_key: creds.clientId,
        client_secret: creds.clientSecret,
        code: input.code,
        grant_type: 'authorization_code',
        redirect_uri: input.redirectUri,
        code_verifier: input.verifier
      })
    }).catch((err: unknown) => {
      throw new Error(describeTikTokOAuthError(errorText(err), { redirectUri: input.redirectUri }))
    })
    return tokenSet(json)
  },

  async refresh(creds, token) {
    if (!token.refreshToken) throw new Error('The TikTok session cannot be refreshed — connect the account again.')
    const json = await requestJson<TikTokToken>(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody({
        client_key: creds.clientId,
        client_secret: creds.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: token.refreshToken
      })
    })
    return tokenSet(json, token)
  },

  async profile(_creds, token): Promise<Profile> {
    const json = await requestJson<TikTokEnvelope<TikTokProfile>>(
      `${API}/user/info/?fields=open_id,display_name,avatar_url`,
      { headers: bearer(token.accessToken) }
    )
    const user = unwrap(json, 'reading your profile')
    return {
      id: user.user?.open_id ?? token.accountId ?? 'me',
      name: user.user?.display_name ?? 'TikTok account',
      avatarUrl: user.user?.avatar_url
    }
  },

  async publish(_creds, token, input: PublishInput, ctx: PublishContext): Promise<PublishResult> {
    const plan = planTiktokChunks(input.sizeBytes)
    const body = tiktokInitBody({
      caption: input.target.caption,
      privacy: input.target.privacy,
      size: input.sizeBytes,
      plan,
      disableComments: input.target.disableComments,
      disableDuet: input.target.disableDuet,
      disableStitch: input.target.disableStitch,
      coverTimeMs: input.target.coverTimeMs
    })

    ctx.onProgress(2, 'creating the TikTok upload', 'uploading')
    const init = await requestJson<TikTokEnvelope<TikTokInit>>(`${API}/post/publish/video/init/`, {
      method: 'POST',
      headers: { ...bearer(token.accessToken), 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(body),
      signal: ctx.signal
    })
    const started = unwrap(init, 'starting the upload')
    if (!started.upload_url || !started.publish_id) throw new Error('TikTok did not return an upload URL.')
    const publishId = started.publish_id

    for (const [index, range] of plan.ranges.entries()) {
      const result = await putFileRange({
        url: started.upload_url,
        filePath: input.filePath,
        totalSize: input.sizeBytes,
        start: range.start,
        end: range.end,
        contentType: 'video/mp4',
        headers: { 'Content-Range': `bytes ${range.start}-${range.end}/${input.sizeBytes}` },
        signal: ctx.signal,
        onProgress: (sent) => {
          const uploaded = (index * plan.chunkSize + sent) / Math.max(1, input.sizeBytes)
          ctx.onProgress(5 + uploaded * 70, `uploading to TikTok (${index + 1}/${plan.ranges.length})`, 'uploading')
        }
      })
      if (result.status === 401) throw new HttpError(401, 'TikTok rejected the login — connect the account again.')
      if (result.status < 200 || result.status >= 300) {
        throw new HttpError(result.status, describeBody(result.json, result.text))
      }
    }

    ctx.onProgress(80, 'TikTok is processing the video', 'processing')
    let lastState = ''
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await sleep(3000, ctx.signal)
      const statusResponse = await requestJsonBigIds<TikTokEnvelope<TikTokStatus>>(`${API}/post/publish/status/fetch/`, {
        method: 'POST',
        headers: { ...bearer(token.accessToken), 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ publish_id: publishId }),
        signal: ctx.signal
      })
      const status = unwrap(statusResponse, 'checking the upload status')
      lastState = status.status ?? ''
      if (lastState === 'FAILED') {
        throw new Error(`TikTok could not publish the video: ${status.fail_reason ?? 'no reason given'}`)
      }
      if (lastState === 'PUBLISH_COMPLETE') {
        const postId = status.publicaly_available_post_id?.[0]
        const id = postId ? String(postId) : publishId
        ctx.onProgress(100, 'published to TikTok', 'processing')
        return {
          postId: id,
          postUrl: postId && input.accountName ? `https://www.tiktok.com/@${input.accountName}/video/${id}` : undefined
        }
      }
      if (lastState === 'SEND_TO_USER_INBOX') {
        ctx.onProgress(100, 'sent to your TikTok inbox', 'processing')
        return {
          postId: publishId,
          note: 'TikTok sent the video to your inbox because the app is not audited yet — finish the post in the TikTok app.'
        }
      }
      ctx.onProgress(85, `TikTok is processing (${lastState.toLowerCase().replace(/_/g, ' ') || 'waiting'})`, 'processing')
    }
    throw new Error(`TikTok did not finish processing in time (last state: ${lastState || 'unknown'}). Check your TikTok profile — the video may still appear.`)
  },

  /** Confirms the posts still exist with POST /video/query/ (already used for analytics). */
  async verifyPosts(_creds, token, records: PostRecord[]): Promise<Map<string, VerifyResult>> {
    const result = new Map<string, VerifyResult>()
    const ids = records.map((record) => record.postId).filter((id) => /^\d+$/.test(id))
    for (let index = 0; index < ids.length; index += 20) {
      const chunk = ids.slice(index, index + 20)
      const url = `${API}/video/query/?fields=id,share_url,view_count`
      const json = await requestJson<TikTokEnvelope<{ videos?: TikTokVideo[] }>>(url, {
        method: 'POST',
        headers: { ...bearer(token.accessToken), 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ filters: { video_ids: chunk } })
      })
      for (const video of unwrap(json, 'verifying posts').videos ?? []) {
        if (!video.id) continue
        result.set(String(video.id), { ok: true, url: video.share_url })
      }
    }
    return result
  },

  async analytics(_creds, token, records: PostRecord[]): Promise<Map<string, PostMetrics>> {
    const map = new Map<string, PostMetrics>()
    const ids = records.map((record) => record.postId).filter((id) => /^\d+$/.test(id))
    if (ids.length === 0) return map

    for (let index = 0; index < ids.length; index += 20) {
      const chunk = ids.slice(index, index + 20)
      const url = `${API}/video/query/?fields=id,view_count,like_count,comment_count,share_count,cover_image_url,share_url`
      const json = await requestJson<TikTokEnvelope<{ videos?: TikTokVideo[] }>>(url, {
        method: 'POST',
        headers: { ...bearer(token.accessToken), 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ filters: { video_ids: chunk } })
      })
      const videos = unwrap(json, 'loading analytics').videos ?? []
      for (const video of videos) {
        if (!video.id) continue
        map.set(video.id, {
          views: video.view_count,
          likes: video.like_count,
          comments: video.comment_count,
          shares: video.share_count
        })
      }
    }
    return map
  }
}

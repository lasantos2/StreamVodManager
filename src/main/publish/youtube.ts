/**
 * YouTube Shorts adapter: Google OAuth (loopback + PKCE), resumable upload and
 * YouTube Analytics for per-video metrics.
 */
import type { PostMetrics, PostRecord } from '../../shared/types'
import { buildAuthorizeUrl } from '../../core/publish/oauth.mts'
import { YOUTUBE_UPLOAD_URL, youtubeInitBody, youtubeResumeOffset } from '../../core/publish/plans.mts'
import type { PlatformAdapter, Profile, PublishContext, PublishInput, PublishResult, TokenSet, VerifyResult } from './adapters'
import { bearer, describeBody, formBody, HttpError, requestJson } from './http.ts'
import { putFileRange } from './upload.ts'

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const DATA_API = 'https://www.googleapis.com/youtube/v3'
const ANALYTICS_API = 'https://youtubeanalytics.googleapis.com/v2/reports'

interface GoogleTokenResponse {
  access_token: string
  refresh_token?: string
  expires_in?: number
  scope?: string
}

interface ChannelListResponse {
  items?: Array<{
    id: string
    snippet?: { title?: string; customUrl?: string; thumbnails?: { default?: { url?: string }; medium?: { url?: string } } }
  }>
}

interface AnalyticsResponse {
  columnHeaders?: Array<{ name: string }>
  rows?: Array<Array<string | number>>
}

function toTokenSet(json: GoogleTokenResponse, previous?: TokenSet): TokenSet {
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? previous?.refreshToken,
    expiresAt: json.expires_in ? Date.now() + json.expires_in * 1000 : previous?.expiresAt,
    scopes: json.scope ? json.scope.split(' ') : previous?.scopes,
    accountId: previous?.accountId
  }
}

export const youtubeAdapter: PlatformAdapter = {
  platform: 'youtube',
  label: 'YouTube',
  port: 51234,
  allowAnyPort: true,
  usesPkce: true,
  scopes: [
    'https://www.googleapis.com/auth/youtube.upload',
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/yt-analytics.readonly'
  ],
  note: 'Uploads from an unverified Google Cloud project stay private until the project passes verification. The API allows about 6 uploads a day on the default quota.',

  authorize(creds, redirectUri, state, pkceChallenge) {
    return buildAuthorizeUrl(AUTH_URL, {
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: this.scopes.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
      code_challenge: pkceChallenge,
      code_challenge_method: pkceChallenge ? 'S256' : undefined
    })
  },

  async exchange(creds, input) {
    const json = await requestJson<GoogleTokenResponse>(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        code: input.code,
        grant_type: 'authorization_code',
        redirect_uri: input.redirectUri,
        code_verifier: input.verifier
      })
    })
    return toTokenSet(json)
  },

  async refresh(creds, token) {
    if (!token.refreshToken) throw new Error('The YouTube session cannot be refreshed — connect the account again.')
    const json = await requestJson<GoogleTokenResponse>(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: token.refreshToken
      })
    })
    return toTokenSet(json, token)
  },

  async profile(_creds, token): Promise<Profile> {
    const json = await requestJson<ChannelListResponse>(`${DATA_API}/channels?part=snippet&mine=true`, {
      headers: bearer(token.accessToken)
    })
    const channel = json.items?.[0]
    if (!channel) throw new Error('This Google account has no YouTube channel.')
    return {
      id: channel.id,
      name: channel.snippet?.title ?? channel.snippet?.customUrl ?? 'YouTube channel',
      avatarUrl: channel.snippet?.thumbnails?.medium?.url ?? channel.snippet?.thumbnails?.default?.url
    }
  },

  async publish(_creds, token, input: PublishInput, ctx: PublishContext): Promise<PublishResult> {
    const body = youtubeInitBody({
      title: input.target.title,
      caption: input.target.caption,
      tags: input.target.tags,
      privacy: input.target.privacy,
      madeForKids: input.target.madeForKids
    })

    ctx.onProgress(2, 'creating the YouTube upload', 'uploading')
    const init = await fetch(YOUTUBE_UPLOAD_URL, {
      method: 'POST',
      headers: {
        ...bearer(token.accessToken),
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(input.sizeBytes),
        'X-Upload-Content-Type': 'video/mp4'
      },
      body: JSON.stringify(body)
    })
    const initText = await init.text()
    if (!init.ok) {
      const detail = describeBody(safeJson(initText), initText)
      if (init.status === 403 && /quota/i.test(detail)) {
        throw new Error('The YouTube API quota for today is used up (a project gets ~6 uploads a day). Try again tomorrow or raise the quota in Google Cloud.')
      }
      throw new HttpError(init.status, detail)
    }
    const location = init.headers.get('location')
    if (!location) throw new Error('YouTube did not return an upload session URL.')

    let offset = 0
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const result = await putFileRange({
        url: location,
        filePath: input.filePath,
        totalSize: input.sizeBytes,
        start: offset,
        contentType: 'video/mp4',
        headers: offset > 0 ? { 'Content-Range': `bytes ${offset}-${input.sizeBytes - 1}/${input.sizeBytes}` } : {},
        signal: ctx.signal,
        onProgress: (sent) => {
          const percent = Math.min(99, 5 + (sent / Math.max(1, input.sizeBytes - offset)) * 90)
          ctx.onProgress(percent, `uploading to YouTube (${Math.round(percent)}%)`, 'uploading')
        }
      })

      if (result.status === 308) {
        const resumeFrom = youtubeResumeOffset(result.headers.get('range'))
        if (resumeFrom === null || resumeFrom <= offset) break
        offset = resumeFrom
        continue
      }
      if (result.status < 200 || result.status >= 300) {
        const detail = describeBody(result.json, result.text)
        if (result.status === 401) throw new HttpError(401, 'YouTube rejected the login — connect the account again.')
        throw new HttpError(result.status, detail)
      }

      const video = result.json as { id?: string } | null
      if (!video?.id) throw new Error('YouTube finished the upload but returned no video id.')
      ctx.onProgress(100, 'published to YouTube', 'processing')
      return {
        postId: video.id,
        postUrl: `https://youtube.com/shorts/${video.id}`,
        thumbnailUrl: `https://i.ytimg.com/vi/${video.id}/default.jpg`
      }
    }
    throw new Error('The YouTube upload did not complete — try again.')
  },

  /** Confirms the uploads still exist with GET /videos (1 quota unit per 50 ids). */
  async verifyPosts(_creds, token, records: PostRecord[]): Promise<Map<string, VerifyResult>> {
    const result = new Map<string, VerifyResult>()
    const ids = records.map((record) => record.postId).filter(Boolean)
    for (let index = 0; index < ids.length; index += 50) {
      const chunk = ids.slice(index, index + 50)
      const url = `${DATA_API}/videos?part=status,snippet&id=${chunk.join(',')}`
      const json = await requestJson<{ items?: Array<{ id: string; status?: { privacyStatus?: string } }> }>(url, {
        headers: bearer(token.accessToken)
      })
      for (const item of json.items ?? []) {
        const privacy = item.status?.privacyStatus
        result.set(item.id, {
          ok: true,
          url: `https://youtube.com/shorts/${item.id}`,
          note: privacy && privacy !== 'public' ? `YouTube reports this video as ${privacy}` : undefined
        })
      }
    }
    return result
  },

  async analytics(_creds, token, records: PostRecord[]): Promise<Map<string, PostMetrics>> {
    const out = new Map<string, PostMetrics>()
    if (records.length === 0) return out
    const start = new Date(Math.min(...records.map((record) => new Date(record.publishedAt).getTime())) - 24 * 3600 * 1000)
    const startDate = start.toISOString().slice(0, 10)
    const endDate = new Date().toISOString().slice(0, 10)

    for (let index = 0; index < records.length; index += 50) {
      const chunk = records.slice(index, index + 50)
      const ids = chunk.map((record) => record.postId).join(',')
      const url = new URL(ANALYTICS_API)
      url.searchParams.set('ids', 'channel==MINE')
      url.searchParams.set('startDate', startDate)
      url.searchParams.set('endDate', endDate)
      url.searchParams.set('metrics', 'views,likes,comments,shares')
      url.searchParams.set('dimensions', 'video')
      url.searchParams.set('filters', `video==${ids}`)
      url.searchParams.set('maxResults', '200')
      const json = await requestJson<AnalyticsResponse>(url.toString(), { headers: bearer(token.accessToken) })
      const headers = (json.columnHeaders ?? []).map((column) => column.name)
      for (const row of json.rows ?? []) {
        const id = String(row[0])
        const value = (name: string): number | undefined => {
          const position = headers.indexOf(name)
          return position >= 0 ? Number(row[position]) : undefined
        }
        out.set(id, {
          views: value('views'),
          likes: value('likes'),
          comments: value('comments'),
          shares: value('shares')
        })
      }
    }
    return out
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

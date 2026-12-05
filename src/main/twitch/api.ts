/**
 * Twitch Helix client: past broadcasts + stream markers.
 * Only user-token endpoints are used; the token comes from AuthManager which
 * refreshes it transparently.
 */
import type { Marker, User, Vod } from '@shared/types'
import type { AuthManager } from './auth'
import type { Store } from '../store'
import type { HelixUser, HelixVideo, Paginated } from './types'
import { flattenMarkers } from './markers.ts'

const BASE = 'https://api.twitch.tv/helix'

export class HelixError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'HelixError'
    this.status = status
  }
}

/** "3h34m12s" -> 12852 */
export function parseTwitchDuration(duration: string): number {
  const match = /(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/.exec(duration ?? '')
  if (!match) return 0
  const [, h, m, s] = match
  return Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0)
}

export function mapVod(raw: HelixVideo): Vod {
  return {
    id: raw.id,
    userId: raw.user_id,
    userLogin: raw.user_login,
    userName: raw.user_name,
    title: raw.title || '(untitled stream)',
    createdAt: raw.created_at,
    durationSec: parseTwitchDuration(raw.duration),
    thumbnailUrl: (raw.thumbnail_url ?? '')
      .replace('%{width}', '440')
      .replace('%{height}', '248')
      .replace('{width}', '440')
      .replace('{height}', '248'),
    url: raw.url || `https://www.twitch.tv/videos/${raw.id}`,
    viewCount: raw.view_count ?? 0,
    viewable: raw.viewable === 'public' ? 'public' : 'private',
    type: raw.type,
    platform: 'twitch'
  }
}

export function mapUser(raw: HelixUser): User {
  return {
    id: raw.id,
    login: raw.login,
    displayName: raw.display_name,
    profileImageUrl: raw.profile_image_url
  }
}

export class HelixApi {
  private auth: AuthManager
  private store: Store

  constructor(auth: AuthManager, store: Store) {
    this.auth = auth
    this.store = store
  }

  private clientId(): string {
    const id = this.store.settings.clientId.trim()
    if (!id) throw new Error('Add your Twitch Client ID in Settings first.')
    return id
  }

  private async request<T>(path: string, params?: Record<string, string | undefined>, retry = true): Promise<T> {
    const token = await this.auth.getAccessToken()
    const url = new URL(`${BASE}${path}`)
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined && value !== '') url.searchParams.set(key, value)
    }
    const res = await fetch(url, {
      headers: { 'Client-Id': this.clientId(), Authorization: `Bearer ${token}` }
    })
    if (res.status === 401 && retry) {
      await this.auth.getAccessToken(true)
      return this.request<T>(path, params, false)
    }
    if (!res.ok) {
      let detail = `${res.status} ${res.statusText}`
      try {
        const body = (await res.json()) as { message?: string }
        if (body?.message) detail = body.message
      } catch {
        /* keep status text */
      }
      if (res.status === 403 && /scope/i.test(detail)) {
        throw new HelixError(
          403,
          `Twitch refused the request: ${detail}. Disconnect and connect again so the app gets the "user:read:broadcast" permission.`
        )
      }
      if (res.status === 401) {
        throw new HelixError(401, 'Twitch rejected the login. Please disconnect and connect again.')
      }
      throw new HelixError(res.status, detail)
    }
    return (await res.json()) as T
  }

  async me(): Promise<User> {
    const json = await this.request<Paginated<HelixUser>>('/users')
    const raw = json.data?.[0]
    if (!raw) throw new HelixError(404, 'Twitch did not return a user for this login')
    return mapUser(raw)
  }

  /** One page (100) of past broadcasts. */
  async listVideos(userId: string, cursor?: string): Promise<{ vods: Vod[]; cursor?: string }> {
    const json = await this.request<Paginated<HelixVideo>>('/videos', {
      user_id: userId,
      type: 'archive',
      first: '100',
      after: cursor
    })
    return {
      vods: (json.data ?? []).map(mapVod),
      cursor: json.pagination?.cursor
    }
  }

  async getVideo(id: string): Promise<Vod | null> {
    const json = await this.request<Paginated<HelixVideo>>('/videos', { id })
    const raw = json.data?.[0]
    return raw ? mapVod(raw) : null
  }

/**
 * All markers of one VOD. The endpoint groups markers per user and per video
 * (`data[].videos[].markers[]`), so every page is flattened before merging.
 */
async listMarkers(videoId: string): Promise<Marker[]> {
  const markers: Marker[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < 20; page += 1) {
    const json = await this.request<{ data?: unknown; pagination?: { cursor?: string } }>('/streams/markers', {
      video_id: videoId,
      first: '100',
      after: cursor
    })
    for (const marker of flattenMarkers(json.data, videoId)) {
      if (seen.has(marker.id)) continue
      seen.add(marker.id)
      markers.push(marker)
    }
    cursor = json.pagination?.cursor
    if (!cursor) break
  }
  return markers.sort((a, b) => a.positionSec - b.positionSec || a.id.localeCompare(b.id))
}
}

export function vodUrlFor(vodId: string): string {
  return `https://www.twitch.tv/videos/${vodId}`
}

/** Accepts a full VOD URL, a bare id, or a `v123456` style id. */
export function parseVodId(input: string): string | null {
  const text = input.trim()
  if (/^\d{5,}$/.test(text)) return text
  const url = text.match(/twitch\.tv\/videos\/(\d+)/i)
  if (url) return url[1] ?? null
  const short = text.match(/^v(\d{5,})$/i)
  if (short) return short[1] ?? null
  return null
}

/**
 * Pure request construction for the social platforms: chunk plans, upload bodies,
 * multipart framing, privacy mapping and validation. No network, no Electron —
 * `scripts/e2e-publish.mts` exercises everything in here.
 */
import type { MediaCheck, PublishPrivacy, PublishTargetInput, SocialPlatform } from '../../shared/types.ts'

export const CAPTION_LIMITS: Record<SocialPlatform, { caption: number; title: number }> = {
  youtube: { caption: 5000, title: 100 },
  tiktok: { caption: 2200, title: 2200 },
  instagram: { caption: 2200, title: 2200 }
}

/** After these lengths the platforms stop treating the upload as a short. */
export const SHORT_MAX_SECONDS: Record<SocialPlatform, number> = {
  youtube: 180,
  tiktok: 600,
  instagram: 180
}

export function clampText(text: string, max: number): string {
  const value = (text ?? '').replace(/\r\n/g, '\n').trim()
  return value.length <= max ? value : value.slice(0, max).trimEnd()
}

/** "shorts, #gaming  #clutch" -> ["shorts", "gaming", "clutch"] */
export function parseTags(input: string): string[] {
  const tags = (input ?? '')
    .split(/[,\n]+/)
    .flatMap((part) => part.split(/\s+/))
    .map((tag) => tag.replace(/^#+/, '').trim())
    .filter((tag) => tag.length > 0)
    .map((tag) => tag.slice(0, 60))
  return [...new Set(tags)].slice(0, 15)
}

export function formatTags(tags: string[] | undefined): string {
  return (tags ?? []).map((tag) => `#${tag}`).join(' ')
}

/** Title fallback for platforms that need one: the first line of the caption. */
export function deriveTitle(caption: string, max = CAPTION_LIMITS.youtube.title): string {
  const firstLine = (caption ?? '').split('\n').find((line) => line.trim().length > 0) ?? ''
  return clampText(firstLine, max)
}

export function youtubePrivacy(privacy: PublishPrivacy): 'public' | 'unlisted' | 'private' {
  return privacy === 'public' || privacy === 'unlisted' ? privacy : 'private'
}

export function tiktokPrivacy(privacy: PublishPrivacy): 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY' {
  if (privacy === 'public') return 'PUBLIC_TO_EVERYONE'
  if (privacy === 'friends') return 'MUTUAL_FOLLOW_FRIENDS'
  return 'SELF_ONLY'
}

/** Blocking problems with one platform's section of the composer. */
export function targetIssues(target: PublishTargetInput, fileAvailable: boolean): string[] {
  const issues: string[] = []
  if (!fileAvailable) issues.push('Choose a clip first.')
  if (target.platform === 'youtube') {
    const title = target.title.trim() || deriveTitle(target.caption)
    if (!title) issues.push('YouTube needs a title (or a caption to take it from).')
    if (title.length > CAPTION_LIMITS.youtube.title) issues.push('The YouTube title is longer than 100 characters.')
    if (target.caption.length > CAPTION_LIMITS.youtube.caption) issues.push('The YouTube description is longer than 5000 characters.')
  } else {
    const limit = CAPTION_LIMITS[target.platform].caption
    if (target.caption.length > limit) issues.push(`The caption is longer than ${limit} characters.`)
  }
  return issues
}

/** Non-blocking warnings about how the clip will be treated. */
export function platformWarnings(platform: SocialPlatform, check: MediaCheck): string[] {
  const warnings: string[] = []
  if (!check.vertical) warnings.push('Not a vertical video — Shorts, Reels and TikTok expect 9:16.')
  if (check.durationSec > SHORT_MAX_SECONDS[platform]) {
    const minutes = Math.round(SHORT_MAX_SECONDS[platform] / 60)
    warnings.push(`Longer than ${minutes} min: it will be posted as a normal video, not a short.`)
  }
  if (check.width > 0 && check.width < 540) warnings.push('Low resolution — it may look soft on phones.')
  return warnings
}

// ---------------------------------------------------------------------------
// TikTok: chunked upload plan
// ---------------------------------------------------------------------------

export const TIKTOK_MIN_CHUNK = 5_000_000
export const TIKTOK_MAX_CHUNK = 64_000_000

export interface ChunkRange {
  start: number
  /** Inclusive. */
  end: number
}

export interface ChunkPlan {
  chunkSize: number
  chunkCount: number
  ranges: ChunkRange[]
}

/**
 * TikTok wants 5–64 MB chunks (a single chunk for anything under 5 MB) and
 * `total_chunk_count` must equal ceil(size / chunk_size).
 */
export function planTiktokChunks(size: number): ChunkPlan {
  if (!Number.isFinite(size) || size <= 0) throw new Error('Invalid video size')
  let chunkSize: number
  if (size <= TIKTOK_MAX_CHUNK) {
    chunkSize = size
  } else {
    const count = Math.ceil(size / TIKTOK_MAX_CHUNK)
    chunkSize = Math.ceil(size / count)
    if (chunkSize < TIKTOK_MIN_CHUNK) chunkSize = TIKTOK_MIN_CHUNK
    if (chunkSize > TIKTOK_MAX_CHUNK) chunkSize = TIKTOK_MAX_CHUNK
  }
  const chunkCount = Math.ceil(size / chunkSize)
  const ranges: ChunkRange[] = []
  for (let index = 0; index < chunkCount; index += 1) {
    const start = index * chunkSize
    ranges.push({ start, end: Math.min(size, start + chunkSize) - 1 })
  }
  return { chunkSize, chunkCount, ranges }
}

export function tiktokInitBody(input: {
  caption: string
  privacy: PublishPrivacy
  size: number
  plan: ChunkPlan
  disableComments?: boolean
  disableDuet?: boolean
  disableStitch?: boolean
  coverTimeMs?: number
}): Record<string, unknown> {
  return {
    post_info: {
      title: clampText(input.caption, CAPTION_LIMITS.tiktok.caption),
      privacy_level: tiktokPrivacy(input.privacy),
      disable_comment: Boolean(input.disableComments),
      disable_duet: Boolean(input.disableDuet),
      disable_stitch: Boolean(input.disableStitch),
      video_cover_timestamp_ms: Math.max(0, Math.round(input.coverTimeMs ?? 1000))
    },
    source_info: {
      source: 'FILE_UPLOAD',
      video_size: input.size,
      chunk_size: input.plan.chunkSize,
      total_chunk_count: input.plan.chunkCount
    }
  }
}

// ---------------------------------------------------------------------------
// YouTube: resumable upload
// ---------------------------------------------------------------------------

export const YOUTUBE_UPLOAD_URL =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status'

export function youtubeInitBody(input: {
  title: string
  caption: string
  tags?: string[]
  privacy: PublishPrivacy
  madeForKids?: boolean
  /** 24 = Entertainment (clips), 20 = Gaming (full broadcasts). */
  categoryId?: string
  disableComments?: boolean
}): Record<string, unknown> {
  const title = clampText(input.title || deriveTitle(input.caption), CAPTION_LIMITS.youtube.title)
  return {
    snippet: {
      title,
      description: clampText(input.caption, CAPTION_LIMITS.youtube.caption),
      tags: (input.tags ?? []).slice(0, 15),
      categoryId: input.categoryId ?? '24'
    },
    status: {
      privacyStatus: youtubePrivacy(input.privacy),
      selfDeclaredMadeForKids: Boolean(input.madeForKids)
    }
  }
}

/** `Range: bytes=0-4095` -> 4096 (the next byte to send). Null when unusable. */
export function youtubeResumeOffset(rangeHeader: string | null | undefined): number | null {
  if (!rangeHeader) return null
  const match = /bytes=(\d+)-(\d+)/i.exec(rangeHeader)
  if (!match) return null
  const end = Number(match[2])
  return Number.isFinite(end) ? end + 1 : null
}

// ---------------------------------------------------------------------------
// Instagram: container + insights
// ---------------------------------------------------------------------------

export const INSTAGRAM_GRAPH = 'https://graph.instagram.com/v23.0'

export function instagramContainerParams(input: {
  caption: string
  videoUrl: string
  shareToFeed?: boolean
}): Record<string, string> {
  return {
    media_type: 'REELS',
    video_url: input.videoUrl,
    caption: clampText(input.caption, CAPTION_LIMITS.instagram.caption),
    share_to_feed: input.shareToFeed === false ? 'false' : 'true'
  }
}

export function instagramContainerState(status: string | undefined): 'ready' | 'pending' | 'error' {
  const value = (status ?? '').toUpperCase()
  if (value === 'FINISHED' || value === 'PUBLISHED') return 'ready'
  if (value === 'ERROR' || value === 'EXPIRED') return 'error'
  return 'pending'
}

export const INSTAGRAM_INSIGHT_METRICS = 'views,likes,comments,shares,saved'

/**
 * Which platforms a post actually goes to: selected by the user *and*
 * connected. Order is the order the composer shows them in.
 */
export function activePlatforms(
  enabled: Partial<Record<SocialPlatform, boolean>>,
  connected: Partial<Record<SocialPlatform, boolean>>
): SocialPlatform[] {
  const order: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']
  return order.filter((platform) => enabled[platform] === true && connected[platform] === true)
}

/**
 * A redirect URI that is just a host gets the app's `/callback` path, because
 * that is the only route the local endpoint answers and the only one Meta can
 * validate. Values with a real path are left alone.
 */
/**
 * The public callback URL for a platform when a shared HTTPS origin is set.
 * Only Instagram uses it automatically: Meta requires HTTPS, while TikTok's
 * sandbox only accepts http://127.0.0.1:<port>/callback (and production apps
 * can paste their own HTTPS URI into the per-platform field).
 */
export function resolvePublicRedirect(platform: SocialPlatform, baseUrl: string): string {
  const base = (baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!base) return ''
  if (platform === 'instagram') return normalizeRedirectUri(`${base}/callback`)
  return ''
}

export function normalizeRedirectUri(raw: string): string {
  const value = (raw ?? '').trim()
  if (!value) return ''
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return value
  }
  if (url.pathname === '' || url.pathname === '/') url.pathname = '/callback'
  url.hash = ''
  return url.toString().replace(/\/+$/, '')
}

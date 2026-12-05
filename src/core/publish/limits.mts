/**
 * Upload pacing: how many uploads a platform allows per day, how far apart they
 * should be, and what the queue should do when a limit is reached.
 *
 * Pure and Electron-free so `scripts/e2e-batch.mts` can test the decisions.
 */
import type { SocialPlatform } from '../../shared/types.ts'

export interface PlatformLimit {
  /** Uploads allowed per local calendar day. */
  dailyCap: number
  /** Minimum seconds between two uploads on the same platform. */
  gapSec: number
}

/**
 * Defaults mirror what each platform documents:
 * - YouTube: `videos.insert` costs 1,600 of the 10,000-unit daily quota → 6 a day.
 * - Instagram: Meta's content-publishing limit is 25 API-published posts per 24 h.
 * - TikTok: no published number; conservative spacing and a modest cap.
 */
export const DEFAULT_LIMITS: Record<SocialPlatform, PlatformLimit> = {
  youtube: { dailyCap: 6, gapSec: 20 },
  tiktok: { dailyCap: 12, gapSec: 60 },
  instagram: { dailyCap: 25, gapSec: 60 }
}

export interface PostLike {
  platform: SocialPlatform
  publishedAt: string
}

export function startOfLocalDay(now: Date): Date {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  return start
}

/** Next local midnight — when daily quotas reset. */
export function nextQuotaReset(now: Date): Date {
  const reset = startOfLocalDay(now)
  reset.setDate(reset.getDate() + 1)
  return reset
}

export function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

export function uploadsToday(posts: PostLike[], platform: SocialPlatform, now: Date): number {
  const start = startOfLocalDay(now).getTime()
  return posts.filter((post) => {
    if (post.platform !== platform) return false
    const published = new Date(post.publishedAt).getTime()
    return Number.isFinite(published) && published >= start
  }).length
}

export function lastUploadAt(posts: PostLike[], platform: SocialPlatform): number | null {
  let latest: number | null = null
  for (const post of posts) {
    if (post.platform !== platform) continue
    const published = new Date(post.publishedAt).getTime()
    if (Number.isFinite(published) && (latest === null || published > latest)) latest = published
  }
  return latest
}

export type LimitDecision =
  | { action: 'run' }
  | { action: 'wait'; waitSec: number; reason: string }
  | { action: 'defer'; until: string; reason: string }

/**
 * Decides whether the next upload to `platform` may start now.
 * Order matters: a pause (after a real quota error) beats the cap, the cap beats
 * the spacing.
 */
export function decideUpload(args: {
  posts: PostLike[]
  platform: SocialPlatform
  limit: PlatformLimit
  now: Date
  /** ISO time until which the platform is paused (after a quota error). */
  pausedUntil?: string | null
}): LimitDecision {
  const { posts, platform, limit, now, pausedUntil } = args
  const reset = nextQuotaReset(now).toISOString()

  if (pausedUntil) {
    const until = new Date(pausedUntil)
    if (!Number.isNaN(until.getTime()) && until.getTime() > now.getTime()) {
      return {
        action: 'defer',
        until: until.toISOString(),
        reason: `${platform} paused after a rate-limit error — resuming at ${formatClock(until.toISOString())}`
      }
    }
  }

  const used = uploadsToday(posts, platform, now)
  if (used >= limit.dailyCap) {
    return {
      action: 'defer',
      until: reset,
      reason: `${platform} daily cap reached (${used}/${limit.dailyCap}) — resuming after 00:00`
    }
  }

  const last = lastUploadAt(posts, platform)
  if (last !== null && limit.gapSec > 0) {
    const elapsed = (now.getTime() - last) / 1000
    if (elapsed < limit.gapSec) {
      const waitSec = Math.ceil(limit.gapSec - elapsed)
      return { action: 'wait', waitSec, reason: `cooling down ${waitSec}s before the next ${platform} upload` }
    }
  }

  return { action: 'run' }
}

/** Recognises the platforms' quota / rate-limit answers. */
export function isQuotaError(message: string | undefined): boolean {
  const text = (message ?? '').toLowerCase()
  if (!text) return false
  return (
    text.includes('quota') ||
    text.includes('rate limit') ||
    text.includes('rate_limit') ||
    text.includes('too many requests') ||
    text.includes('spam_risk') ||
    text.includes('(#4)') ||
    text.includes('(#32)') ||
    text.includes('429')
  )
}

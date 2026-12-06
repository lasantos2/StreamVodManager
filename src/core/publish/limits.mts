/**
 * Upload pacing. There is no local daily cap any more: the app uploads as many
 * clips as you ask for and only stops when the platform itself answers with a
 * quota or rate-limit error. That error pauses the platform until the next
 * local midnight, when the queue carries on by itself.
 *
 * Pure and Electron-free so `scripts/e2e-batch.mts` can test the decisions.
 */
import type { SocialPlatform } from '../../shared/types.ts'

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

/** How many uploads this platform already accepted today (shown in the UI). */
export function uploadsToday(posts: PostLike[], platform: SocialPlatform, now: Date): number {
  const start = startOfLocalDay(now).getTime()
  return posts.filter((post) => {
    if (post.platform !== platform) return false
    const published = new Date(post.publishedAt).getTime()
    return Number.isFinite(published) && published >= start
  }).length
}

export type LimitDecision = { action: 'run' } | { action: 'defer'; until: string; reason: string }

/**
 * Whether the next upload to `platform` may start now. The only reason to wait
 * is a pause set from a real quota/rate-limit answer from the platform.
 */
export function decideUpload(args: {
  platform: SocialPlatform
  now: Date
  /** ISO time until which the platform is paused (after a quota error). */
  pausedUntil?: string | null
}): LimitDecision {
  const { platform, now, pausedUntil } = args

  if (pausedUntil) {
    const until = new Date(pausedUntil)
    if (!Number.isNaN(until.getTime()) && until.getTime() > now.getTime()) {
      return {
        action: 'defer',
        until: until.toISOString(),
        reason: `${platform} stopped us with a quota error — trying again after ${formatClock(until.toISOString())}`
      }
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
    text.includes('429') ||
    text.includes('daily limit')
  )
}

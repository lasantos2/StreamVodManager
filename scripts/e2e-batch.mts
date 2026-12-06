#!/usr/bin/env node
/**
 * Multi-clip publishing logic: per-platform pacing/quota decisions and the batch
 * bookkeeping (summaries, field inheritance, estimates, CSV log). No network.
 *
 *   npm run e2e-batch
 */
import assert from 'node:assert/strict'
import {
  DEFAULT_LIMITS,
  decideUpload,
  isQuotaError,
  nextQuotaReset,
  startOfLocalDay,
  uploadsToday,
  type PostLike
} from '../src/core/publish/limits.mts'
import {
  applyNameTemplate,
  clipFormatIssues,
  formatsOf,
  formatTimecode,
  normaliseClipWindow,
  planUploads
} from '../src/core/publish/clips.mts'
import {
  batchLogCsv,
  describeSummary,
  estimateBatchSeconds,
  resolveClipFields,
  summariseJobs
} from '../src/core/publish/batch.mts'
import type { PublishBatch, PublishJob, SocialPlatform } from '../src/shared/types.ts'

let checks = 0
function check(condition: unknown, message: string): void {
  checks += 1
  assert.ok(condition, message)
}
function equal<T>(actual: T, expected: T, message: string): void {
  checks += 1
  assert.deepEqual(actual, expected, message)
}

const now = new Date(2026, 11, 5, 14, 30, 0) // local time, 5 Dec 2026 14:30
const iso = (date: Date): string => date.toISOString()
const minutesAgo = (minutes: number): Date => new Date(now.getTime() - minutes * 60_000)

// ---------------------------------------------------------------------------
// limits
// ---------------------------------------------------------------------------
equal(startOfLocalDay(now).getHours(), 0, 'day starts at local midnight')
equal(nextQuotaReset(now).getDate(), 6, 'the quota resets at the next local midnight')
equal(nextQuotaReset(now).getHours(), 0, 'reset is exactly midnight')
equal(nextQuotaReset(now).getTime() > now.getTime(), true, 'reset is in the future')

const today: PostLike[] = [
  { platform: 'youtube', publishedAt: iso(minutesAgo(60)) },
  { platform: 'youtube', publishedAt: iso(minutesAgo(30)) },
  { platform: 'youtube', publishedAt: iso(new Date(now.getTime() - 24 * 3600_000)) } // yesterday
]
equal(uploadsToday(today, 'youtube', now), 2, 'only today\'s uploads count')
equal(uploadsToday(today, 'tiktok', now), 0, 'other platforms are independent')

equal(
  decideUpload({ posts: [], platform: 'youtube', limit: DEFAULT_LIMITS.youtube, now }).action,
  'run',
  'an empty day can upload straight away'
)

{
  const gapPosts: PostLike[] = [{ platform: 'youtube', publishedAt: iso(minutesAgo(1 / 6)) }] // 10 s ago
  const decision = decideUpload({ posts: gapPosts, platform: 'youtube', limit: DEFAULT_LIMITS.youtube, now })
  check(decision.action === 'wait', 'a recent upload makes the next one wait for the gap')
  if (decision.action === 'wait') {
    check(decision.waitSec >= 9 && decision.waitSec <= 10, `gap wait is about 10 s (got ${decision.waitSec})`)
    check(/cooling down/i.test(decision.reason), 'the wait explains itself')
  }
}

{
  const old: PostLike[] = [{ platform: 'youtube', publishedAt: iso(new Date(now.getTime() - 5 * 60_000)) }]
  equal(
    decideUpload({ posts: old, platform: 'youtube', limit: DEFAULT_LIMITS.youtube, now }).action,
    'run',
    'five minutes later the gap has passed'
  )
}

{
  const full: PostLike[] = Array.from({ length: 6 }, (_, index) => ({
    platform: 'youtube' as const,
    publishedAt: iso(new Date(now.getTime() - (index + 1) * 10 * 60_000))
  }))
  const decision = decideUpload({ posts: full, platform: 'youtube', limit: DEFAULT_LIMITS.youtube, now })
  check(decision.action === 'defer', 'the sixth upload fills YouTube\'s daily cap')
  if (decision.action === 'defer') {
    check(/daily cap/i.test(decision.reason), 'the deferral says why')
    equal(new Date(decision.until).getDate(), 6, 'and when it resumes')
  }
}

{
  const decision = decideUpload({
    posts: [],
    platform: 'youtube',
    limit: DEFAULT_LIMITS.youtube,
    now,
    pausedUntil: iso(new Date(now.getTime() + 3 * 3600_000))
  })
  check(decision.action === 'defer', 'a paused platform defers even with quota left')
  if (decision.action === 'defer') check(/paused/i.test(decision.reason), 'the reason mentions the pause')
}

{
  const decision = decideUpload({
    posts: [],
    platform: 'youtube',
    limit: DEFAULT_LIMITS.youtube,
    now,
    pausedUntil: iso(minutesAgo(120))
  })
  equal(decision.action, 'run', 'an expired pause does not block anything')
}

check(isQuotaError('The request cannot be completed because you have exceeded your quota.'), 'quotaExceeded detected')
check(isQuotaError('[403] quotaExceeded'), 'raw quota code detected')
check(isQuotaError('spam_risk_too_many_posts'), 'TikTok spam risk detected')
check(isQuotaError('(#4) Application request limit reached'), 'Instagram rate limit detected')
check(isQuotaError('HTTP 429 Too Many Requests'), '429 detected')
check(!isQuotaError('invalid access token'), 'auth errors are not quota errors')
check(!isQuotaError(''), 'empty message is not a quota error')

// ---------------------------------------------------------------------------
// batch bookkeeping
// ---------------------------------------------------------------------------
function job(overrides: Partial<PublishJob> = {}): PublishJob {
  return {
    id: Math.random().toString(36).slice(2),
    platform: 'youtube',
    filePath: 'C:/clips/a.mp4',
    fileName: 'a.mp4',
    caption: 'caption',
    target: { platform: 'youtube', enabled: true, title: 'T', caption: 'caption', privacy: 'public' },
    status: 'queued',
    progress: 0,
    phase: 'queued',
    createdAt: iso(now),
    clipIndex: 0,
    clipLabel: '12:50 — Balls near me :3',
    attempts: 0,
    ...overrides
  }
}

{
  const jobs: PublishJob[] = [
    job({ status: 'posted', verified: true, postId: 'p1', clipIndex: 0 }),
    job({ status: 'posted', verified: true, postId: 'p2', clipIndex: 1 }),
    job({ status: 'posted', verified: false, postId: 'p3', clipIndex: 2 }),
    job({ status: 'failed', error: 'quota', clipIndex: 3 }),
    job({ status: 'queued', deferredUntil: iso(new Date(now.getTime() + 3600_000)), clipIndex: 4 }),
    job({ status: 'queued', clipIndex: 5 }),
    job({ status: 'cancelled', clipIndex: 6 })
  ]
  const summary = summariseJobs(jobs, now)
  equal(summary.requested, 7, 'all jobs counted')
  equal(summary.posted, 3, 'posted counted')
  equal(summary.verified, 2, 'verified counted')
  equal(summary.failed, 1, 'failed counted')
  equal(summary.waiting, 1, 'deferred jobs count as waiting')
  equal(summary.pending, 1, 'runnable queued jobs count as pending')
  equal(summary.cancelled, 1, 'cancelled counted')
  check(/3 published/.test(describeSummary(summary)), 'summary text lists published count')
  check(/waiting for quota/.test(describeSummary(summary)), 'summary text lists waiting jobs')
}

{
  const defaults = { title: '', caption: 'base caption #shorts', tags: ['shorts'] }
  const inherited = resolveClipFields(defaults)
  equal(inherited.caption, 'base caption #shorts', 'caption inherited')
  equal(inherited.title, 'base caption #shorts', 'title derived from the caption when the default is empty')
  equal(inherited.tags, ['shorts'], 'tags inherited')

  const custom = resolveClipFields(defaults, { title: 'Clutch 1v4', caption: 'own caption', tags: 'clutch, ace' })
  equal(custom.title, 'Clutch 1v4', 'title override wins')
  equal(custom.caption, 'own caption', 'caption override wins')
  equal(custom.tags, ['clutch', 'ace'], 'tags override parsed')

  const clearedTags = resolveClipFields(defaults, { tags: '' })
  equal(clearedTags.tags, [], 'an empty tags override clears the tags')

  const emptyTitle = resolveClipFields(defaults, { title: '   ' })
  equal(emptyTitle.title, 'base caption #shorts', 'an empty title falls back to the derived title (YouTube needs one)')

  const captionOnly = resolveClipFields({ ...defaults, title: '' }, { caption: 'new caption' })
  equal(captionOnly.title, 'new caption', 'the derived title follows an overridden caption')
}

{
  const jobs = [job({ clipIndex: 0 }), job({ clipIndex: 0, platform: 'tiktok' }), job({ clipIndex: 1 }), job({ clipIndex: 1, platform: 'tiktok' })]
  const estimate = estimateBatchSeconds(jobs, DEFAULT_LIMITS)
  // 2 clips × 45 s export + 4 uploads × 45 s + one YouTube gap (20 s) + one TikTok gap (60 s)
  equal(estimate, 2 * 45 + 4 * 45 + 20 + 60, 'estimate adds exports, uploads and platform gaps')
  equal(estimateBatchSeconds([], DEFAULT_LIMITS), 0, 'an empty batch takes no time')
}

{
  const batch: PublishBatch = {
    id: 'batch-1',
    createdAt: iso(now),
    label: 'Ranked grind, "12 clips"',
    clipCount: 2,
    jobCount: 2,
    platforms: ['youtube']
  }
  const csv = batchLogCsv(batch, [
    job({ status: 'posted', postId: 'p1', postUrl: 'https://youtu.be/p1', verified: true, finishedAt: iso(now) }),
    job({ status: 'failed', error: 'quota exceeded, try later', clipIndex: 1 })
  ])
  const lines = csv.split('\r\n')
  equal(lines.length, 3, 'header plus one row per job')
  check(lines[0]?.startsWith('batch,batch_label,clip_index'), 'header present')
  check(csv.includes('"Ranked grind, ""12 clips"""'), 'commas and quotes are escaped in the batch label')
  check(csv.includes('"quota exceeded, try later"'), 'error text with a comma is quoted')
  check(csv.includes('https://youtu.be/p1'), 'post link included')
  check(csv.includes(',yes,'), 'verification flag included')
}

// ---------------------------------------------------------------------------
// clip formats, windows and name templates
// ---------------------------------------------------------------------------
equal(formatsOf('shorts'), ['shorts'], 'a short is one upload')
equal(formatsOf('full'), ['full'], 'a full video is one upload')
equal(formatsOf('both'), ['shorts', 'full'], 'both means a short then the full video')

const allPlatforms: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']
equal(planUploads('shorts', allPlatforms).length, 3, 'shorts go to every platform')
equal(
  planUploads('full', allPlatforms).map((upload) => upload.platform),
  ['youtube', 'tiktok'],
  'the full landscape video never goes to Instagram'
)
equal(planUploads('both', allPlatforms).length, 5, 'both = 2 uploads per platform minus full x Instagram')
equal(
  planUploads('both', allPlatforms).filter((upload) => upload.format === 'full').length,
  2,
  'both still skips the full variant on Instagram'
)
equal(planUploads('shorts', []).length, 0, 'no platform means no uploads')

check(clipFormatIssues('full', allPlatforms).length === 1, 'full + Instagram is a blocking issue')
check(/Instagram/i.test(clipFormatIssues('full', allPlatforms)[0] ?? ''), 'the issue names Instagram')
equal(clipFormatIssues('full', ['youtube', 'tiktok']).length, 0, 'full is fine for YouTube and TikTok')
equal(clipFormatIssues('both', allPlatforms).length, 0, 'both works with Instagram (it takes the short)')
equal(clipFormatIssues('shorts', allPlatforms).length, 0, 'shorts are always fine')

equal(formatTimecode(770), '12:50', 'timecode under an hour')
equal(formatTimecode(3725), '1:02:05', 'timecode with hours')
equal(formatTimecode(45), '0:45', 'timecode pads seconds')
equal(
  applyNameTemplate('Base #{n} - {time}', { n: 3, time: '12:50', desc: 'clutch' }),
  'Base #3 - 12:50',
  'number and time tokens expand'
)
equal(
  applyNameTemplate('{desc} / {time}', { n: 1, time: '0:30', desc: 'Balls near me 3' }),
  'Balls near me 3 / 0:30',
  'the description token expands'
)
equal(applyNameTemplate('{nope} {n}', { n: 2, time: '0:01', desc: '' }), '{nope} 2', 'unknown tokens are left alone')
equal(applyNameTemplate('  spaced   out  ', { n: 1, time: '', desc: '' }), 'spaced out', 'spaces are tidied')
equal(applyNameTemplate('', { n: 1, time: '', desc: '' }), '', 'an empty template stays empty')

{
  const fixed = normaliseClipWindow(30, 10, 3600)
  equal(fixed, { startSec: 30, endSec: 35 }, 'an inverted window becomes the minimum five seconds')
  const extended = normaliseClipWindow(100, 102, 3600)
  equal(extended.endSec - extended.startSec, 5, 'windows shorter than five seconds are widened')
  const clamped = normaliseClipWindow(-10, 9999, 300)
  equal(clamped.startSec >= 0 && clamped.endSec <= 300, true, 'the window stays inside the VOD')
  const atEnd = normaliseClipWindow(298, 299, 300)
  equal(atEnd.endSec, 300, 'a window at the end of the VOD clamps to its duration')
  check(atEnd.endSec > atEnd.startSec, 'the window keeps a positive length')
}

console.log(`\nAll ${checks} batch checks passed.`)

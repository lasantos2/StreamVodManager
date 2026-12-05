/**
 * Batch bookkeeping for multi-clip publishing: summaries, per-clip field
 * inheritance (defaults + overrides), duration estimates and the CSV log.
 *
 * Pure and Electron-free so `scripts/e2e-batch.mts` can test it.
 */
import type { BatchSummary, PublishBatch, PublishJob, SocialPlatform } from '../../shared/types.ts'
import { deriveTitle, parseTags } from './plans.mts'
import type { PlatformLimit } from './limits.mts'

export const ACTIVE_PUBLISH_STATUSES: PublishJob['status'][] = ['queued', 'exporting', 'uploading', 'processing']

export function isActiveStatus(status: PublishJob['status']): boolean {
  return ACTIVE_PUBLISH_STATUSES.includes(status)
}

/** Counts for the batch card: what was requested, what landed, what waits. */
export function summariseJobs(jobs: PublishJob[], now: Date = new Date()): BatchSummary {
  const summary: BatchSummary = {
    requested: jobs.length,
    posted: 0,
    failed: 0,
    pending: 0,
    waiting: 0,
    cancelled: 0,
    verified: 0
  }
  for (const job of jobs) {
    if (job.status === 'posted') summary.posted += 1
    else if (job.status === 'failed') summary.failed += 1
    else if (job.status === 'cancelled') summary.cancelled += 1
    else if (job.deferredUntil && new Date(job.deferredUntil).getTime() > now.getTime()) summary.waiting += 1
    else summary.pending += 1
    if (job.verified) summary.verified += 1
  }
  return summary
}

export interface ClipFieldDefaults {
  title: string
  caption: string
  tags: string[]
}

/** Only the fields the user marked as custom for this clip. */
export interface ClipFieldOverrides {
  title?: string
  caption?: string
  tags?: string
}

/**
 * Defaults + per-field overrides. An override that exists wins even when it is
 * empty (the user deliberately cleared it); only `undefined` means "inherit".
 */
export function resolveClipFields(
  defaults: ClipFieldDefaults,
  overrides: ClipFieldOverrides = {}
): { title: string; caption: string; tags: string[] } {
  const caption = overrides.caption !== undefined ? overrides.caption : defaults.caption
  const rawTitle = overrides.title !== undefined ? overrides.title : defaults.title
  const title = rawTitle.trim() ? rawTitle : deriveTitle(caption)
  const tags = overrides.tags !== undefined ? parseTags(overrides.tags) : defaults.tags
  return { title, caption, tags }
}

/** Rough wall-clock estimate for the review bar; exports dominate. */
export function estimateBatchSeconds(jobs: PublishJob[], limits: Record<SocialPlatform, PlatformLimit>): number {
  if (jobs.length === 0) return 0
  const clips = new Set(jobs.map((job) => job.clipIndex ?? 0)).size
  const exportSeconds = clips * 45
  const uploadSeconds = jobs.length * 45
  const perPlatform = new Map<SocialPlatform, number>()
  for (const job of jobs) perPlatform.set(job.platform, (perPlatform.get(job.platform) ?? 0) + 1)
  let gapSeconds = 0
  for (const [platform, count] of perPlatform) {
    gapSeconds += Math.max(0, count - 1) * (limits[platform]?.gapSec ?? 0)
  }
  return exportSeconds + uploadSeconds + gapSeconds
}

function csvCell(value: unknown): string {
  const text = value === undefined || value === null ? '' : String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** One row per job: the audit trail the user can keep. */
export function batchLogCsv(batch: PublishBatch, jobs: PublishJob[]): string {
  const header = [
    'batch',
    'batch_label',
    'clip_index',
    'clip',
    'platform',
    'status',
    'attempts',
    'post_id',
    'post_url',
    'finished_at',
    'verified',
    'verify_note',
    'error'
  ]
  const rows = jobs.map((job) =>
    [
      batch.id,
      batch.label,
      job.clipIndex ?? '',
      job.clipLabel ?? job.fileName,
      job.platform,
      job.status,
      job.attempts ?? 0,
      job.postId ?? '',
      job.postUrl ?? '',
      job.finishedAt ?? '',
      job.verified === undefined ? '' : job.verified ? 'yes' : 'no',
      job.verifyNote ?? '',
      job.error ?? ''
    ]
      .map(csvCell)
      .join(',')
  )
  return [header.join(','), ...rows].join('\r\n')
}

/** A short human summary for toasts and batch cards. */
export function describeSummary(summary: BatchSummary): string {
  const parts: string[] = []
  if (summary.posted > 0) parts.push(`${summary.posted} published`)
  if (summary.waiting > 0) parts.push(`${summary.waiting} waiting for quota`)
  if (summary.pending > 0) parts.push(`${summary.pending} in progress`)
  if (summary.failed > 0) parts.push(`${summary.failed} failed`)
  if (summary.cancelled > 0) parts.push(`${summary.cancelled} cancelled`)
  if (parts.length === 0) return 'nothing to do'
  const text = parts.join(' · ')
  return summary.verified > 0 ? `${text} · ${summary.verified} verified` : text
}

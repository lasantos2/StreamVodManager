/**
 * Publish queue.
 *
 * A batch is a list of clips (one per marker, or a chosen file) × the platforms
 * the user enabled. Each clip is exported once through the clip queue and then
 * uploaded platform by platform, paced by `limits.mts` (YouTube's daily upload
 * quota is the real constraint), recorded in `PostRecord`s and confirmed later
 * by `verifyBatch`.
 */
import { randomUUID } from 'node:crypto'
import { stat, writeFile } from 'node:fs/promises'
import type {
  BatchView,
  ClipDraftInput,
  ClipFormat,
  ClipFormatChoice,
  ClipSpec,
  Job,
  JobOutput,
  MediaCheck,
  PublishBatch,
  PublishBatchRequest,
  PublishJob,
  PublishPrivacy,
  PublishRequest,
  PublishSource,
  PublishTargetInput,
  PostMetrics,
  PostRecord,
  SocialPlatform
} from '@shared/types'
import { uploadToCatbox } from '@core/publish/catbox.mts'
import { targetIssues } from '@core/publish/plans.mts'
import { ACTIVE_PUBLISH_STATUSES, batchLogCsv, describeSummary, summariseJobs } from '@core/publish/batch.mts'
import { DEFAULT_LIMITS, decideUpload, isQuotaError, nextQuotaReset, type LimitDecision, type PlatformLimit } from '@core/publish/limits.mts'
import { clipFormatIssues, planUploads } from '@core/publish/clips.mts'
import { probeMedia } from '@core/exporter.mts'
import type { ToolPaths } from '@core/tools.mts'
import type { Store } from '../store'
import type { AccountsLike } from './accounts'

/** The slice of the clip queue the publisher uses. */
export interface ClipExporter {
  enqueueOne(spec: ClipSpec, opts: { vertical: boolean; keepSource?: boolean }): Job
  waitForCompletion(jobId: string): Promise<Job>
  get(jobId: string): Job | undefined
}

export interface PublisherDeps {
  store: Store
  accounts: AccountsLike
  tools: () => Promise<ToolPaths>
  clips: ClipExporter
  emitJob: (job: PublishJob) => void
  emitPosts: (posts: PostRecord[]) => void
  toast: (kind: 'info' | 'success' | 'error', message: string) => void
  mock?: boolean
}

const PLATFORMS: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

export class Publisher {
  private controllers = new Map<string, AbortController>()
  private running = false

  constructor(private deps: PublisherDeps) {}

  // ---------------------------------------------------------------- reading

  jobs(): PublishJob[] {
    return [...this.deps.store.state.publishJobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  posts(): PostRecord[] {
    return [...this.deps.store.state.posts].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
  }

  batchJobs(batchId: string): PublishJob[] {
    return this.jobs()
      .filter((job) => job.batchId === batchId)
      .sort((a, b) => (a.clipIndex ?? 0) - (b.clipIndex ?? 0) || a.platform.localeCompare(b.platform))
  }

  batches(): BatchView[] {
    return [...this.deps.store.state.publishBatches]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((batch) => {
        const jobs = this.batchJobs(batch.id)
        return { batch, summary: summariseJobs(jobs), jobs }
      })
  }

  /** Finished clip exports (the "choose a file" path and older batches). */
  sources(): PublishSource[] {
    if (this.deps.mock) {
      const now = new Date().toISOString()
      return [
        {
          path: 'C:\\Users\\you\\Videos\\StreamVODManager\\teststreamer_2026-11-20_native_shorts.mp4',
          fileName: 'teststreamer_2026-11-20_00-12-30_insane clutch_shorts.mp4',
          kind: 'vertical',
          width: 1080,
          height: 1920,
          durationSec: 30,
          createdAt: now,
          vodTitle: 'Ranked grind to Diamond'
        }
      ]
    }
    const out: PublishSource[] = []
    for (const job of this.deps.store.state.jobs) {
      for (const output of job.outputs ?? []) {
        out.push({
          path: output.path,
          fileName: fileNameOf(output.path),
          kind: output.kind,
          width: output.width,
          height: output.height,
          durationSec: output.durationSec,
          createdAt: job.finishedAt ?? job.createdAt,
          vodTitle: job.vodTitle
        })
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40)
  }

  /** ffprobe-based pre-flight so the composer can warn about framing and length. */
  async checkFile(path: string): Promise<MediaCheck> {
    if (this.deps.mock) return { width: 1080, height: 1920, durationSec: 30, vertical: true, warnings: [] }
    const tools = await this.deps.tools()
    if (!tools.ffprobe) throw new Error('ffprobe is missing — open Settings → Tools and download the tools again.')
    const info = await probeMedia(tools.ffprobe, path)
    const vertical = info.height > info.width
    const warnings: string[] = []
    if (!vertical) warnings.push('This file is landscape — Shorts, Reels and TikTok expect a 9:16 video.')
    return { width: info.width, height: info.height, durationSec: info.durationSec, vertical, warnings }
  }

  // --------------------------------------------------------------- enqueue

  private normaliseTarget(target: PublishTargetInput): PublishTargetInput {
    const privacy: PublishPrivacy =
      target.platform === 'instagram' ? 'public' : target.platform === 'tiktok' && target.privacy === 'unlisted' ? 'friends' : target.privacy
    return {
      ...target,
      privacy,
      caption: target.caption ?? '',
      title: target.title ?? '',
      tags: (target.tags ?? []).filter(Boolean),
      coverTimeMs: Math.max(0, Math.round(target.coverTimeMs ?? 1000))
    }
  }

  private async assertClipUsable(clip: ClipDraftInput, index: number): Promise<void> {
    const label = clip.label || `clip ${index + 1}`
    if (!clip.clipSpec && !clip.filePath) throw new Error(`${label}: no video source (no marker window and no file).`)
    const choice = clip.filePath ? 'full' : (clip.formats ?? 'shorts')
    const formatIssues = clipFormatIssues(choice, clip.targets.map((target) => target.platform))
    if (formatIssues.length > 0) throw new Error(`${label}: ${formatIssues[0]}`)
    if (clip.filePath && !this.deps.mock) {
      const info = await stat(clip.filePath).catch(() => null)
      if (!info?.isFile()) throw new Error(`${label}: the file no longer exists (${clip.filePath}).`)
    }
    if (!Array.isArray(clip.targets) || clip.targets.length === 0) throw new Error(`${label}: no platform selected.`)
    for (const target of clip.targets) {
      const issues = targetIssues(target, true)
      if (issues.length > 0) throw new Error(`${label} · ${target.platform}: ${issues[0]}`)
      const account = this.deps.accounts.list().find((state) => state.platform === target.platform)
      if (!account?.connected) throw new Error(`${label}: connect your ${target.platform} account first (Settings → Publishing accounts).`)
    }
  }

  /**
   * Queues every clip × platform as one batch. Nothing is queued if any clip is
   * invalid, so a batch is always complete.
   */
  async enqueueBatch(request: PublishBatchRequest): Promise<{ batch: PublishBatch; jobs: PublishJob[] }> {
    const clips = (request.clips ?? []).filter((clip) => clip && Array.isArray(clip.targets) && clip.targets.length > 0)
    if (clips.length === 0) throw new Error('Select at least one clip and one platform.')
    for (const [index, clip] of clips.entries()) await this.assertClipUsable(clip, index)

    const createdAt = new Date().toISOString()
    const platforms = new Set<SocialPlatform>()
    let jobCount = 0
    const planned: Array<{
      clip: ClipDraftInput
      clipIndex: number
      choice: ClipFormatChoice
      uploads: Array<{ format: ClipFormat; target: PublishTargetInput }>
    }> = []
    clips.forEach((clip, clipIndex) => {
      const targets = clip.targets.filter((target) => target.enabled !== false).map((target) => this.normaliseTarget(target))
      if (targets.length === 0) return
      // A chosen file is published as it is; a marker clip follows its format choice.
      const choice: ClipFormatChoice = clip.filePath ? 'full' : (clip.formats ?? 'shorts')
      const byPlatform = new Map(targets.map((target) => [target.platform, target]))
      const uploads = planUploads(choice, targets.map((target) => target.platform)).map((plan) => ({
        format: plan.format,
        target: byPlatform.get(plan.platform) as PublishTargetInput
      }))
      for (const target of targets) platforms.add(target.platform)
      jobCount += uploads.length
      planned.push({ clip, clipIndex, choice, uploads })
    })
    if (planned.length === 0) throw new Error('Select at least one platform for the selected clips.')

    const batch: PublishBatch = {
      id: randomUUID(),
      createdAt,
      label: request.label?.trim() || `${clips.length} clip${clips.length === 1 ? '' : 's'}`,
      clipCount: planned.length,
      jobCount,
      platforms: [...platforms]
    }

    const jobs: PublishJob[] = []
    for (const entry of planned) {
      for (const upload of entry.uploads) {
        const job: PublishJob = {
          id: randomUUID(),
          platform: upload.target.platform,
          filePath: entry.clip.filePath ?? '',
          fileName: entry.clip.filePath ? fileNameOf(entry.clip.filePath) : entry.clip.label,
          caption: upload.target.caption,
          target: upload.target,
          status: 'queued',
          progress: 0,
          phase: 'queued',
          createdAt,
          batchId: batch.id,
          batchLabel: batch.label,
          clipIndex: entry.clipIndex,
          clipLabel: entry.clip.label,
          clipSpec: entry.clip.clipSpec,
          format: upload.format,
          clipFormats: entry.choice,
          attempts: 0
        }
        jobs.push(job)
      }
    }

    this.deps.store.state.publishBatches.unshift(batch)
    this.deps.store.state.publishJobs.push(...jobs)
    for (const job of jobs) this.deps.emitJob(job)
    this.deps.store.touch()
    void this.deps.store.persist()
    void this.pump()
    return { batch, jobs }
  }

  /** Single-clip shortcut kept for the "choose a file" flow. */
  async enqueue(request: PublishRequest): Promise<PublishJob[]> {
    const { jobs } = await this.enqueueBatch({
      label: `1 clip · ${fileNameOf(request.filePath)}`,
      clips: [
        {
          key: request.filePath,
          filePath: request.filePath,
          label: fileNameOf(request.filePath),
          targets: request.targets.filter((target) => target.enabled !== false)
        }
      ]
    })
    return jobs
  }

  // ---------------------------------------------------------------- control

  cancel(id: string): void {
    const job = this.deps.store.state.publishJobs.find((item) => item.id === id)
    if (!job) return
    if (ACTIVE_PUBLISH_STATUSES.includes(job.status)) {
      this.controllers.get(id)?.abort()
      this.update(job, { phase: 'cancelling…' })
    } else if (job.status === 'queued') {
      this.update(job, { status: 'cancelled', phase: 'cancelled', finishedAt: new Date().toISOString() })
    }
  }

  cancelWaiting(batchId: string): PublishJob[] {
    for (const job of this.batchJobs(batchId)) {
      if (job.status === 'queued') this.update(job, { status: 'cancelled', phase: 'cancelled', finishedAt: new Date().toISOString() })
    }
    void this.deps.store.persist()
    return this.batchJobs(batchId)
  }

  retry(id: string): void {
    const job = this.deps.store.state.publishJobs.find((item) => item.id === id)
    if (!job || ACTIVE_PUBLISH_STATUSES.includes(job.status)) return
    this.update(job, {
      status: 'queued',
      phase: 'queued',
      progress: 0,
      error: undefined,
      finishedAt: undefined,
      deferredUntil: undefined,
      verified: undefined,
      verifyNote: undefined
    })
    void this.pump()
  }

  retryFailed(batchId: string): PublishJob[] {
    for (const job of this.batchJobs(batchId)) {
      if (job.status === 'failed') {
        this.update(job, {
          status: 'queued',
          phase: 'queued',
          progress: 0,
          error: undefined,
          finishedAt: undefined,
          deferredUntil: undefined
        })
      }
    }
    void this.pump()
    return this.batchJobs(batchId)
  }

  clearFinished(): PublishJob[] {
    this.deps.store.state.publishJobs = this.deps.store.state.publishJobs.filter((job) => ACTIVE_PUBLISH_STATUSES.includes(job.status))
    const liveBatches = new Set(this.deps.store.state.publishJobs.map((job) => job.batchId).filter(Boolean))
    this.deps.store.state.publishBatches = this.deps.store.state.publishBatches.filter((batch) => liveBatches.has(batch.id))
    void this.deps.store.persist()
    return this.jobs()
  }

  removePost(id: string): PostRecord[] {
    this.deps.store.state.posts = this.deps.store.state.posts.filter((post) => post.id !== id)
    void this.deps.store.persist()
    this.deps.emitPosts(this.posts())
    return this.posts()
  }

  // ------------------------------------------------------------ verify + log

  /** Re-queries each platform for the batch's post ids. */
  async verifyBatch(batchId: string): Promise<PublishJob[]> {
    const jobs = this.batchJobs(batchId).filter((job) => job.status === 'posted' && job.postId)
    if (jobs.length === 0) return this.batchJobs(batchId)

    if (this.deps.mock) {
      const checkedAt = new Date().toISOString()
      for (const job of jobs) this.update(job, { verified: true, verifiedAt: checkedAt, verifyNote: 'confirmed (mock post)' })
      const summary = summariseJobs(this.batchJobs(batchId))
      this.deps.toast('success', `Verification: ${summary.verified}/${summary.posted} posts confirmed`)
      return this.batchJobs(batchId)
    }

    for (const platform of PLATFORMS) {
      const platformJobs = jobs.filter((job) => job.platform === platform)
      if (platformJobs.length === 0) continue
      const adapter = this.deps.accounts.adapter(platform)
      if (!adapter.verifyPosts) {
        for (const job of platformJobs) {
          this.update(job, { verified: false, verifiedAt: new Date().toISOString(), verifyNote: `${platform} cannot be verified from the app` })
        }
        continue
      }
      try {
        const { creds, token } = await this.deps.accounts.accessToken(platform)
        const records: PostRecord[] = platformJobs.map((job) => ({
          id: job.id,
          platform,
          postId: job.postId as string,
          caption: job.caption,
          fileName: job.fileName,
          filePath: job.filePath,
          publishedAt: job.finishedAt ?? job.createdAt,
          postUrl: job.postUrl
        }))
        const results = await adapter.verifyPosts(creds, token, records)
        const checkedAt = new Date().toISOString()
        for (const job of platformJobs) {
          const result = job.postId ? results.get(job.postId) : undefined
          this.update(job, {
            verified: Boolean(result?.ok),
            verifiedAt: checkedAt,
            verifyNote: result?.ok ? result.note : (result?.note ?? 'the platform did not return this post'),
            ...(result?.url && !job.postUrl ? { postUrl: result.url } : {})
          })
        }
      } catch (err) {
        const text = messageOf(err)
        for (const job of platformJobs) {
          this.update(job, { verified: false, verifiedAt: new Date().toISOString(), verifyNote: text })
        }
      }
    }

    void this.deps.store.persist()
    const summary = summariseJobs(this.batchJobs(batchId))
    this.deps.toast(
      summary.verified >= summary.posted && summary.posted > 0 ? 'success' : 'error',
      `Verification: ${summary.verified}/${summary.posted} posts confirmed`
    )
    return this.batchJobs(batchId)
  }

  async exportBatchLog(batchId: string, targetPath: string): Promise<string> {
    const batch = this.deps.store.state.publishBatches.find((item) => item.id === batchId)
    if (!batch) throw new Error('Batch not found')
    const csv = batchLogCsv(batch, this.batchJobs(batchId))
    await writeFile(targetPath, csv, 'utf8')
    return targetPath
  }

  // ------------------------------------------------------------------ queue

  /** Kicks the queue; called at start-up so yesterday's deferred clips resume. */
  start(): void {
    void this.pump()
  }

  private limits(): Record<SocialPlatform, PlatformLimit> {
    const settings = this.deps.store.settings
    return {
      youtube: { dailyCap: Math.max(1, settings.youtubeDailyCap ?? DEFAULT_LIMITS.youtube.dailyCap), gapSec: DEFAULT_LIMITS.youtube.gapSec },
      tiktok: { dailyCap: Math.max(1, settings.tiktokDailyCap ?? DEFAULT_LIMITS.tiktok.dailyCap), gapSec: DEFAULT_LIMITS.tiktok.gapSec },
      instagram: {
        dailyCap: Math.max(1, settings.instagramDailyCap ?? DEFAULT_LIMITS.instagram.dailyCap),
        gapSec: DEFAULT_LIMITS.instagram.gapSec
      }
    }
  }

  private decide(job: PublishJob): LimitDecision {
    const limit = this.limits()[job.platform]
    return decideUpload({
      posts: this.deps.store.state.posts,
      platform: job.platform,
      // Mock runs skip the spacing so the harness stays quick; caps still apply.
      limit: this.deps.mock ? { ...limit, gapSec: 0 } : limit,
      now: new Date(),
      pausedUntil: this.deps.store.state.publishPauses?.[job.platform] ?? null
    })
  }

  private isDeferred(job: PublishJob): boolean {
    return Boolean(job.deferredUntil && new Date(job.deferredUntil).getTime() > Date.now())
  }

  private deferJob(job: PublishJob, decision: Extract<LimitDecision, { action: 'defer' }>): void {
    this.update(job, { deferredUntil: decision.until, phase: decision.reason, progress: 0 })
  }

  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const queued = this.jobs().filter((job) => job.status === 'queued')
        const runnable = queued.filter((job) => !this.isDeferred(job))
        if (runnable.length === 0) break
        runnable.sort((a, b) => (a.clipIndex ?? 0) - (b.clipIndex ?? 0) || a.createdAt.localeCompare(b.createdAt))
        const job = runnable[0]
        if (!job) break

        const decision = this.decide(job)
        if (decision.action === 'defer') {
          this.deferJob(job, decision)
          continue
        }
        if (decision.action === 'wait') {
          this.update(job, { phase: decision.reason })
          await sleepMs(Math.min(decision.waitSec, 30) * 1000)
          continue
        }

        const ready = await this.ensureExported(job)
        if (!ready) continue
        await this.run(job)
      }
    } finally {
      this.running = false
    }
  }

  private siblingJobs(job: PublishJob): PublishJob[] {
    return this.deps.store.state.publishJobs.filter(
      (item) => item.batchId === job.batchId && item.clipIndex === job.clipIndex
    )
  }

  /** Assigns each variant's file to the jobs that asked for it. */
  private assignClipFiles(job: PublishJob, outputs: JobOutput[]): void {
    const vertical = outputs.find((output) => output.kind === 'vertical')
    const source = outputs.find((output) => output.kind === 'source')
    for (const sibling of this.siblingJobs(job)) {
      const wantsShort = (sibling.format ?? 'shorts') === 'shorts'
      const chosen = wantsShort ? (vertical ?? source) : (source ?? vertical)
      if (!chosen) continue
      this.update(sibling, {
        filePath: chosen.path,
        fileName: fileNameOf(chosen.path),
        status: 'queued',
        phase: 'queued',
        progress: 30
      })
    }
  }

  /** Fake clip outputs for the mock flow. */
  private mockClipOutputs(job: PublishJob): JobOutput[] {
    const base = `C:\\Users\\you\\Videos\\StreamVODManager\\mock-clip-${(job.clipIndex ?? 0) + 1}`
    const siblings = this.siblingJobs(job)
    const outputs: JobOutput[] = []
    if (siblings.some((sibling) => (sibling.format ?? 'shorts') === 'shorts')) {
      outputs.push({ path: `${base}-short.mp4`, kind: 'vertical', sizeBytes: 18_000_000, durationSec: 30, width: 1080, height: 1920 })
    }
    if (siblings.some((sibling) => (sibling.format ?? 'shorts') === 'full')) {
      outputs.push({ path: `${base}-full.mp4`, kind: 'source', sizeBytes: 24_000_000, durationSec: 30, width: 1920, height: 1080 })
    }
    return outputs
  }

  /**
   * Makes sure the clip's jobs have their files: finished files are used as-is,
   * and a marker clip is exported once — producing the 9:16 render, the
   * landscape cut, or both, depending on what its jobs asked for.
   */
  private async ensureExported(job: PublishJob): Promise<boolean> {
    const siblings = this.siblingJobs(job)

    if (job.filePath) {
      if (this.deps.mock) return true
      const info = await stat(job.filePath).catch(() => null)
      if (info?.isFile()) return true
      if (!job.clipSpec) {
        this.failClip(job, `The clip file is missing (${job.filePath}).`)
        return false
      }
      // A previous export's file vanished: clear it and export again.
      for (const sibling of siblings) this.update(sibling, { filePath: '' })
    }

    if (!job.clipSpec) {
      this.failClip(job, 'This clip has no marker window or file to export from.')
      return false
    }

    const needsShort = siblings.some((sibling) => (sibling.format ?? 'shorts') === 'shorts')
    const needsFull = siblings.some((sibling) => (sibling.format ?? 'shorts') === 'full')

    for (const sibling of siblings) {
      this.update(sibling, { status: 'exporting', phase: 'exporting clip', progress: Math.max(sibling.progress, 2) })
    }

    if (this.deps.mock) {
      await sleepMs(250)
      this.assignClipFiles(job, this.mockClipOutputs(job))
      return true
    }

    try {
      const clipJob = this.deps.clips.enqueueOne(job.clipSpec, {
        vertical: needsShort,
        keepSource: needsFull
      })
      const finished = await this.watchClipExport(clipJob.id, siblings)
      if (finished.status !== 'done') {
        this.failClip(job, finished.error ?? 'The clip export was interrupted.')
        return false
      }
      if (finished.outputs.length === 0) {
        this.failClip(job, 'The clip export produced no file.')
        return false
      }
      this.assignClipFiles(job, finished.outputs)
      return true
    } catch (err) {
      this.failClip(job, messageOf(err))
      return false
    }
  }

  /** Waits for one clip export, mirroring its progress onto the batch jobs. */
  private async watchClipExport(clipJobId: string, siblings: PublishJob[]): Promise<Job> {
    const box: { value: Job | null } = { value: null }
    void this.deps.clips.waitForCompletion(clipJobId).then((finished) => {
      box.value = finished
    })
    while (box.value === null) {
      await sleepMs(700)
      const current = this.deps.clips.get(clipJobId)
      if (current && box.value === null) {
        const percent = Math.min(30, 2 + current.progress * 0.28)
        for (const sibling of siblings) this.update(sibling, { progress: percent, phase: `exporting clip — ${current.phase}` })
      }
    }
    return box.value
  }

  private update(job: PublishJob, patch: Partial<PublishJob>): void {
    Object.assign(job, patch)
    this.deps.emitJob(job)
    this.deps.store.touch()
  }

  /** Marks every job of this clip failed — an export problem, not an upload one. */
  private failClip(job: PublishJob, reason: string): void {
    for (const sibling of this.siblingJobs(job)) {
      this.update(sibling, {
        status: 'failed',
        phase: 'clip export failed',
        error: reason,
        finishedAt: new Date().toISOString(),
        deferredUntil: undefined
      })
    }
    this.deps.toast('error', `Clip export failed: ${reason}`)
  }

  private fail(job: PublishJob, error: string): void {
    const text = error || 'Upload failed'
    this.update(job, {
      status: 'failed',
      phase: 'failed',
      error: text,
      finishedAt: new Date().toISOString(),
      deferredUntil: undefined
    })
    if (isQuotaError(text)) {
      const until = nextQuotaReset(new Date()).toISOString()
      this.deps.store.state.publishPauses = { ...(this.deps.store.state.publishPauses ?? {}), [job.platform]: until }
      for (const other of this.jobs()) {
        if (other.platform === job.platform && other.status === 'queued') {
          this.update(other, { deferredUntil: until, phase: `waiting — ${job.platform} rate limit, resuming after 00:00` })
        }
      }
      this.deps.toast('error', `${job.platform} paused until the quota resets: ${text}`)
    } else {
      this.deps.toast('error', `Publishing failed: ${text}`)
    }
  }

  private async run(job: PublishJob): Promise<void> {
    const controller = new AbortController()
    this.controllers.set(job.id, controller)
    this.update(job, { attempts: (job.attempts ?? 0) + 1 })
    try {
      if (this.deps.mock) {
        await this.simulate(job, controller)
        return
      }

      const adapter = this.deps.accounts.adapter(job.platform)
      const { creds, token } = await this.deps.accounts.accessToken(job.platform)
      const info = await stat(job.filePath)
      this.update(job, { status: 'uploading', phase: 'starting', progress: 32 })

      const result = await adapter.publish(
        creds,
        token,
        {
          filePath: job.filePath,
          fileName: job.fileName,
          sizeBytes: info.size,
          target: job.target,
          accountName: this.deps.accounts.list().find((state) => state.platform === job.platform)?.displayName,
          hostVideo: async () => {
            const pinned = job.target.videoUrl?.trim()
            if (pinned) return pinned
            const settings = this.deps.store.settings
            if (settings.instagramHostMode !== 'catbox' || !settings.instagramCatboxOptIn) {
              throw new Error(
                'Instagram can only publish from a public HTTPS link. Turn on "upload clips to catbox.moe" in Settings, or paste your own link in the Instagram section.'
              )
            }
            this.update(job, { status: 'uploading', phase: 'uploading the clip to catbox.moe', progress: 33 })
            const url = await uploadToCatbox({
              filePath: job.filePath,
              signal: controller.signal,
              onProgress: (percent) => this.update(job, { progress: 33 + percent * 0.1 })
            })
            this.deps.toast('info', 'Clip uploaded to catbox.moe for Instagram')
            return url
          }
        },
        {
          signal: controller.signal,
          onProgress: (percent, phase, status) => {
            this.update(job, {
              progress: Math.max(32, Math.min(99, 32 + percent * 0.67)),
              phase,
              ...(status ? { status } : {})
            })
          }
        }
      )

      const record: PostRecord = {
        id: randomUUID(),
        platform: job.platform,
        postId: result.postId,
        postUrl: result.postUrl,
        caption: job.target.caption,
        fileName: job.fileName,
        filePath: job.filePath,
        publishedAt: new Date().toISOString(),
        thumbnailUrl: result.thumbnailUrl
      }
      this.deps.store.state.posts.unshift(record)
      this.update(job, {
        status: 'posted',
        progress: 100,
        phase: result.note ?? 'posted',
        postId: result.postId,
        postUrl: result.postUrl,
        finishedAt: new Date().toISOString(),
        deferredUntil: undefined
      })
      this.deps.emitPosts(this.posts())
      void this.deps.store.persist()
      this.deps.toast('success', `${adapter.label}: ${result.note ?? 'posted'}`)
    } catch (err) {
      const text = messageOf(err)
      if (controller.signal.aborted || /cancelled/i.test(text)) {
        this.update(job, { status: 'cancelled', phase: 'cancelled', finishedAt: new Date().toISOString() })
      } else {
        this.fail(job, text)
      }
    } finally {
      this.controllers.delete(job.id)
      void this.deps.store.persist()
    }
  }

  // ------------------------------------------------------------------- mock

  private async simulate(job: PublishJob, controller: AbortController): Promise<void> {
    const steps: Array<[PublishJob['status'], string, number]> = [
      ['uploading', 'uploading the clip', 45],
      ['uploading', 'uploading the clip', 70],
      ['processing', 'platform is processing', 90],
      ['posted', 'posted', 100]
    ]
    for (const [status, phase, progress] of steps) {
      if (controller.signal.aborted) {
        this.update(job, { status: 'cancelled', phase: 'cancelled', finishedAt: new Date().toISOString() })
        return
      }
      await sleepMs(220)
      this.update(job, { status, phase, progress })
    }
    const record: PostRecord = {
      id: randomUUID(),
      platform: job.platform,
      postId: `mock-${job.platform}-${Date.now()}`,
      postUrl: mockPostUrl(job.platform),
      caption: job.target.caption,
      fileName: job.fileName,
      filePath: job.filePath,
      publishedAt: new Date().toISOString()
    }
    this.deps.store.state.posts.unshift(record)
    this.update(job, {
      status: 'posted',
      progress: 100,
      phase: 'posted',
      postId: record.postId,
      postUrl: record.postUrl,
      finishedAt: new Date().toISOString(),
      deferredUntil: undefined
    })
    this.deps.emitPosts(this.posts())
    this.deps.toast('success', `Mock post created for ${job.platform}`)
  }

  // --------------------------------------------------------------- analytics

  async refreshMetrics(platforms?: SocialPlatform[]): Promise<PostRecord[]> {
    const targets = platforms?.length ? platforms : PLATFORMS
    if (this.deps.mock) {
      for (const post of this.deps.store.state.posts) {
        if (!targets.includes(post.platform)) continue
        post.metrics = mockMetrics(post)
        post.metricsAt = new Date().toISOString()
        post.metricsError = undefined
      }
      this.deps.emitPosts(this.posts())
      return this.posts()
    }

    for (const platform of targets) {
      const records = this.deps.store.state.posts.filter((post) => post.platform === platform)
      if (records.length === 0) continue
      try {
        const { creds, token } = await this.deps.accounts.accessToken(platform)
        const adapter = this.deps.accounts.adapter(platform)
        const metrics = await adapter.analytics(creds, token, records)
        for (const record of records) {
          const value = metrics.get(record.postId)
          if (value) {
            record.metrics = value
            record.metricsAt = new Date().toISOString()
            record.metricsError = undefined
          } else {
            record.metricsError = 'No analytics yet — the platform has not reported this post.'
          }
        }
      } catch (err) {
        const text = messageOf(err)
        for (const record of records) record.metricsError = text
      }
    }
    void this.deps.store.persist()
    this.deps.emitPosts(this.posts())
    return this.posts()
  }
}

function mockPostUrl(platform: SocialPlatform): string {
  if (platform === 'youtube') return 'https://youtube.com/shorts/dQw4w9WgXcQ'
  if (platform === 'tiktok') return 'https://www.tiktok.com/@teststreamer/video/7300000000000000000'
  return 'https://www.instagram.com/reel/CxYzAbCdEfG/'
}

function mockMetrics(post: PostRecord): PostMetrics {
  const seed = post.postId.split('').reduce((total, char) => total + char.charCodeAt(0), 0)
  const views = 800 + (seed % 40) * 137
  return {
    views,
    likes: Math.round(views * 0.08),
    comments: Math.round(views * 0.004),
    shares: Math.round(views * 0.01),
    saves: Math.round(views * 0.006)
  }
}

/** Kept for callers that only need a short description of a batch. */
export { describeSummary }

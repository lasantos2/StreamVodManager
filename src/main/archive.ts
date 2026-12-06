/**
 * Archiving whole broadcasts to YouTube: download the VOD once (resumable),
 * upload it with a resumable session, then delete the local file. Archives
 * share the YouTube daily cap and pacing with clip publishing, because both
 * look at the posts table for the day.
 */
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { ArchiveDefaults, ArchiveRequest, ArchiveStatus, PostRecord, Vod, VodArchiveJob } from '../shared/types.ts'
import { archiveDefaults } from '../core/archive.mts'
import { downloadVod } from '../core/downloader.mts'
import { DEFAULT_LIMITS, decideUpload, isQuotaError, uploadsToday } from '../core/publish/limits.mts'
import type { ToolPaths } from '../core/tools.mts'
import type { AccountsLike } from './publish/accounts'
import type { Store } from './store'

export interface ArchiveDeps {
  store: Store
  accounts: AccountsLike
  tools: () => Promise<ToolPaths>
  emitJob: (job: VodArchiveJob) => void
  emitPosts: (posts: PostRecord[]) => void
  toast: (kind: 'info' | 'success' | 'error', message: string) => void
  mock?: boolean
}

const ACTIVE: ArchiveStatus[] = ['downloading', 'uploading', 'processing']
const MAX_DURATION_SEC = 12 * 3600

function nowIso(): string {
  return new Date().toISOString()
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}


export class ArchiveService {
  private deps: ArchiveDeps
  private controllers = new Map<string, AbortController>()
  private running = false
  private waitTimer: NodeJS.Timeout | null = null

  constructor(deps: ArchiveDeps) {
    this.deps = deps
  }

  // ---- read ---------------------------------------------------------------

  list(): VodArchiveJob[] {
    return [...this.deps.store.state.vodJobs].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  get(id: string): VodArchiveJob | undefined {
    return this.deps.store.state.vodJobs.find((job) => job.id === id)
  }

  /** Auto-filled, editable metadata for a broadcast. */
  defaults(vod: Vod): ArchiveDefaults {
    return archiveDefaults(vod)
  }

  archiveRoot(): string {
    const settings = this.deps.store.settings
    return settings.archiveDir || join(settings.outputDir, 'Archive')
  }

  isActive(job: VodArchiveJob): boolean {
    return ACTIVE.includes(job.status)
  }

  // ---- commands -----------------------------------------------------------

  enqueue(request: ArchiveRequest, vod: Vod): VodArchiveJob[] {
    const existing = this.deps.store.state.vodJobs.find(
      (job) => job.vodId === request.vodId && (job.status === 'queued' || ACTIVE.includes(job.status))
    )
    if (existing) throw new Error(`“${vod.title}” is already being archived.`)
    if (vod.durationSec > MAX_DURATION_SEC) {
      throw new Error('YouTube only accepts videos up to 12 hours long.')
    }

    const title = (request.title ?? '').trim()
    const description = (request.description ?? '').trim()
    if (!title) throw new Error('Give the video a title.')
    if (title.length > 100) throw new Error('YouTube titles are limited to 100 characters.')
    if (description.length > 5000) throw new Error('YouTube descriptions are limited to 5000 characters.')
    const privacy = request.privacy === 'unlisted' ? 'unlisted' : request.privacy === 'private' ? 'private' : 'public'
    const tags = (request.tags ?? []).map((tag) => tag.trim().replace(/^#/, '')).filter(Boolean).slice(0, 15)

    const job: VodArchiveJob = {
      id: randomUUID(),
      vodId: vod.id,
      vodUrl: vod.url,
      vodTitle: vod.title,
      channel: vod.userName || vod.userLogin,
      durationSec: vod.durationSec,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      status: 'queued',
      phase: 'waiting for its turn',
      progress: 0,
      title,
      description,
      tags,
      privacy,
      madeForKids: Boolean(request.madeForKids),
      deleteFileAfterUpload: request.deleteFileAfterUpload === true
    }

    this.deps.store.state.vodJobs.unshift(job)
    this.persist()
    this.emit(job)
    this.deps.toast('info', `Queued “${vod.title}” for archiving.`)
    void this.pump()
    return this.list()
  }

  cancel(id: string): VodArchiveJob[] {
    const job = this.get(id)
    if (!job) return this.list()
    const controller = this.controllers.get(id)
    if (controller) controller.abort()
    if (job.status === 'queued' || ACTIVE.includes(job.status)) {
      this.update(job, {
        status: 'cancelled',
        phase: 'cancelled — retry to resume',
        error: undefined,
        finishedAt: nowIso()
      })
      this.deps.toast('info', 'Archive cancelled. The downloaded file is kept so a retry can resume.')
    }
    return this.list()
  }

  retry(id: string): VodArchiveJob[] {
    const job = this.get(id)
    if (!job) return this.list()
    if (job.status === 'posted') throw new Error('That broadcast is already on YouTube.')
    if (job.status === 'queued' || ACTIVE.includes(job.status)) return this.list()
    this.update(job, {
      status: 'queued',
      phase: 'waiting for its turn',
      progress: 0,
      error: undefined,
      finishedAt: undefined,
      startedAt: job.startedAt ?? nowIso()
    })
    void this.pump()
    return this.list()
  }

  async remove(id: string): Promise<VodArchiveJob[]> {
    const job = this.get(id)
    if (!job) return this.list()
    if (ACTIVE.includes(job.status)) throw new Error('Cancel the archive before removing it.')
    await this.deleteFiles(job)
    this.deps.store.state.vodJobs = this.deps.store.state.vodJobs.filter((entry) => entry.id !== id)
    this.persist()
    return this.list()
  }

  async clearFinished(): Promise<VodArchiveJob[]> {
    for (const job of this.deps.store.state.vodJobs) {
      if (!ACTIVE.includes(job.status) && job.status !== 'queued') await this.deleteFiles(job)
    }
    this.deps.store.state.vodJobs = this.deps.store.state.vodJobs.filter(
      (job) => ACTIVE.includes(job.status) || job.status === 'queued'
    )
    this.persist()
    return this.list()
  }

  private async deleteFiles(job: VodArchiveJob): Promise<void> {
    const folder = join(this.archiveRoot(), job.vodId)
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }

  // ---- queue --------------------------------------------------------------

  /** Starts the pump; safe to call at any time (it is single-flight). */
  async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const queued = this.deps.store.state.vodJobs
          .filter((job) => job.status === 'queued')
          .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
        const next = queued.find((job) => !job.deferredUntil || new Date(job.deferredUntil).getTime() <= Date.now())
        if (!next) break

        const decision = this.decide()
        if (decision.action === 'defer') {
          this.update(next, { phase: decision.reason, deferredUntil: decision.until })
          break
        }
        if (decision.action === 'wait') {
          this.update(next, { phase: decision.reason })
          await new Promise((resolve) => setTimeout(resolve, decision.waitSec * 1000))
          continue
        }
        await this.run(next)
      }
    } finally {
      this.running = false
    }
  }

  private limit(): { dailyCap: number; gapSec: number } {
    const settings = this.deps.store.settings
    const limit = {
      dailyCap: Math.max(1, settings.youtubeDailyCap ?? DEFAULT_LIMITS.youtube.dailyCap),
      gapSec: DEFAULT_LIMITS.youtube.gapSec
    }
    return this.deps.mock ? { ...limit, gapSec: 0 } : limit
  }

  private decide() {
    return decideUpload({
      posts: this.deps.store.state.posts,
      platform: 'youtube',
      limit: this.limit(),
      now: new Date(),
      pausedUntil: this.deps.store.state.publishPauses?.youtube
    })
  }

  usedToday(): number {
    return uploadsToday(this.deps.store.state.posts, 'youtube', new Date())
  }

  private async run(job: VodArchiveJob): Promise<void> {
    const controller = new AbortController()
    this.controllers.set(job.id, controller)
    this.update(job, {
      status: 'downloading',
      phase: 'preparing the download',
      progress: 1,
      deferredUntil: undefined,
      startedAt: job.startedAt ?? nowIso(),
      error: undefined,
      finishedAt: undefined
    })

    try {
      if (this.deps.mock) {
        await this.simulate(job, controller.signal)
        return
      }
      await this.archive(job, controller.signal)
    } catch (error) {
      const message = errorMessage(error)
      const cancelled = controller.signal.aborted || /cancelled|aborted/i.test(message)
      if (isQuotaError(message)) {
        const until = new Date()
        until.setDate(until.getDate() + 1)
        until.setHours(0, 0, 0, 0)
        this.deps.store.state.publishPauses = {
          ...(this.deps.store.state.publishPauses ?? {}),
          youtube: until.toISOString()
        }
      }
      this.update(job, {
        status: cancelled ? 'cancelled' : 'failed',
        phase: cancelled ? 'cancelled — retry to resume' : 'failed',
        error: cancelled ? undefined : message,
        finishedAt: nowIso()
      })
      if (!cancelled) this.deps.toast('error', `Archiving “${job.vodTitle}” stopped: ${message}`)
    } finally {
      this.controllers.delete(job.id)
      this.persist()
      void this.pump()
    }
  }

  private async archive(job: VodArchiveJob, signal: AbortSignal): Promise<void> {
    const settings = this.deps.store.settings
    const tools = await this.deps.tools()
    if (!tools.ytDlp || !tools.ffmpeg) {
      throw new Error('yt-dlp and ffmpeg are required to download a broadcast — see Settings → Tools.')
    }

    const outDir = join(this.archiveRoot(), job.vodId)
    const download = await downloadVod({
      vodUrl: job.vodUrl,
      outDir,
      quality: settings.quality,
      ytDlpPath: tools.ytDlp,
      ffmpegDir: tools.ffmpeg ? dirname(tools.ffmpeg) : null,
      cookiesFile: settings.cookieFile || undefined,
      signal,
      onProgress: (progress) => {
        const size = progress.totalBytes ? ` of ${formatBytes(progress.totalBytes)}` : ''
        this.update(job, {
          status: 'downloading',
          phase: `downloading ${progress.percent.toFixed(0)}%${size}`,
          progress: Math.min(55, 1 + progress.percent * 0.54),
          downloadedBytes: progress.bytes ?? job.downloadedBytes,
          totalBytes: progress.totalBytes ?? job.totalBytes,
          filePath: job.filePath
        })
      }
    })

    this.update(job, {
      status: 'uploading',
      phase: 'connecting to YouTube',
      progress: 56,
      filePath: download.filePath,
      downloadedBytes: download.bytes,
      totalBytes: download.bytes
    })

    const { creds, token } = await this.deps.accounts.accessToken('youtube')
    const adapter = this.deps.accounts.adapter('youtube')
    const result = await adapter.publish(
      creds,
      token,
      {
        filePath: download.filePath,
        fileName: basename(download.filePath),
        sizeBytes: download.bytes,
        kind: 'video',
        target: {
          platform: 'youtube',
          enabled: true,
          title: job.title,
          caption: job.description,
          tags: job.tags,
          privacy: job.privacy,
          madeForKids: job.madeForKids,
          categoryId: '20'
        },
        hostVideo: async () => {
          throw new Error('YouTube receives the file directly.')
        }
      },
      {
        signal,
        resume: job.uploadUrl ? { url: job.uploadUrl, bytesSent: job.bytesSent ?? 0 } : undefined,
        onSession: (session) => this.update(job, { uploadUrl: session.url, bytesSent: session.bytesSent }),
        onProgress: (percent, phase) => this.update(job, {
          status: 'uploading',
          progress: Math.min(99, 56 + percent * 0.43),
          phase
        })
      }
    )

    const record: PostRecord = {
      id: randomUUID(),
      platform: 'youtube',
      postId: result.postId,
      postUrl: result.postUrl,
      caption: job.title,
      fileName: basename(download.filePath),
      filePath: download.filePath,
      publishedAt: nowIso(),
      thumbnailUrl: result.thumbnailUrl
    }
    this.deps.store.state.posts.unshift(record)
    this.deps.emitPosts(this.deps.store.state.posts)

    let kept = ''
    if (!job.deleteFileAfterUpload) {
      await rm(outDir, { recursive: true, force: true }).catch(() => undefined)
    } else {
      kept = download.filePath
    }

    this.update(job, {
      status: 'posted',
      phase: 'archived on YouTube',
      progress: 100,
      postId: result.postId,
      postUrl: result.postUrl,
      filePath: kept || undefined,
      uploadUrl: undefined,
      bytesSent: undefined,
      finishedAt: nowIso(),
      error: undefined
    })
    this.deps.toast('success', `“${job.vodTitle}” is safe on YouTube.`)
  }

  /** Mock run for the UI harness: fake progress and a fake video id. */
  private async simulate(job: VodArchiveJob, signal: AbortSignal): Promise<void> {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const total = Math.max(1, job.durationSec) * 120 * 1024
    for (let percent = 0; percent <= 100; percent += 10) {
      if (signal.aborted) throw new Error('cancelled')
      const downloadStage = percent < 55
      const stagePercent = downloadStage ? (percent / 55) * 100 : ((percent - 55) / 45) * 100
      this.update(job, {
        status: downloadStage ? 'downloading' : 'uploading',
        phase: downloadStage
          ? `downloading ${Math.min(100, stagePercent).toFixed(0)}% of ${formatBytes(total)}`
          : `uploading to YouTube ${Math.min(100, stagePercent).toFixed(0)}%`,
        progress: percent,
        downloadedBytes: Math.round((total * Math.min(100, downloadStage ? stagePercent * 0.55 : 55 + (percent - 55))) / 100),
        totalBytes: total,
        filePath: job.filePath ?? join(this.archiveRoot(), job.vodId, 'vod.mp4'),
        uploadUrl: job.uploadUrl ?? 'mock://youtube-upload-session',
        bytesSent: Math.round((total * Math.max(0, percent - 55)) / 45)
      })
      await sleep(120)
    }

    const postId = `mockVod${job.vodId}`
    const postUrl = `https://youtu.be/${postId}`
    const record: PostRecord = {
      id: randomUUID(),
      platform: 'youtube',
      postId,
      postUrl,
      caption: job.title,
      fileName: 'vod.mp4',
      filePath: job.filePath ?? '',
      publishedAt: nowIso(),
      thumbnailUrl: undefined
    }
    this.deps.store.state.posts.unshift(record)
    this.deps.emitPosts(this.deps.store.state.posts)
    this.update(job, {
      status: 'posted',
      phase: 'archived on YouTube (mock)',
      progress: 100,
      postId,
      postUrl,
      filePath: undefined,
      uploadUrl: undefined,
      bytesSent: undefined,
      finishedAt: nowIso()
    })
    this.deps.toast('success', `“${job.vodTitle}” archived (mock upload).`)
  }

  // ---- verification -------------------------------------------------------

  async verify(id: string): Promise<VodArchiveJob[]> {
    const job = this.get(id)
    if (!job) return this.list()
    if (!job.postId) throw new Error('That broadcast has not been uploaded yet.')
    if (this.deps.mock) {
      this.update(job, { verified: true, verifiedAt: nowIso(), verifyNote: 'confirmed (mock)' })
      return this.list()
    }
    try {
      const { creds, token } = await this.deps.accounts.accessToken('youtube')
      const adapter = this.deps.accounts.adapter('youtube')
      if (!adapter.verifyPosts) throw new Error('YouTube cannot be checked from the app right now.')
      const record: PostRecord = {
        id: job.id,
        platform: 'youtube',
        postId: job.postId,
        postUrl: job.postUrl ?? '',
        caption: job.title,
        fileName: '',
        filePath: job.filePath ?? '',
        publishedAt: job.finishedAt ?? job.createdAt
      }
      const results = await adapter.verifyPosts(creds, token, [record])
      const result = results.get(job.postId)
      this.update(job, {
        verified: Boolean(result?.ok),
        verifiedAt: nowIso(),
        verifyNote: result?.note ?? (result?.ok ? 'confirmed by YouTube' : 'YouTube did not return this video'),
        postUrl: result?.url || job.postUrl
      })
      this.deps.toast(result?.ok ? 'success' : 'error', result?.note ?? 'Checked with YouTube.')
    } catch (error) {
      this.update(job, { verified: false, verifiedAt: nowIso(), verifyNote: errorMessage(error) })
      this.deps.toast('error', `Could not check the video: ${errorMessage(error)}`)
    }
    return this.list()
  }

  // ---- helpers ------------------------------------------------------------

  private update(job: VodArchiveJob, patch: Partial<VodArchiveJob>): void {
    Object.assign(job, patch, { updatedAt: nowIso() })
    this.persist()
    this.emit(job)
  }

  private emit(job: VodArchiveJob): void {
    this.deps.emitJob({ ...job })
  }

  private persist(): void {
    this.deps.store.touch()
  }

  /** After an app start-up: stops any timer and picks up queued work. */
  start(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer)
    void this.pump()
  }

  stop(): void {
    if (this.waitTimer) {
      clearTimeout(this.waitTimer)
      this.waitTimer = null
    }
    for (const controller of this.controllers.values()) controller.abort()
    this.controllers.clear()
  }
}

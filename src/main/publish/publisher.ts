/**
 * Publish queue: one job per platform, uploads through the adapters, writes a
 * PostRecord on success and refreshes analytics on demand.
 */
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type {
  MediaCheck,
  PostMetrics,
  PostRecord,
  PublishJob,
  PublishPrivacy,
  PublishRequest,
  PublishSource,
  PublishTargetInput,
  SocialPlatform
} from '@shared/types'
import { uploadToCatbox } from '@core/publish/catbox.mts'
import { targetIssues } from '@core/publish/plans.mts'
import { probeMedia } from '@core/exporter.mts'
import type { ToolPaths } from '@core/tools.mts'
import type { Store } from '../store'
import type { AccountsLike } from './accounts'

export interface PublisherDeps {
  store: Store
  accounts: AccountsLike
  tools: () => Promise<ToolPaths>
  emitJob: (job: PublishJob) => void
  emitPosts: (posts: PostRecord[]) => void
  toast: (kind: 'info' | 'success' | 'error', message: string) => void
  mock?: boolean
}

const ACTIVE: PublishJob['status'][] = ['queued', 'uploading', 'processing']
const PLATFORMS: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']

export class Publisher {
  private controllers = new Map<string, AbortController>()
  private running = false

  constructor(private deps: PublisherDeps) {}

  jobs(): PublishJob[] {
    return [...this.deps.store.state.publishJobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  posts(): PostRecord[] {
    return [...this.deps.store.state.posts].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
  }

  /** Finished clip exports that can be published. */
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
          durationSec: 45,
          createdAt: now,
          vodTitle: 'Ranked grind to Diamond'
        },
        {
          path: 'C:\\Users\\you\\Videos\\StreamVODManager\\teststreamer_2026-11-20_source.mp4',
          fileName: 'teststreamer_2026-11-20_00-12-30_insane clutch.mp4',
          kind: 'source',
          width: 1920,
          height: 1080,
          durationSec: 45,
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
          fileName: output.path.split(/[\\/]/).pop() ?? output.path,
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
    if (this.deps.mock) return { width: 1080, height: 1920, durationSec: 45, vertical: true, warnings: [] }
    const tools = await this.deps.tools()
    if (!tools.ffprobe) throw new Error('ffprobe is missing — open Settings → Tools and download the tools again.')
    const info = await probeMedia(tools.ffprobe, path)
    const vertical = info.height > info.width
    const warnings: string[] = []
    if (!vertical) warnings.push('This file is landscape — Shorts, Reels and TikTok expect a 9:16 video.')
    return { width: info.width, height: info.height, durationSec: info.durationSec, vertical, warnings }
  }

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

  async enqueue(request: PublishRequest): Promise<PublishJob[]> {
    const targets = (request.targets ?? []).filter((target) => target.enabled).map((target) => this.normaliseTarget(target))
    if (targets.length === 0) throw new Error('Enable at least one platform.')
    if (!this.deps.mock) {
      const info = await stat(request.filePath).catch(() => null)
      if (!info?.isFile()) throw new Error('The selected clip file does not exist any more.')
    }
    for (const target of targets) {
      const issues = targetIssues(target, true)
      if (issues.length > 0) throw new Error(`${target.platform}: ${issues[0]}`)
      const account = this.deps.accounts.list().find((state) => state.platform === target.platform)
      if (!account?.connected) throw new Error(`Connect your ${target.platform} account first (Settings → Publishing accounts).`)
    }

    const fileName = request.filePath.split(/[\\/]/).pop() ?? request.filePath
    const created = targets.map((target) => {
      const job: PublishJob = {
        id: randomUUID(),
        platform: target.platform,
        filePath: request.filePath,
        fileName,
        caption: target.caption,
        target,
        status: 'queued',
        progress: 0,
        phase: 'queued',
        createdAt: new Date().toISOString()
      }
      this.deps.store.state.publishJobs.push(job)
      this.deps.emitJob(job)
      return job
    })
    this.deps.store.touch()
    void this.pump()
    return created
  }

  cancel(id: string): void {
    const job = this.deps.store.state.publishJobs.find((item) => item.id === id)
    if (!job) return
    if (ACTIVE.includes(job.status)) {
      this.controllers.get(id)?.abort()
      this.update(job, { phase: 'cancelling…' })
    } else if (job.status === 'queued') {
      this.update(job, { status: 'cancelled', phase: 'cancelled', finishedAt: new Date().toISOString() })
    }
  }

  retry(id: string): void {
    const job = this.deps.store.state.publishJobs.find((item) => item.id === id)
    if (!job || ACTIVE.includes(job.status)) return
    this.update(job, { status: 'queued', phase: 'queued', progress: 0, error: undefined, finishedAt: undefined })
    void this.pump()
  }

  clearFinished(): PublishJob[] {
    this.deps.store.state.publishJobs = this.deps.store.state.publishJobs.filter((job) => ACTIVE.includes(job.status))
    void this.deps.store.persist()
    return this.jobs()
  }

  removePost(id: string): PostRecord[] {
    this.deps.store.state.posts = this.deps.store.state.posts.filter((post) => post.id !== id)
    void this.deps.store.persist()
    this.deps.emitPosts(this.posts())
    return this.posts()
  }

  private update(job: PublishJob, patch: Partial<PublishJob>): void {
    Object.assign(job, patch)
    this.deps.emitJob(job)
    this.deps.store.touch()
  }

  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const next = this.jobs()
          .filter((job) => job.status === 'queued')
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
        if (!next) break
        await this.run(next)
      }
    } finally {
      this.running = false
    }
  }

  private async run(job: PublishJob): Promise<void> {
    const controller = new AbortController()
    this.controllers.set(job.id, controller)
    if (this.deps.mock) {
      await this.simulate(job, controller)
      this.controllers.delete(job.id)
      return
    }
    try {
      const adapter = this.deps.accounts.adapter(job.platform)
      const { creds, token } = await this.deps.accounts.accessToken(job.platform)
      const info = await stat(job.filePath)
      this.update(job, { status: 'uploading', phase: 'starting', progress: 1 })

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
            this.update(job, { status: 'uploading', phase: 'uploading the clip to catbox.moe', progress: 3 })
            const url = await uploadToCatbox({
              filePath: job.filePath,
              signal: controller.signal,
              onProgress: (percent) => this.update(job, { progress: 3 + percent * 0.2 })
            })
            this.deps.toast('info', 'Clip uploaded to catbox.moe for Instagram')
            return url
          }
        },
        {
          signal: controller.signal,
          onProgress: (percent, phase, status) => {
            this.update(job, {
              progress: Math.max(0, Math.min(100, percent)),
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
        finishedAt: new Date().toISOString()
      })
      this.deps.emitPosts(this.posts())
      void this.deps.store.persist()
      this.deps.toast('success', `${adapter.label}: ${result.note ?? 'posted'}`)
    } catch (err) {
      const messageText = err instanceof Error ? err.message : String(err)
      const cancelled = controller.signal.aborted || /cancelled/i.test(messageText)
      this.update(job, {
        status: cancelled ? 'cancelled' : 'failed',
        phase: cancelled ? 'cancelled' : 'failed',
        error: cancelled ? undefined : messageText,
        finishedAt: new Date().toISOString()
      })
      if (!cancelled) this.deps.toast('error', `Publishing failed: ${messageText}`)
      void this.deps.store.persist()
    } finally {
      this.controllers.delete(job.id)
      void this.deps.store.persist()
    }
  }

  // ---- analytics ---------------------------------------------------------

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
        const text = err instanceof Error ? err.message : String(err)
        for (const record of records) record.metricsError = text
      }
    }
    void this.deps.store.persist()
    this.deps.emitPosts(this.posts())
    return this.posts()
  }

  // ---- mock mode ---------------------------------------------------------

  private async simulate(job: PublishJob, controller: AbortController): Promise<void> {
    const steps: Array<[PublishJob['status'], string, number]> = [
      ['uploading', 'uploading the clip', 12],
      ['uploading', 'uploading the clip', 48],
      ['uploading', 'uploading the clip', 76],
      ['processing', 'platform is processing', 92],
      ['posted', 'posted', 100]
    ]
    for (const [status, phase, progress] of steps) {
      if (controller.signal.aborted) {
        this.update(job, { status: 'cancelled', phase: 'cancelled', finishedAt: new Date().toISOString() })
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 900))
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
    this.update(job, { status: 'posted', progress: 100, phase: 'posted', postId: record.postId, postUrl: record.postUrl, finishedAt: new Date().toISOString() })
    this.deps.emitPosts(this.posts())
    this.deps.toast('success', `Mock post created for ${job.platform}`)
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

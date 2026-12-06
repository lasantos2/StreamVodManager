/** Clip job queue: download -> trim -> optional 9:16 render -> move to output folder. */
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ClipSpec, Job, JobOutput } from '@shared/types'
import type { Store } from './store'
import type { ToolPaths } from '@core/tools.mts'
import { downloadSegment } from '@core/downloader.mts'
import { analyzeSource, cutClip, type CropRect } from '@core/exporter.mts'
import { fileSize } from '@core/tools.mts'
import { buildFileName, timecodeName, uniquePath } from '@core/naming.mts'

export interface JobQueueContext {
  store: Store
  tmpDir: string
  tools: () => Promise<ToolPaths>
  emit: (job: Job) => void
  toast: (kind: 'info' | 'success' | 'error', message: string) => void
}

const ACTIVE: Job['status'][] = ['downloading', 'cutting', 'rendering']

export class JobQueue {
  private controllers = new Map<string, AbortController>()
  private pumping = false
  /** Resolvers waiting for a specific job to reach a terminal state. */
  private waiters = new Map<string, Array<(job: Job) => void>>()

  constructor(private ctx: JobQueueContext) {}

  jobs(): Job[] {
    return this.ctx.store.state.jobs
  }

  list(): Job[] {
    return [...this.jobs()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  get(jobId: string): Job | undefined {
    return this.jobs().find((job) => job.id === jobId)
  }

  /** Enqueues a single clip and returns it (used by the publish batch exporter). */
  enqueueOne(spec: ClipSpec, opts: { vertical: boolean; keepSource?: boolean }): Job {
    const [job] = this.enqueue([spec], opts)
    if (!job) throw new Error('Could not queue the clip export')
    return job
  }

  /** Resolves when the job finishes (done, failed or cancelled). */
  waitForCompletion(jobId: string): Promise<Job> {
    const existing = this.get(jobId)
    if (existing && ['done', 'failed', 'cancelled'].includes(existing.status)) return Promise.resolve(existing)
    return new Promise((resolve) => {
      const list = this.waiters.get(jobId) ?? []
      list.push(resolve)
      this.waiters.set(jobId, list)
    })
  }

  private settle(job: Job): void {
    const list = this.waiters.get(job.id)
    if (!list) return
    this.waiters.delete(job.id)
    for (const resolve of list) resolve(job)
  }

  enqueue(specs: ClipSpec[], opts: { vertical: boolean; keepSource?: boolean }): Job[] {
    const settings = this.ctx.store.settings
    const created: Job[] = []
    for (const spec of specs) {
      const vod = this.ctx.store.getVod(spec.vodId)
      if (!vod) throw new Error(`Unknown VOD ${spec.vodId} — refresh your VOD list.`)
      const job: Job = {
        id: randomUUID(),
        spec,
        vodTitle: vod.title,
        channel: vod.userName || vod.userLogin,
        vodUrl: vod.url || `https://www.twitch.tv/videos/${vod.id}`,
        quality: settings.quality,
        vertical: opts.vertical,
        verticalMode: settings.verticalMode,
        // The publisher forces both outputs for a "shorts + full video" clip.
        keepSource: opts.keepSource ?? settings.keepSourceCut,
        exactCuts: settings.exactCuts,
        status: 'queued',
        progress: 0,
        phase: 'queued',
        outputs: [],
        createdAt: new Date().toISOString()
      }
      this.jobs().push(job)
      created.push(job)
      this.ctx.emit(job)
    }
    this.ctx.store.touch()
    void this.pump()
    return created
  }

  cancel(id: string): void {
    const job = this.jobs().find((j) => j.id === id)
    if (!job) return
    if (ACTIVE.includes(job.status)) {
      this.controllers.get(id)?.abort()
      this.update(job, { phase: 'cancelling…' })
    } else if (job.status === 'queued') {
      this.update(job, { status: 'cancelled', phase: 'cancelled', progress: 0, finishedAt: new Date().toISOString() })
      void this.ctx.store.persist()
    }
  }

  retry(id: string): void {
    const job = this.jobs().find((j) => j.id === id)
    if (!job) return
    if (ACTIVE.includes(job.status)) return
    const vod = this.ctx.store.getVod(job.spec.vodId)
    if (vod) job.vodUrl = vod.url || job.vodUrl
    this.update(job, {
      status: 'queued',
      phase: 'queued',
      progress: 0,
      error: undefined,
      startedAt: undefined,
      finishedAt: undefined
    })
    job.outputs = []
    void this.pump()
  }

  clearFinished(): Job[] {
    const keep = this.jobs().filter((j) => ACTIVE.includes(j.status) || j.status === 'queued')
    this.ctx.store.state.jobs = keep
    void this.ctx.store.persist()
    return this.list()
  }

  private update(job: Job, patch: Partial<Job>): void {
    Object.assign(job, patch)
    this.ctx.emit(job)
    this.ctx.store.touch()
  }

  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      for (;;) {
        const concurrency = Math.max(1, Math.min(4, this.ctx.store.settings.concurrency || 1))
        const active = this.jobs().filter((j) => ACTIVE.includes(j.status)).length
        if (active >= concurrency) break
        const next = this.list().filter((j) => j.status === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
        if (!next) break
        next.startedAt = new Date().toISOString()
        this.update(next, { status: 'downloading', phase: 'starting', progress: 1 })
        void this.execute(next)
      }
    } finally {
      this.pumping = false
    }
  }

  private async execute(job: Job): Promise<void> {
    const settings = this.ctx.store.settings
    const workDir = join(this.ctx.tmpDir, job.id)
    const controller = new AbortController()
    this.controllers.set(job.id, controller)
    try {
      const tools = await this.ctx.tools()
      if (!tools.ytDlp) throw new Error('yt-dlp is missing. Open Settings → Tools and click "Download tools".')
      if (!tools.ffmpeg) throw new Error('ffmpeg is missing. Open Settings → Tools and click "Download tools".')

      this.update(job, { status: 'downloading', phase: 'downloading from Twitch', progress: 2 })
      const download = await downloadSegment({
        vodUrl: job.vodUrl,
        startSec: job.spec.startSec,
        endSec: job.spec.endSec,
        outDir: join(workDir, 'src'),
        quality: job.quality,
        ytDlpPath: tools.ytDlp,
        ffmpegDir: dirname(tools.ffmpeg),
        cookiesFile: settings.cookieFile || undefined,
        signal: controller.signal,
        onProgress: (p) => {
          this.update(job, {
            progress: 2 + (p.percent / 100) * 53,
            phase: 'downloading from Twitch'
          })
        }
      })

      const localStart = Math.max(0, job.spec.startSec - download.paddedStartSec)
      const duration = Math.max(1, job.spec.endSec - job.spec.startSec)
      const vod = this.ctx.store.getVod(job.spec.vodId)
      const base = buildFileName(settings.filenameTemplate, {
        channel: job.channel,
        date: (vod?.createdAt ?? job.createdAt).slice(0, 10),
        vodid: job.spec.vodId,
        marker: timecodeName(job.spec.startSec),
        desc: job.spec.title,
        title: job.vodTitle,
        start: timecodeName(job.spec.startSec)
      })

      const outputs: JobOutput[] = []
      const verticalOnly = job.vertical && !job.keepSource

      // If this VOD already carries a vertical feed, use it instead of reframing.
      let nativeCrop: CropRect | undefined
      let nativeVertical = false
      if (job.vertical && settings.preferNativeVertical) {
        this.update(job, { status: 'cutting', phase: 'looking for a vertical feed', progress: 56 })
        try {
          const analysis = await analyzeSource({
            ffmpegPath: tools.ffmpeg,
            ffprobePath: tools.ffprobe ?? undefined,
            file: download.filePath,
            atSec: localStart,
            sampleSec: Math.min(12, Math.max(3, duration))
          })
          if (analysis.nativeVertical) {
            nativeCrop = analysis.crop
            nativeVertical = true
            this.update(job, {
              phase:
                analysis.reason === 'pillarboxed-feed'
                  ? 'using the vertical feed inside this VOD'
                  : 'using the VOD’s vertical frame'
            })
          }
        } catch {
          /* fall back to the configured 9:16 framing */
        }
      }

      if (!verticalOnly) {
        this.update(job, { status: 'cutting', phase: 'cutting clip', progress: 56 })
        const outputPath = await uniquePath(settings.outputDir, base, 'mp4')
        const info = await cutClip({
          inputPath: download.filePath,
          outputPath,
          localStartSec: localStart,
          durationSec: duration,
          vertical: false,
          verticalMode: job.verticalMode,
          exact: job.exactCuts,
          ffmpegPath: tools.ffmpeg,
          ffprobePath: tools.ffprobe ?? undefined,
          signal: controller.signal,
          onProgress: (p) => this.update(job, { progress: 56 + (p / 100) * (job.vertical ? 22 : 42) })
        })
        outputs.push({
          path: outputPath,
          kind: 'source',
          sizeBytes: await fileSize(outputPath),
          durationSec: info.durationSec,
          width: info.width,
          height: info.height
        })
      }

      if (job.vertical) {
        this.update(job, {
          status: 'rendering',
          phase: nativeVertical ? 'rendering 9:16 from the vertical feed' : 'rendering 9:16',
          progress: 80
        })
        const outputPath = await uniquePath(settings.outputDir, verticalOnly ? base : `${base}_shorts`, 'mp4')
        const info = await cutClip({
          inputPath: download.filePath,
          outputPath,
          localStartSec: localStart,
          durationSec: duration,
          vertical: true,
          verticalMode: job.verticalMode,
          nativeCrop,
          exact: job.exactCuts,
          ffmpegPath: tools.ffmpeg,
          ffprobePath: tools.ffprobe ?? undefined,
          signal: controller.signal,
          onProgress: (p) => this.update(job, { progress: 80 + (p / 100) * 19 })
        })
        outputs.push({
          path: outputPath,
          kind: 'vertical',
          sizeBytes: await fileSize(outputPath),
          durationSec: info.durationSec,
          width: info.width,
          height: info.height,
          native: nativeVertical
        })
      }

      this.update(job, {
        status: 'done',
        phase: job.vertical
          ? nativeVertical
            ? 'saved clip + native 9:16'
            : 'saved clip + shorts'
          : 'saved clip',
        progress: 100,
        outputs,
        finishedAt: new Date().toISOString()
      })
      this.ctx.toast('success', `Clip saved: ${base}`)
      void rm(workDir, { recursive: true, force: true })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const cancelled = controller.signal.aborted || /cancelled/i.test(message)
      this.update(job, {
        status: cancelled ? 'cancelled' : 'failed',
        phase: cancelled ? 'cancelled' : 'failed',
        error: cancelled ? undefined : message,
        finishedAt: new Date().toISOString()
      })
      if (!cancelled) this.ctx.toast('error', `Clip failed: ${message}`)
      void rm(workDir, { recursive: true, force: true })
    } finally {
      this.controllers.delete(job.id)
      this.settle(job)
      void this.ctx.store.persist()
      void this.pump()
    }
  }
}

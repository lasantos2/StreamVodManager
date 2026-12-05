/** Resolves, probes and installs yt-dlp / ffmpeg. */
import { join } from 'node:path'
import type { ToolInfo, ToolStatus } from '@shared/types'
import type { Store } from './store'
import { ffmpegVersion, installTools, resolveToolPaths, ytDlpVersion, type ToolPaths } from '@core/tools.mts'

export interface ResolvedTools extends ToolPaths {
  bundled: boolean
}

export class ToolService {
  private installing = false
  private installError: string | undefined
  private cache: ToolStatus | null = null
  private cacheAt = 0
  private pending: Promise<ToolStatus> | null = null

  constructor(
    private store: Store,
    /** Shipped next to the app (resources/bin). */
    private resourcesBin: string,
    /** Per-user fallback, also where "Download tools" writes (userData/bin). */
    private userBin: string,
    private tmpDir: string,
    private onChange: (status: ToolStatus) => void
  ) {}

  get cached(): ToolStatus | null {
    return this.cache
  }

  async resolve(): Promise<ResolvedTools> {
    const { ytDlpPath, ffmpegPath } = this.store.settings
    const first = await resolveToolPaths({ binDir: this.resourcesBin, ytDlpPath, ffmpegPath })
    if (first.ytDlp && first.ffmpeg && first.ffprobe) {
      return { ...first, bundled: true }
    }
    const second = await resolveToolPaths({
      binDir: this.userBin,
      ytDlpPath: first.ytDlp ?? ytDlpPath,
      ffmpegPath: first.ffmpeg ?? ffmpegPath
    })
    return {
      binDir: second.binDir ?? first.binDir,
      ytDlp: second.ytDlp ?? first.ytDlp,
      ffmpeg: second.ffmpeg ?? first.ffmpeg,
      ffprobe: second.ffprobe ?? first.ffprobe,
      bundled: Boolean(first.ytDlp && first.ffmpeg)
    }
  }

  async status(force = false): Promise<ToolStatus> {
    if (!force && this.cache && Date.now() - this.cacheAt < 30_000) return this.cache
    if (this.pending) return this.pending
    this.pending = this.compute().finally(() => {
      this.pending = null
    })
    return this.pending
  }

  /** Re-probes the binaries and pushes the result to the UI. */
  async refresh(): Promise<ToolStatus> {
    const status = await this.status(true)
    this.onChange(status)
    return status
  }

  private async compute(): Promise<ToolStatus> {
    const resolved = await this.resolve()
    const status: ToolStatus = {
      ytDlp: await this.describe(resolved.ytDlp, resolved.bundled, 'yt-dlp'),
      ffmpeg: await this.describe(resolved.ffmpeg, resolved.bundled, 'ffmpeg'),
      installing: this.installing,
      installError: this.installError
    }
    this.cache = status
    this.cacheAt = Date.now()
    return status
  }

  private async describe(path: string | null, bundled: boolean, kind: 'yt-dlp' | 'ffmpeg'): Promise<ToolInfo> {
    if (!path) {
      return {
        path: null,
        version: null,
        ok: false,
        bundled: false,
        error: `${kind} was not found. Click "Download tools" to fetch it.`
      }
    }
    const version = kind === 'yt-dlp' ? await ytDlpVersion(path) : await ffmpegVersion(path)
    return {
      path,
      version,
      ok: Boolean(version),
      bundled,
      error: version ? undefined : `${kind} exists at ${path} but does not run.`
    }
  }

  /** Downloads both binaries into the per-user folder (works for installed apps). */
  async install(): Promise<ToolStatus> {
    if (this.installing) return this.status(true)
    this.installing = true
    this.installError = undefined
    this.onChange(await this.status(true))
    try {
      await installTools({
        destDir: this.userBin,
        tmpDir: join(this.tmpDir, 'tools')
      })
    } catch (err) {
      this.installError = err instanceof Error ? err.message : String(err)
    } finally {
      this.installing = false
    }
    return this.refresh()
  }

  /** Lets the user point at an existing binary. */
  async usePickedPath(kind: 'ytdlp' | 'ffmpeg', path: string): Promise<ToolStatus> {
    await this.store.saveSettings(kind === 'ytdlp' ? { ytDlpPath: path } : { ffmpegPath: path })
    return this.refresh()
  }
}

/**
 * On-disk state: settings, cached VODs/markers, job history and the OAuth token.
 * The token is encrypted with Electron's safeStorage (DPAPI on Windows) whenever
 * the OS supports it.
 */
import { readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type {
  ClipSettings,
  VodArchiveJob,
  Job,
  Marker,
  PostRecord,
  PublishBatch,
  PublishJob,
  Settings,
  SocialPlatform,
  StoredToken,
  Vod
} from '@shared/types'

export interface PersistedState {
  vods: Vod[]
  manualMarkers: Marker[]
  jobs: Job[]
  publishJobs: PublishJob[]
  posts: PostRecord[]
  publishBatches: PublishBatch[]
  /** Per broadcast + marker clip edits (title, caption, tags, window, format). */
  clipSettings: ClipSettings[]
  /** Whole-broadcast archives (download + YouTube upload). */
  vodJobs: VodArchiveJob[]
  /** Per-platform ISO date until which uploads are paused after a quota error. */
  publishPauses: Partial<Record<SocialPlatform, string>>
}

export function defaultSettings(defaultOutputDir: string): Settings {
  return {
    clientId: '',
    quality: 'best',
    outputDir: defaultOutputDir,
    filenameTemplate: '{channel}_{date}_{start}_{desc}',
    exactCuts: true,
    verticalMode: 'blur',
    defaultLeadSec: 30,
    defaultTailSec: 0,
    concurrency: 1,
    cookieFile: '',
    ytDlpPath: '',
    ffmpegPath: '',
    keepSourceCut: true,
    preferNativeVertical: true,
    instagramHostMode: 'catbox',
    instagramCatboxOptIn: false,
    defaultPrivacy: 'public',
    archiveDir: '',
    youtubeDailyCap: 6,
    tiktokDailyCap: 12,
    instagramDailyCap: 25,
    youtubeRedirectUri: '',
    tiktokRedirectUri: '',
    instagramRedirectUri: '',
    localEndpointEnabled: false,
    publicBaseUrl: '',
    webhookVerifyToken: ''
  }
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(path, 'utf8')
    return { ...fallback, ...(JSON.parse(raw) as T) }
  } catch {
    return fallback
  }
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
  await rename(tmp, path)
}

export class Store {
  readonly dir: string
  private settingsPath: string
  private statePath: string
  private tokenPath: string
  private persistTimer: NodeJS.Timeout | null = null

  settings: Settings
  state: PersistedState

  constructor(dir: string, defaultOutputDir: string) {
    this.dir = dir
    this.settingsPath = join(dir, 'settings.json')
    this.statePath = join(dir, 'state.json')
    this.tokenPath = join(dir, 'auth.json')
    this.settings = defaultSettings(defaultOutputDir)
    this.state = {
      vods: [],
      manualMarkers: [],
      jobs: [],
      publishJobs: [],
      posts: [],
      publishBatches: [],
      clipSettings: [],
      vodJobs: [],
      publishPauses: {}
    }
  }

  async init(defaultOutputDir: string): Promise<void> {
    this.settings = await readJson<Settings>(this.settingsPath, defaultSettings(defaultOutputDir))
    if (!this.settings.outputDir) this.settings.outputDir = defaultOutputDir
    // Migration: the shipped default used to be 15 s before + 30 s after the marker.
    // A marker usually means "the moment that just happened", so the default is now
    // the 30 s before it; anyone still on the old pair is moved over once.
    if (this.settings.defaultLeadSec === 15 && this.settings.defaultTailSec === 30) {
      this.settings = { ...this.settings, defaultLeadSec: 30, defaultTailSec: 0 }
      await writeJsonAtomic(this.settingsPath, this.settings)
    }
    this.state = await readJson<PersistedState>(this.statePath, {
      vods: [],
      manualMarkers: [],
      jobs: [],
      publishJobs: [],
      posts: [],
      publishBatches: [],
      clipSettings: [],
      vodJobs: [],
      publishPauses: {}
    })
    if (!Array.isArray(this.state.vods)) this.state.vods = []
    if (!Array.isArray(this.state.manualMarkers)) this.state.manualMarkers = []
    if (!Array.isArray(this.state.jobs)) this.state.jobs = []
    if (!Array.isArray(this.state.publishJobs)) this.state.publishJobs = []
    if (!Array.isArray(this.state.posts)) this.state.posts = []
    if (!Array.isArray(this.state.publishBatches)) this.state.publishBatches = []
    if (!Array.isArray(this.state.clipSettings)) this.state.clipSettings = []
    if (!Array.isArray(this.state.vodJobs)) this.state.vodJobs = []
    if (!this.state.publishPauses || typeof this.state.publishPauses !== 'object') this.state.publishPauses = {}
    // Anything that was mid-flight when the app closed can't keep running.
    for (const job of this.state.jobs) {
      if (['downloading', 'cutting', 'rendering', 'queued'].includes(job.status)) {
        job.status = 'cancelled'
        job.phase = 'interrupted — the app was closed'
      }
    }
    for (const job of this.state.publishJobs) {
      if (['queued', 'exporting', 'uploading', 'processing'].includes(job.status)) {
        job.status = 'cancelled'
        job.phase = 'interrupted — the app was closed'
      }
    }
    for (const job of this.state.vodJobs) {
      if (['queued', 'downloading', 'uploading', 'processing'].includes(job.status)) {
        job.status = 'failed'
        job.phase = 'interrupted — the app was closed'
        job.error = 'The app closed while this broadcast was downloading or uploading. Retry to resume where it stopped (the downloaded file is kept).'
      }
    }
  }

  async saveSettings(patch: Partial<Settings>): Promise<Settings> {
    this.settings = { ...this.settings, ...patch }
    await writeJsonAtomic(this.settingsPath, this.settings)
    return this.settings
  }

  /** Debounced persist for high-frequency updates such as job progress. */
  touch(): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      void this.persist()
    }, 600)
  }

  async persist(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.state.jobs = this.state.jobs.slice(0, 200)
    await writeJsonAtomic(this.statePath, this.state)
  }

  // ---- token -------------------------------------------------------------

  async loadToken(): Promise<StoredToken | null> {
    try {
      if (!existsSync(this.tokenPath)) return null
      const raw = JSON.parse(readFileSync(this.tokenPath, 'utf8')) as
        | { encrypted?: string }
        | { plain?: StoredToken | null }
      if ('encrypted' in raw && raw.encrypted) {
        const encrypted = Buffer.from(raw.encrypted, 'base64')
        if (await safeStorage.isAsyncEncryptionAvailable()) {
          const decrypted = await safeStorage.decryptStringAsync(encrypted)
          return JSON.parse(decrypted.result) as StoredToken
        }
        if (safeStorage.isEncryptionAvailable()) {
          return JSON.parse(safeStorage.decryptString(encrypted)) as StoredToken
        }
        return null
      }
      if ('plain' in raw && raw.plain) return raw.plain
      return null
    } catch {
      return null
    }
  }

  async saveToken(token: StoredToken | null): Promise<void> {
    if (!token) {
      await writeFile(this.tokenPath, JSON.stringify({ plain: null }), 'utf8')
      return
    }
    const serialised = JSON.stringify(token)
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const encrypted = await safeStorage.encryptStringAsync(serialised)
      await writeFile(this.tokenPath, JSON.stringify({ encrypted: encrypted.toString('base64') }), 'utf8')
    } else if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(serialised)
      await writeFile(this.tokenPath, JSON.stringify({ encrypted: encrypted.toString('base64') }), 'utf8')
    } else {
      await writeFile(this.tokenPath, JSON.stringify({ plain: token }), 'utf8')
    }
  }

  // ---- cached data -------------------------------------------------------

  upsertVod(vod: Vod): Vod {
    const index = this.state.vods.findIndex((v) => v.id === vod.id)
    if (index >= 0) this.state.vods[index] = vod
    else this.state.vods.unshift(vod)
    this.touch()
    return vod
  }

  removeVod(id: string): void {
    this.state.vods = this.state.vods.filter((v) => v.id !== id)
    this.state.manualMarkers = this.state.manualMarkers.filter((m) => m.videoId !== id)
    this.touch()
  }

  getVod(id: string): Vod | undefined {
    return this.state.vods.find((v) => v.id === id)
  }

  /** Saved clip edits for one broadcast. */
  clipSettingsFor(vodId: string): ClipSettings[] {
    return this.state.clipSettings.filter((item) => item.vodId === vodId)
  }

  /** Creates or replaces one clip's saved settings. */
  upsertClipSettings(entry: ClipSettings): ClipSettings[] {
    const now = new Date().toISOString()
    const rest = this.state.clipSettings.filter((item) => item.key !== entry.key)
    this.state.clipSettings = [{ ...entry, updatedAt: now }, ...rest].slice(0, 5000)
    this.touch()
    return this.clipSettingsFor(entry.vodId)
  }

  clearClipSettings(vodId: string, key: string): ClipSettings[] {
    this.state.clipSettings = this.state.clipSettings.filter((item) => item.key !== key)
    this.touch()
    return this.clipSettingsFor(vodId)
  }
}

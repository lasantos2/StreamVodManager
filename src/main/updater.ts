/**
 * Auto-update state machine. Electron-free so `scripts/e2e-update.mts` can drive
 * it with a fake backend: `index.ts` plugs in electron-updater's `autoUpdater`,
 * the mock harness plugs in `mockUpdateBackend()`.
 *
 * Nothing is forced: a check only offers the new version, `download()` runs when
 * the user asks, and `install()` quits into the new build only after that.
 */
import type { UpdateState } from '../shared/types.ts'
import { describeUpdateError } from '../core/updates.mts'

export type UpdateEventName =
  | 'checking-for-update'
  | 'update-available'
  | 'update-not-available'
  | 'download-progress'
  | 'update-downloaded'
  | 'error'

export interface UpdatePayload {
  version?: string
  percent?: number
  error?: string
}

export type UpdateListener = (payload?: UpdatePayload) => void

/** The slice of electron-updater's autoUpdater the service needs. */
export interface UpdaterBackend {
  on(event: UpdateEventName, listener: UpdateListener): void
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(): void
}

export interface UpdaterDeps {
  backend: UpdaterBackend
  /** Version of the running app, e.g. "0.2.0". */
  currentVersion: string
  /** False in a development run (npm run dev): there is no update feed there. */
  packaged: boolean
  /** Mock/harness run: the fake backend answers, so behave as if packaged. */
  mock?: boolean
  /** The "check for updates on start" setting. */
  autoCheck: () => boolean
  /** The version the user skipped, or ''. */
  skippedVersion: () => string
  /** Remembers (or clears, with '') a skipped version. */
  onSkip: (version: string) => void
  emit: (state: UpdateState) => void
  toast: (kind: 'info' | 'success' | 'error', message: string) => void
  /** Quiet check this long after start(); defaults to 8 s. */
  startDelayMs?: number
  now?: () => Date
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return String(error)
}

function clampPercent(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}

export class UpdaterService {
  private deps: UpdaterDeps
  private current: UpdateState
  private timer: ReturnType<typeof setTimeout> | null = null
  private manual = false
  private errorSeen = false
  private announcedAvailable: string | null = null
  private announcedReady = false

  constructor(deps: UpdaterDeps) {
    this.deps = deps
    this.current = this.supported()
      ? { status: 'idle' }
      : { status: 'unsupported', message: 'Updates work in the installed app only.' }

    deps.backend.on('checking-for-update', () => this.onChecking())
    deps.backend.on('update-available', (payload) => this.onAvailable(payload))
    deps.backend.on('update-not-available', () => this.onNotAvailable())
    deps.backend.on('download-progress', (payload) => this.onProgress(payload))
    deps.backend.on('update-downloaded', (payload) => this.onDownloaded(payload))
    deps.backend.on('error', (payload) => this.onError(payload?.error))
  }

  state(): UpdateState {
    return { ...this.current }
  }

  /** Called once at start-up: one quiet check, unless the user turned it off. */
  start(): void {
    if (!this.supported()) {
      this.set({ status: 'unsupported', message: 'Updates work in the installed app only.' })
      return
    }
    if (!this.deps.autoCheck()) return
    const delay = this.deps.startDelayMs ?? 8000
    this.timer = setTimeout(() => {
      this.timer = null
      void this.check(false)
    }, Math.max(0, delay))
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** `manual` = the user pressed "Check for updates": clears a skip and reports errors. */
  async check(manual: boolean): Promise<UpdateState> {
    if (!this.supported()) return this.state()
    if (this.current.status === 'downloading') return this.state()

    this.stop()
    if (manual && this.deps.skippedVersion()) this.deps.onSkip('')
    this.manual = manual
    this.errorSeen = false
    this.set({
      status: 'checking',
      version: this.current.version,
      skipped: undefined,
      message: undefined,
      percent: undefined
    })
    try {
      await this.deps.backend.checkForUpdates()
    } catch (error) {
      // The backend also emits 'error'; report it once.
      if (!this.errorSeen) this.fail(errorText(error), manual)
    }
    return this.state()
  }

  async download(): Promise<UpdateState> {
    if (this.current.status !== 'available') return this.state()
    this.manual = true
    this.errorSeen = false
    this.set({ status: 'downloading', percent: 0, message: undefined, skipped: undefined })
    try {
      await this.deps.backend.downloadUpdate()
    } catch (error) {
      if (!this.errorSeen) this.fail(errorText(error), true)
    }
    return this.state()
  }

  /** Quits into the downloaded installer. Does nothing unless a download is ready. */
  install(): void {
    if (this.current.status !== 'downloaded') return
    this.deps.backend.quitAndInstall()
  }

  /** "Skip this version": quiet until something newer is released. */
  dismiss(): UpdateState {
    const version = this.current.version
    if (this.current.status !== 'available' || !version) return this.state()
    this.deps.onSkip(version)
    this.set({ status: 'available', version, skipped: true })
    return this.state()
  }

  // ---- backend events -----------------------------------------------------

  private onChecking(): void {
    if (this.busy()) return
    if (this.current.status !== 'checking') this.set({ status: 'checking', skipped: undefined, message: undefined })
  }

  private onAvailable(payload?: UpdatePayload): void {
    if (this.busy()) return
    const version = payload?.version || this.current.version
    const skipped = Boolean(version) && !this.manual && version === this.deps.skippedVersion()
    this.set({
      status: 'available',
      version,
      skipped: skipped || undefined,
      percent: undefined,
      message: undefined,
      checkedAt: this.nowIso()
    })
    if (skipped || !version) return
    if (this.announcedAvailable !== version) {
      this.announcedAvailable = version
      this.deps.toast('info', `Update available — v${version}`)
    }
  }

  private onNotAvailable(): void {
    if (this.busy()) return
    this.set({
      status: 'up-to-date',
      version: undefined,
      percent: undefined,
      skipped: undefined,
      message: undefined,
      checkedAt: this.nowIso()
    })
  }

  private onProgress(payload?: UpdatePayload): void {
    this.set({
      status: 'downloading',
      percent: clampPercent(payload?.percent),
      skipped: undefined,
      message: undefined
    })
  }

  private onDownloaded(payload?: UpdatePayload): void {
    const version = payload?.version || this.current.version
    this.manual = false
    this.set({ status: 'downloaded', version, percent: 100, skipped: undefined, message: undefined })
    if (!this.announcedReady) {
      this.announcedReady = true
      this.deps.toast('success', 'Update ready — restart to install')
    }
  }

  private onError(raw: unknown): void {
    this.errorSeen = true
    this.fail(typeof raw === 'string' ? raw : errorText(raw), this.manual || this.current.status === 'downloading')
  }

  // ---- helpers ------------------------------------------------------------

  private supported(): boolean {
    return this.deps.packaged || this.deps.mock === true
  }

  /** While downloading or once downloaded, a late check answer must not overwrite the state. */
  private busy(): boolean {
    return this.current.status === 'downloading' || this.current.status === 'downloaded'
  }

  private fail(raw: string, loud: boolean): void {
    const message = describeUpdateError(raw)
    this.set({ status: 'error', percent: undefined, skipped: undefined, message, checkedAt: this.nowIso() })
    if (loud) this.deps.toast('error', `Update failed: ${message}`)
  }

  private set(patch: Partial<UpdateState>): void {
    this.current = { ...this.current, ...patch }
    this.deps.emit({ ...this.current })
  }

  private nowIso(): string {
    return (this.deps.now ? this.deps.now() : new Date()).toISOString()
  }
}

/** Every IPC handler. Input is validated here; renderers never touch fs or net. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { CH } from '@shared/api'
import type { Bootstrap, ClipExportRequest, PollResult } from '@shared/api'
import type {
  ArchiveDefaults,
  ArchiveRequest,
  ClipSpec,
  Marker,
  ClipDraftInput,
  ClipSettings,
  PublishBatchRequest,
  PublishPrivacy,
  PublishTargetInput,
  Settings,
  SocialPlatform,
  ToolInfo,
  ToolStatus,
  UpdateState,
  Vod,
  VodArchiveJob
} from '@shared/types'
import type { AuthManager } from './twitch/auth'
import { HelixError, parseVodId } from './twitch/api'
import type { HelixApi } from './twitch/api'
import type { JobQueue } from './jobs'
import type { Store } from './store'
import type { ToolService } from './toolService'
import type { AccountsLike } from './publish/accounts'
import type { EndpointService } from './endpoint'
import type { Publisher } from './publish/publisher'
import type { ArchiveService } from './archive'
import type { UpdaterService } from './updater'
import { fetchVodInfo } from '@core/downloader.mts'
import { normalizeRedirectUri } from '@core/publish/plans.mts'
import { isMock, MockJobQueue, mockAuth, mockMarkers, mockVods } from './mock'

export interface IpcDeps {
  store: Store
  auth: AuthManager
  api: HelixApi
  jobs: JobQueue
  tools: ToolService
  mockJobs: MockJobQueue | null
  accounts: AccountsLike
  publisher: Publisher
  archive: ArchiveService
  updater: UpdaterService
  endpoint: EndpointService
  getWindow: () => BrowserWindow | null
  defaultOutputDir: string
  binDir: string
  toast: (kind: 'info' | 'success' | 'error', message: string) => void
}

const QUALITIES = new Set(['best', '1080', '720'])
const VERTICAL_MODES = new Set(['blur', 'crop', 'top'])
const PRIVACY = new Set(['public', 'unlisted', 'private', 'friends'])
const SOCIAL_PLATFORMS = new Set<SocialPlatform>(['youtube', 'tiktok', 'instagram'])

/** Returned instantly on startup so the UI is not blocked by probing two binaries. */
function checkingToolStatus(): ToolStatus {
  const pending = (name: string): ToolInfo => ({
    path: null,
    version: null,
    ok: false,
    bundled: false,
    error: `${name}: checking…`
  })
  return { ytDlp: pending('yt-dlp'), ffmpeg: pending('ffmpeg'), installing: false }
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function asPlatform(value: unknown): SocialPlatform {
  if (typeof value === 'string' && SOCIAL_PLATFORMS.has(value as SocialPlatform)) return value as SocialPlatform
  throw new Error('Unknown platform')
}

/** Keeps the renderer from sending anything the adapters would choke on. */
function sanitiseTarget(raw: unknown): PublishTargetInput {
  const input = (raw ?? {}) as Record<string, unknown>
  const platform = asPlatform(input.platform)
  const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '')
  const bool = (value: unknown): boolean => value === true
  const privacyRaw = typeof input.privacy === 'string' ? input.privacy : 'public'
  const videoUrl = typeof input.videoUrl === 'string' ? input.videoUrl.trim().slice(0, 2000) : ''
  if (videoUrl && !/^https:\/\//i.test(videoUrl)) {
    throw new Error('The Instagram video link must be a public HTTPS URL.')
  }
  return {
    platform,
    enabled: input.enabled === undefined ? true : bool(input.enabled),
    title: text(input.title, 200),
    caption: text(input.caption, 6000),
    privacy: (PRIVACY.has(privacyRaw) ? privacyRaw : 'public') as PublishPrivacy,
    tags: Array.isArray(input.tags)
      ? input.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 15).map((tag) => tag.slice(0, 60))
      : [],
    madeForKids: bool(input.madeForKids),
    disableComments: bool(input.disableComments),
    disableDuet: bool(input.disableDuet),
    disableStitch: bool(input.disableStitch),
    coverTimeMs: clampNumber(input.coverTimeMs, 0, 3_600_000, 1000),
    shareToFeed: input.shareToFeed === undefined ? true : bool(input.shareToFeed),
    videoUrl: videoUrl || undefined
  }
}

/** One saved clip edit, as it arrives from the renderer. */
function sanitiseClipSettings(raw: unknown): ClipSettings {
  const input = (raw ?? {}) as Record<string, unknown>
  const text = (value: unknown, max: number): string | undefined =>
    typeof value === 'string' ? value.slice(0, max) : undefined
  const vodId = typeof input.vodId === 'string' ? input.vodId : ''
  const key = typeof input.key === 'string' ? input.key : ''
  if (!vodId || !key) throw new Error('A clip setting needs a broadcast and a clip id')
  const formats = input.formats === 'full' || input.formats === 'both' || input.formats === 'shorts' ? input.formats : undefined
  return {
    key,
    vodId,
    markerId: text(input.markerId, 200),
    filePath: text(input.filePath, 2000),
    title: text(input.title, 200),
    caption: text(input.caption, 6000),
    tags: text(input.tags, 500),
    startSec: input.startSec === undefined ? undefined : Math.max(0, Math.round(Number(input.startSec) || 0)),
    endSec: input.endSec === undefined ? undefined : Math.max(0, Math.round(Number(input.endSec) || 0)),
    formats,
    updatedAt: new Date().toISOString()
  }
}

/** One clip of a publish batch: a marker window to export, or an existing file. */
function sanitiseClip(raw: unknown): ClipDraftInput {
  const input = (raw ?? {}) as Record<string, unknown>
  const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '')
  const targets = Array.isArray(input.targets) ? input.targets.map((target) => sanitiseTarget(target)) : []

  const spec = (input.clipSpec ?? null) as Record<string, unknown> | null
  const clipSpec: ClipSpec | undefined =
    spec && typeof spec === 'object' && typeof spec.vodId === 'string' && spec.vodId
      ? {
          markerId: String(spec.markerId ?? ''),
          vodId: String(spec.vodId),
          title: String(spec.title ?? '').slice(0, 200),
          startSec: Math.max(0, Math.round(Number(spec.startSec) || 0)),
          endSec: Math.max(1, Math.round(Number(spec.endSec) || 0))
        }
      : undefined

  const filePath = typeof input.filePath === 'string' && input.filePath.trim() ? input.filePath : undefined
  if (!clipSpec && !filePath) throw new Error('Every clip needs a marker window or a file')
  const formats =
    input.formats === 'full' || input.formats === 'both' || input.formats === 'shorts' ? input.formats : undefined

  return {
    key: text(input.key, 200) || clipSpec?.markerId || filePath || '',
    markerId: clipSpec?.markerId,
    vodId: clipSpec?.vodId,
    label: text(input.label, 120),
    clipSpec,
    filePath,
    formats,
    targets
  }
}

export function registerIpc(deps: IpcDeps): void {
  const { store, auth, api, jobs, tools, mockJobs, accounts, publisher, archive, updater, endpoint, toast } = deps
  const win = (): BrowserWindow | null => deps.getWindow()

  const on = <T>(channel: string, handler: (...args: unknown[]) => Promise<T>): void => {
    ipcMain.handle(channel, async (_event, ...args: unknown[]) => handler(...args))
  }

  /** Opens a dialog owned by the main window when there is one. */
  const openDialog = async (options: Electron.OpenDialogOptions): Promise<string | null> => {
    const owner = win()
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
  }

  const saveDialog = async (options: Electron.SaveDialogOptions): Promise<string | null> => {
    const owner = win()
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    return result.canceled || !result.filePath ? null : result.filePath
  }

  // ---- bootstrap ---------------------------------------------------------

  on<Bootstrap>(CH.bootstrap, async () => ({
    settings: store.settings,
    auth: isMock ? mockAuth() : auth.state,
    tools: isMock
      ? {
          ytDlp: { path: 'C:\\tools\\yt-dlp.exe', version: '2026.11.20', ok: true, bundled: true },
          ffmpeg: { path: 'C:\\tools\\ffmpeg.exe', version: '7.1', ok: true, bundled: true },
          installing: false
        }
      : (tools.cached ?? checkingToolStatus()),
    jobs: isMock ? (mockJobs?.list() ?? []) : jobs.list(),
    vods: isMock ? mockVods() : [...store.state.vods].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    accounts: accounts.list(),
    publishJobs: publisher.jobs(),
    publishBatches: publisher.batches().map((view) => view.batch),
    vodJobs: archive.list(),
    posts: publisher.posts(),
    update: updater.state(),
    appVersion: app.getVersion(),
    isMock,
    paths: { userData: store.dir, binDir: deps.binDir, defaultOutputDir: deps.defaultOutputDir }
  }))

  // ---- auth --------------------------------------------------------------

  on(CH.authStart, async () => {
    if (isMock) {
      return {
        deviceCode: 'mock-device-code',
        userCode: 'ABCD-1234',
        verificationUri: 'https://www.twitch.tv/activate',
        expiresIn: 1800,
        interval: 5
      }
    }
    return auth.startDeviceFlow()
  })

  on<PollResult>(CH.authPoll, async (deviceCode) => {
    if (isMock) return { status: 'connected', auth: mockAuth() }
    if (typeof deviceCode !== 'string' || !deviceCode) throw new Error('Missing device code')
    return auth.poll(deviceCode)
  })

  on(CH.authStatus, async () => (isMock ? mockAuth() : auth.state))

  on(CH.authDisconnect, async () => (isMock ? { status: 'disconnected', scopes: [] } : auth.disconnect()))

  // ---- vods --------------------------------------------------------------

  on<Awaited<ReturnType<HelixApi['listVideos']>> | { vods: Vod[] }>(CH.vodsList, async (optsUntyped) => {
    const opts = (optsUntyped ?? {}) as { refresh?: boolean; cursor?: string }
    if (isMock) {
      const all = mockVods()
      return { vods: opts.cursor ? [] : all }
    }
    if (!opts.refresh && !opts.cursor) {
      return { vods: [...store.state.vods].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
    }
    if (!auth.isConnected || !auth.state.user) {
      throw new Error('Connect your Twitch account to load your past broadcasts.')
    }
    const page = await api.listVideos(auth.state.user.id, opts.cursor)
    for (const vod of page.vods) store.upsertVod(vod)
    return page
  })

  on<Vod>(CH.vodsAddByUrl, async (input) => {
    if (typeof input !== 'string') throw new Error('Paste a Twitch VOD link or id')
    const id = parseVodId(input)
    if (!id) throw new Error('That does not look like a Twitch VOD link (https://www.twitch.tv/videos/123456789)')
    const url = `https://www.twitch.tv/videos/${id}`

    if (!isMock && auth.isConnected) {
      try {
        const vod = await api.getVideo(id)
        if (vod) return store.upsertVod(vod)
      } catch {
        /* fall back to yt-dlp metadata below */
      }
    }

    const resolved = await tools.resolve()
    if (!resolved.ytDlp) throw new Error('yt-dlp is not available yet — open Settings → Tools and download it.')
    const info = await fetchVodInfo({
      ytDlpPath: resolved.ytDlp,
      url,
      cookiesFile: store.settings.cookieFile || undefined
    })
    const vod: Vod = {
      id,
      userId: '',
      userLogin: info.channel,
      userName: info.channel,
      title: info.title || `VOD ${id}`,
      createdAt: info.createdAt ?? new Date().toISOString(),
      durationSec: info.durationSec,
      thumbnailUrl: info.thumbnailUrl,
      url,
      viewCount: 0,
      viewable: 'public',
      type: 'archive',
      platform: 'twitch'
    }
    return store.upsertVod(vod)
  })

  on<void>(CH.vodsRemove, async (id) => {
    if (typeof id !== 'string') return
    store.removeVod(id)
  })

  // ---- markers -----------------------------------------------------------

  on<Marker[]>(CH.markersList, async (vodId) => {
    if (typeof vodId !== 'string' || !vodId) throw new Error('Missing VOD id')
    if (isMock) return [...mockMarkers(vodId), ...store.state.manualMarkers.filter((m) => m.videoId === vodId)]

    const manual = store.state.manualMarkers.filter((m) => m.videoId === vodId)
    const vod = store.getVod(vodId)
    // VODs added by link may have an unknown owner, so try the API in that case too.
    const ownerUnknown = !vod || !vod.userId
    const owns = Boolean(vod && auth.state.user && (ownerUnknown || vod.userId === auth.state.user.id))

    if (!auth.isConnected || !owns) {
      if (!auth.isConnected) {
        toast('info', 'Connect Twitch to read the markers you placed on this stream.')
      } else {
        toast('info', 'Twitch only exposes markers of your own broadcasts — add markers manually for this VOD.')
      }
      return manual.sort((a, b) => a.positionSec - b.positionSec)
    }

    try {
      const twitchMarkers = await api.listMarkers(vodId)
      return [...twitchMarkers, ...manual].sort((a, b) => a.positionSec - b.positionSec)
    } catch (err) {
      if (err instanceof HelixError && (err.status === 403 || err.status === 404)) {
        toast('info', 'Twitch returned no markers for this VOD (the marker API only works for your own broadcasts). Add markers manually.')
        return manual.sort((a, b) => a.positionSec - b.positionSec)
      }
      throw err
    }
  })

  on<Marker>(CH.markersAdd, async (inputUntyped) => {
    const input = (inputUntyped ?? {}) as { vodId?: string; positionSec?: number; description?: string }
    if (typeof input.vodId !== 'string' || !input.vodId) throw new Error('Missing VOD id')
    const position = clampNumber(input.positionSec, 0, 24 * 3600, 0)
    const marker: Marker = {
      id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      videoId: input.vodId,
      positionSec: position,
      description: (input.description ?? '').toString().slice(0, 200),
      createdAt: new Date().toISOString(),
      source: 'manual'
    }
    store.state.manualMarkers.push(marker)
    store.touch()
    return marker
  })

  on<void>(CH.markersRemove, async (id) => {
    if (typeof id !== 'string') return
    store.state.manualMarkers = store.state.manualMarkers.filter((m) => m.id !== id)
    store.touch()
  })

  // ---- clips + jobs ------------------------------------------------------

  on(CH.clipsExport, async (reqUntyped) => {
    const req = (reqUntyped ?? {}) as ClipExportRequest
    const specs = Array.isArray(req.specs) ? req.specs : []
    const clean: ClipSpec[] = specs.map((spec) => {
      const start = Math.max(0, Number(spec.startSec) || 0)
      const end = Math.max(start + 1, Number(spec.endSec) || start + 30)
      return {
        markerId: String(spec.markerId ?? ''),
        vodId: String(spec.vodId ?? ''),
        title: String(spec.title ?? '').slice(0, 200),
        startSec: Math.round(start),
        endSec: Math.round(end)
      }
    })
    if (clean.length === 0) throw new Error('Select at least one marker to export')
    if (isMock && mockJobs) {
      return mockJobs.enqueue(clean, { vertical: Boolean(req.vertical) }, (id) => mockVods().find((v) => v.id === id))
    }
    return jobs.enqueue(clean, { vertical: Boolean(req.vertical) })
  })

  on(CH.jobsList, async () => (isMock ? (mockJobs?.list() ?? []) : jobs.list()))

  on<void>(CH.jobsCancel, async (id) => {
    if (typeof id !== 'string') return
    if (isMock) mockJobs?.cancel(id)
    else jobs.cancel(id)
  })

  on<void>(CH.jobsRetry, async (id) => {
    if (typeof id !== 'string') return
    if (isMock) mockJobs?.retry(id)
    else jobs.retry(id)
  })

  on(CH.jobsClearFinished, async () => (isMock ? (mockJobs?.clearFinished() ?? []) : jobs.clearFinished()))

  // ---- tools -------------------------------------------------------------

  on<ToolStatus>(CH.toolsStatus, async () => tools.status())
  on<ToolStatus>(CH.toolsInstall, async () => tools.install())
  on<ToolStatus>(CH.toolsPick, async (kind) => {
    if (kind !== 'ytdlp' && kind !== 'ffmpeg') throw new Error('Unknown tool')
    const path = await openDialog({
      title: `Select ${kind === 'ytdlp' ? 'yt-dlp.exe' : 'ffmpeg.exe'}`,
      properties: ['openFile'],
      filters: [{ name: 'Executable', extensions: ['exe'] }]
    })
    if (!path) return tools.status()
    return tools.usePickedPath(kind, path)
  })

  // ---- optional local endpoint (Meta webhook + Instagram redirect) --------

  on(CH.endpointStatus, async () => endpoint.status())
  on(CH.endpointStart, async () => endpoint.start())
  on(CH.endpointStop, async () => endpoint.stopAndRemember())

  // ---- publishing accounts ----------------------------------------------

  on(CH.accountsList, async () => accounts.list())

  on(CH.accountsSave, async (platformUntyped, inputUntyped) => {
    const platform = asPlatform(platformUntyped)
    const input = (inputUntyped ?? {}) as { clientId?: unknown; clientSecret?: unknown; configId?: unknown; loginMode?: unknown }
    return accounts.saveCredentials(platform, {
      clientId: typeof input.clientId === 'string' ? input.clientId : '',
      clientSecret: typeof input.clientSecret === 'string' ? input.clientSecret : undefined,
      configId: typeof input.configId === 'string' ? input.configId : undefined,
      loginMode: input.loginMode === 'facebook' || input.loginMode === 'instagram' ? input.loginMode : undefined
    })
  })

  on(CH.accountsConnect, async (platformUntyped) => accounts.connect(asPlatform(platformUntyped)))

  on(CH.accountsSubmitRedirect, async (platformUntyped, inputUntyped) => {
    if (typeof inputUntyped !== 'string') throw new Error('Paste the redirect URL from your browser.')
    return accounts.submitRedirect(asPlatform(platformUntyped), inputUntyped)
  })

  on(CH.accountsCancelConnect, async (platformUntyped) => {
    await accounts.cancelConnect(asPlatform(platformUntyped))
  })

  on(CH.accountsDisconnect, async (platformUntyped) => accounts.disconnect(asPlatform(platformUntyped)))

  on(CH.accountsTest, async (platformUntyped) => accounts.test(asPlatform(platformUntyped)))

  // ---- publishing --------------------------------------------------------

  on(CH.publishSources, async () => publisher.sources())

  on(CH.publishPickFile, async () => {
    const path = await openDialog({
      title: 'Choose a video to publish',
      properties: ['openFile'],
      filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv'] }]
    })
    if (!path) return null
    return { path, check: await publisher.checkFile(path) }
  })

  on(CH.publishCheck, async (pathUntyped) => {
    if (typeof pathUntyped !== 'string' || (!isMock && !existsSync(pathUntyped))) throw new Error('Choose an existing video file')
    return publisher.checkFile(pathUntyped)
  })

  on(CH.publishEnqueue, async (requestUntyped) => {
    const request = (requestUntyped ?? {}) as { filePath?: unknown; targets?: unknown }
    const filePath = typeof request.filePath === 'string' ? request.filePath : ''
    if (!filePath || (!isMock && !existsSync(filePath))) throw new Error('Choose a clip to publish first')
    const rawTargets = Array.isArray(request.targets) ? request.targets : []
    const targets = rawTargets.map((raw) => sanitiseTarget(raw))
    return publisher.enqueue({ filePath, targets })
  })

  on(CH.publishEnqueueBatch, async (requestUntyped) => {
    const request = (requestUntyped ?? {}) as { label?: unknown; clips?: unknown }
    const rawClips = Array.isArray(request.clips) ? request.clips : []
    const clips: ClipDraftInput[] = rawClips.map((raw) => sanitiseClip(raw))
    if (clips.length === 0) throw new Error('Select at least one clip to publish')
    return publisher.enqueueBatch({
      label: typeof request.label === 'string' ? request.label.slice(0, 120) : '',
      clips
    } satisfies PublishBatchRequest)
  })

  on(CH.publishBatches, async () => publisher.batches().map((view) => view.batch))

  on(CH.publishDrafts, async (vodId) => {
    if (typeof vodId !== 'string' || !vodId) throw new Error('Missing broadcast id')
    return store.clipSettingsFor(vodId)
  })

  on(CH.publishSaveDraft, async (entryUntyped) => {
    const entry = sanitiseClipSettings(entryUntyped)
    return store.upsertClipSettings(entry)
  })

  on(CH.publishClearDraft, async (vodId, key) => {
    if (typeof vodId !== 'string' || typeof key !== 'string') throw new Error('Missing clip id')
    return store.clearClipSettings(vodId, key)
  })
  on(CH.publishVerifyBatch, async (id) => {
    if (typeof id !== 'string') throw new Error('Missing batch id')
    return publisher.verifyBatch(id)
  })
  on(CH.publishRetryFailed, async (id) => {
    if (typeof id !== 'string') throw new Error('Missing batch id')
    return publisher.retryFailed(id)
  })
  on(CH.publishCancelBatch, async (id) => {
    if (typeof id !== 'string') throw new Error('Missing batch id')
    return publisher.cancelWaiting(id)
  })
  on(CH.publishExportLog, async (id) => {
    if (typeof id !== 'string') throw new Error('Missing batch id')
    const path = await saveDialog({
      title: 'Save the publish log',
      defaultPath: join(store.settings.outputDir || deps.defaultOutputDir, `publish-log-${id.slice(0, 8)}.csv`),
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (!path) return null
    await publisher.exportBatchLog(id, path)
    return path
  })

  on(CH.publishJobs, async () => publisher.jobs())
  on(CH.publishCancel, async (id) => {
    if (typeof id === 'string') publisher.cancel(id)
  })
  on(CH.publishRetry, async (id) => {
    if (typeof id === 'string') publisher.retry(id)
  })
  on(CH.publishClearFinished, async () => publisher.clearFinished())
  on(CH.publishPosts, async () => publisher.posts())

  on(CH.publishRefreshMetrics, async (platformsUntyped) => {
    const list = Array.isArray(platformsUntyped)
      ? platformsUntyped.filter((value): value is SocialPlatform => typeof value === 'string' && SOCIAL_PLATFORMS.has(value as SocialPlatform))
      : undefined
    return publisher.refreshMetrics(list)
  })

  on(CH.publishRemovePost, async (id) => {
    if (typeof id !== 'string') throw new Error('Missing post id')
    return publisher.removePost(id)
  })

  // ---- archiving full broadcasts -----------------------------------------

  on<VodArchiveJob[]>(CH.archiveList, async () => archive.list())

  /** A broadcast from the saved list, or the mock fixtures used by the harness. */
  const findVod = (vodId: string): Vod => {
    const vod = isMock ? mockVods().find((entry) => entry.id === vodId) : store.getVod(vodId)
    if (!vod) throw new Error('That broadcast is not in the list — refresh Broadcasts and try again.')
    return vod
  }

  on<ArchiveDefaults>(CH.archiveDefaults, async (vodId) => {
    if (typeof vodId !== 'string' || !vodId) throw new Error('Missing broadcast id')
    return archive.defaults(findVod(vodId))
  })

  on<VodArchiveJob[]>(CH.archiveEnqueue, async (requestUntyped) => {
    const request = requestUntyped as ArchiveRequest | undefined
    if (!request || typeof request.vodId !== 'string') throw new Error('Missing broadcast id')
    return archive.enqueue(request, findVod(request.vodId))
  })

  on<void>(CH.archiveCancel, async (id) => {
    if (typeof id === 'string' && id) {
      archive.cancel(id)
      toast('info', 'Archive cancelled')
    }
  })

  on<void>(CH.archiveRetry, async (id) => {
    if (typeof id === 'string' && id) {
      archive.retry(id)
      toast('info', 'Archive queued again')
    }
  })

  on<VodArchiveJob[]>(CH.archiveRemove, async (id) => (typeof id === 'string' ? archive.remove(id) : archive.list()))

  on<VodArchiveJob[]>(CH.archiveVerify, async (id) => {
    if (typeof id !== 'string' || !id) throw new Error('Missing archive id')
    return archive.verify(id)
  })

  on<VodArchiveJob[]>(CH.archiveClearFinished, async () => archive.clearFinished())

  // ---- updates -----------------------------------------------------------

  on<UpdateState>(CH.updatesState, async () => updater.state())

  // A manual check: clears a skipped version and reports errors to the user.
  on<UpdateState>(CH.updatesCheck, async () => updater.check(true))

  on<UpdateState>(CH.updatesDownload, async () => updater.download())

  on<UpdateState>(CH.updatesDismiss, async () => updater.dismiss())

  on<void>(CH.updatesInstall, async () => {
    // Quits, runs the downloaded installer and reopens the app.
    updater.install()
  })

  // ---- settings + dialogs ------------------------------------------------

  on(CH.settingsGet, async () => store.settings)

  on<Settings>(CH.settingsSave, async (patchUntyped) => {
    const patch = (patchUntyped ?? {}) as Record<string, unknown>
    const next: Partial<Settings> = {}
    if (typeof patch.clientId === 'string') next.clientId = patch.clientId.trim()
    if (typeof patch.quality === 'string' && QUALITIES.has(patch.quality)) next.quality = patch.quality as Settings['quality']
    if (typeof patch.outputDir === 'string' && patch.outputDir.trim()) next.outputDir = patch.outputDir.trim()
    if (typeof patch.filenameTemplate === 'string') next.filenameTemplate = patch.filenameTemplate.slice(0, 120) || '{channel}_{date}_{start}_{desc}'
    if (typeof patch.exactCuts === 'boolean') next.exactCuts = patch.exactCuts
    if (typeof patch.keepSourceCut === 'boolean') next.keepSourceCut = patch.keepSourceCut
    if (typeof patch.preferNativeVertical === 'boolean') next.preferNativeVertical = patch.preferNativeVertical
    if (typeof patch.verticalMode === 'string' && VERTICAL_MODES.has(patch.verticalMode)) {
      next.verticalMode = patch.verticalMode as Settings['verticalMode']
    }
    if (patch.defaultLeadSec !== undefined) next.defaultLeadSec = clampNumber(patch.defaultLeadSec, 0, 600, 30)
    if (patch.defaultTailSec !== undefined) next.defaultTailSec = clampNumber(patch.defaultTailSec, 0, 1800, 0)
    if (patch.concurrency !== undefined) next.concurrency = clampNumber(patch.concurrency, 1, 4, 1)
    if (typeof patch.cookieFile === 'string') next.cookieFile = patch.cookieFile.trim()
    if (typeof patch.autoCheckUpdates === 'boolean') next.autoCheckUpdates = patch.autoCheckUpdates
    if (typeof patch.archiveDir === 'string') next.archiveDir = patch.archiveDir.trim()
    if (typeof patch.ytDlpPath === 'string') next.ytDlpPath = patch.ytDlpPath.trim()
    if (typeof patch.ffmpegPath === 'string') next.ffmpegPath = patch.ffmpegPath.trim()
    for (const key of ['youtubeRedirectUri', 'tiktokRedirectUri', 'instagramRedirectUri'] as const) {
      const value = patch[key]
      if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed && !/^https?:\/\/\S+$/i.test(trimmed)) {
          throw new Error('A redirect URI must start with http:// or https:// and contain no spaces')
        }
        next[key] = normalizeRedirectUri(trimmed)
      }
    }
    if (typeof patch.instagramHostMode === 'string' && (patch.instagramHostMode === 'catbox' || patch.instagramHostMode === 'manual')) {
      next.instagramHostMode = patch.instagramHostMode
    }
    if (typeof patch.instagramCatboxOptIn === 'boolean') next.instagramCatboxOptIn = patch.instagramCatboxOptIn
    if (typeof patch.localEndpointEnabled === 'boolean') next.localEndpointEnabled = patch.localEndpointEnabled
    if (typeof patch.webhookVerifyToken === 'string') next.webhookVerifyToken = patch.webhookVerifyToken.trim().slice(0, 120)
    if (typeof patch.publicBaseUrl === 'string') {
      const base = patch.publicBaseUrl.trim().replace(/\/+$/, '')
      if (base && !/^https?:\/\/\S+$/i.test(base)) throw new Error('The public base URL must start with https:// and contain no spaces')
      next.publicBaseUrl = base
    }
    if (typeof patch.defaultPrivacy === 'string' && PRIVACY.has(patch.defaultPrivacy)) {
      next.defaultPrivacy = patch.defaultPrivacy as Settings['defaultPrivacy']
    }
    return store.saveSettings(next)
  })

  on<string | null>(CH.pickFolder, async (current) => {
    return openDialog({
      title: 'Choose where clips are saved',
      defaultPath: typeof current === 'string' && current ? current : deps.defaultOutputDir,
      properties: ['openDirectory', 'createDirectory']
    })
  })

  on<string | null>(CH.pickFile, async (kind) => {
    return openDialog({
      title: kind === 'cookies' ? 'Select a cookies.txt file' : 'Select an executable',
      properties: ['openFile'],
      filters: kind === 'cookies' ? [{ name: 'Cookies', extensions: ['txt'] }] : [{ name: 'Executable', extensions: ['exe'] }]
    })
  })

  // ---- shell helpers -----------------------------------------------------

  on<void>(CH.openExternal, async (url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('Only http(s) links can be opened')
    await shell.openExternal(url)
  })

  on<string>(CH.openPath, async (path) => {
    if (typeof path !== 'string' || !existsSync(path)) return 'File not found'
    return shell.openPath(path)
  })

  on<void>(CH.showInFolder, async (path) => {
    if (typeof path === 'string' && path) shell.showItemInFolder(path)
  })
}

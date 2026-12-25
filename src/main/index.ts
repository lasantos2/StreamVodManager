import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { app, BrowserWindow, Menu, shell } from 'electron'
import { CH } from '@shared/api'
import { isMock } from './mock'
import { Store } from './store'
import { registerIpc } from './ipc'
import { JobQueue } from './jobs'
import { MockJobQueue, mockUpdateBackend } from './mock'
import { ToolService } from './toolService'
import { HelixApi } from './twitch/api'
import { AuthManager } from './twitch/auth'
import { AccountsManager, type AccountsLike } from './publish/accounts'
import { MockAccounts } from './publish/mock'
import { Publisher } from './publish/publisher'
import { ArchiveService } from './archive'
import { UpdaterService, type UpdaterBackend } from './updater'
import { EndpointService } from './endpoint'
import { autoUpdater } from 'electron-updater'
import { instagramAdapter } from './publish/instagram'
import { tiktokAdapter } from './publish/tiktok'
import { youtubeAdapter } from './publish/youtube'
import { OAUTH_PROTOCOL, parseOAuthDeepLink } from '@core/publish/oauth.mts'
import { normalizeRedirectUri, resolvePublicRedirect } from '@core/publish/plans.mts'

let mainWindow: BrowserWindow | null = null
/** Only used by the dev harness (screenshots / selftest). */
let harnessStore: Store | null = null
/** Set once accounts exist, so deep links that arrive early can be handled. */
let accountsRef: AccountsLike | null = null
let archiveRef: ArchiveService | null = null
let updaterRef: UpdaterService | null = null
const pendingDeepLinks: string[] = []

app.setAppUserModelId('com.streamvodmanager.app')

// Lets the dev harness run against a throwaway profile instead of the real one.
if (process.env.SVM_USER_DATA) {
  mkdirSync(process.env.SVM_USER_DATA, { recursive: true })
  app.setPath('userData', process.env.SVM_USER_DATA)
}

// `streamvodmanager://oauth/<platform>?code=…` — the hosted callback page uses this
// to hand the authorisation code straight back to the app.
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(OAUTH_PROTOCOL, process.execPath, [resolve(process.argv[1] as string)])
} else {
  app.setAsDefaultProtocolClient(OAUTH_PROTOCOL)
}

function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

const toast = (kind: 'info' | 'success' | 'error', message: string): void => send(CH.evToast, { kind, message })

/** Routes a `streamvodmanager://…` link into the pending account connection. */
function handleDeepLink(url: string): void {
  const parsed = parseOAuthDeepLink(url)
  if (!parsed) return
  if (!parsed.platform) {
    toast('error', 'That link did not name a platform (expected streamvodmanager://oauth/instagram?code=…)')
    return
  }
  if (!accountsRef) {
    pendingDeepLinks.push(url)
    return
  }
  if (parsed.error) {
    toast('error', `The platform refused the login: ${parsed.errorDescription ?? parsed.error}`)
    return
  }
  console.log(`[deeplink] ${parsed.platform} callback received`)
  accountsRef
    .submitRedirect(parsed.platform, url)
    .then(() => toast('success', `Finishing the ${parsed.platform} connection…`))
    .catch((err: unknown) => toast('error', err instanceof Error ? err.message : String(err)))
}

function deepLinkFrom(argv: string[]): string | undefined {
  return argv.find((arg) => arg.toLowerCase().startsWith(`${OAUTH_PROTOCOL}://`))
}

async function bootstrap(): Promise<void> {
  const userData = app.getPath('userData')
  await mkdir(userData, { recursive: true })

  const defaultOutputDir = join(app.getPath('videos'), 'Stream VOD Manager')
  const tmpDir = join(userData, 'tmp')
  const resourcesBin = app.isPackaged ? join(process.resourcesPath, 'bin') : join(app.getAppPath(), 'resources', 'bin')
  const userBin = join(userData, 'bin')

  const store = new Store(userData, defaultOutputDir)
  await store.init(defaultOutputDir)
  harnessStore = store

  const auth = new AuthManager(store, (state) => send(CH.evAuth, state))
  const tools = new ToolService(store, resourcesBin, userBin, tmpDir, (status) => send(CH.evTools, status))
  const api = new HelixApi(auth, store)
  const jobs = new JobQueue({
    store,
    tmpDir,
    tools: () => tools.resolve(),
    emit: (job) => send(CH.evJob, job),
    toast
  })
  const mockJobs = isMock ? new MockJobQueue((job) => send(CH.evJob, job)) : null

  const adapters = { youtube: youtubeAdapter, tiktok: tiktokAdapter, instagram: instagramAdapter }
  const accounts: AccountsLike = isMock
    ? new MockAccounts(adapters)
    : new AccountsManager(join(userData, 'social-accounts.json'), adapters, {
        openExternal: (url) => void shell.openExternal(url),
        onChange: (list) => send(CH.evAccounts, list),
        resolveRedirect: (platform) => {
          const key = platform === 'youtube' ? 'youtubeRedirectUri' : platform === 'tiktok' ? 'tiktokRedirectUri' : 'instagramRedirectUri'
          const explicit = normalizeRedirectUri(store.settings[key] ?? '')
          if (explicit) return explicit
          // Instagram and TikTok fall back to the optional public endpoint.
          return resolvePublicRedirect(platform, store.settings.publicBaseUrl)
        },
        onResult: (platform, state) => {
          if (state.connected) {
            toast('success', `Connected ${adapters[platform].label} as ${state.displayName ?? 'your account'}`)
          } else if (state.error) {
            toast('error', `${adapters[platform].label}: ${state.error}`)
          }
        }
      })
  if (accounts instanceof AccountsManager) await accounts.init()
  accountsRef = accounts

  const endpoint = new EndpointService({ store, accounts, toast })
  if (!isMock && (store.settings.localEndpointEnabled || store.settings.publicBaseUrl)) void endpoint.start()

  const publisher = new Publisher({
    store,
    accounts,
    tools: () => tools.resolve(),
    clips: jobs,
    emitJob: (job) => send(CH.evPublishJob, job),
    emitPosts: (posts) => send(CH.evPosts, posts),
    toast,
    mock: isMock
  })

  const archive = new ArchiveService({
    store,
    accounts,
    tools: () => tools.resolve(),
    emitJob: (job) => send(CH.evVodJob, job),
    emitPosts: (posts) => send(CH.evPosts, posts),
    toast,
    mock: isMock
  })
  archiveRef = archive

  const updater = new UpdaterService({
    backend: isMock ? mockUpdateBackend() : electronUpdaterBackend(),
    currentVersion: app.getVersion(),
    // SVM_UPDATE_FEED makes a dev run behave like an installed app against a local feed.
    packaged: app.isPackaged || (!app.isPackaged && Boolean(process.env.SVM_UPDATE_FEED)),
    mock: isMock,
    autoCheck: () => store.settings.autoCheckUpdates !== false,
    skippedVersion: () => store.settings.skippedUpdateVersion ?? '',
    onSkip: (version) => void store.saveSettings({ skippedUpdateVersion: version }),
    emit: (state) => send(CH.evUpdate, state),
    toast
  })
  updaterRef = updater

  // In mock mode the UI shows a fake Twitch user, so do not load the real token.
  if (!isMock) await auth.init()

  registerIpc({
    store,
    auth,
    api,
    jobs,
    tools,
    mockJobs,
    accounts,
    publisher,
    archive,
    updater,
    endpoint,
    getWindow: () => mainWindow,
    defaultOutputDir,
    binDir: resourcesBin,
    toast
  })

  void tools.refresh()
  // Resumes anything that was waiting for a quota reset when the app was closed.
  publisher.start()
  archive.start()

  createWindow()
  // One quiet check shortly after the window opens (installed builds only).
  updater.start()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}

/**
 * electron-updater's autoUpdater as an `UpdaterBackend`. Nothing downloads by
 * itself (`autoDownload = false`); a downloaded update installs when the app
 * is closed normally, or at once from "Restart to update".
 */
function electronUpdaterBackend(): UpdaterBackend {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowDowngrade = false
  autoUpdater.allowPrerelease = false

  // Dev-only test hook: point the updater at a local feed (see README, Continuous integration → checks).
  // electron-updater reads dev-app-update.yml from the project root in a development run.
  const feed = process.env.SVM_UPDATE_FEED
  if (feed && !app.isPackaged) {
    const config = ['provider: generic', `url: ${feed}`, 'updaterCacheDirName: stream-vod-manager-updater-dev', ''].join('\n')
    writeFileSync(join(app.getAppPath(), 'dev-app-update.yml'), config, 'utf8')
    autoUpdater.forceDevUpdateConfig = true
  }

  return {
    on: (event, listener) => {
      autoUpdater.on(event, (...args: unknown[]) => {
        if (event === 'update-available' || event === 'update-downloaded') {
          listener({ version: (args[0] as { version?: string } | undefined)?.version })
        } else if (event === 'download-progress') {
          listener({ percent: (args[0] as { percent?: number } | undefined)?.percent })
        } else if (event === 'error') {
          const error = args[0]
          listener({ error: error instanceof Error ? error.message : String(error) })
        } else {
          listener()
        }
      })
    },
    checkForUpdates: () => autoUpdater.checkForUpdates(),
    downloadUpdate: () => autoUpdater.downloadUpdate(),
    quitAndInstall: () => autoUpdater.quitAndInstall(false, true)
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    backgroundColor: '#0b0d12',
    title: 'Stream VOD Manager',
    autoHideMenuBar: true,
    ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'build', 'icon.png') }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  mainWindow = win

  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL
    if (devUrl && url.startsWith(devUrl)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  if (!app.isPackaged && (process.env.SVM_SHOT || process.env.SVM_SELFTEST)) {
    const store = harnessStore
    if (store) {
      void import('./devHarness').then(({ attachHarness }) =>
        attachHarness(win, { store, workDir: process.env.SVM_USER_DATA ?? app.getPath('userData') })
      )
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
    const link = deepLinkFrom(argv)
    if (link) handleDeepLink(link)
  })

  // macOS delivers protocol URLs through this event instead of argv.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleDeepLink(url)
  })

  app.whenReady().then(async () => {
    if (app.isPackaged) {
      Menu.setApplicationMenu(null)
    } else {
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          {
            label: 'Dev',
            submenu: [
              { role: 'reload' },
              { role: 'toggleDevTools', accelerator: 'F12' },
              { type: 'separator' },
              { role: 'quit' }
            ]
          }
        ])
      )
    }
    const initialLink = deepLinkFrom(process.argv)
    await bootstrap()
    // Deep links that arrived during start-up are flushed once accounts exist.
    for (const link of pendingDeepLinks.splice(0)) handleDeepLink(link)
    if (initialLink) handleDeepLink(initialLink)
  })

  app.on('window-all-closed', () => {
    // Stop an archive download or upload cleanly; both resume on the next run.
    archiveRef?.stop()
    updaterRef?.stop()
    if (process.platform !== 'darwin') app.quit()
  })
}

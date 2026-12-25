import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Bootstrap, Toast } from '@shared/api'
import type {
  AccountState,
  AuthState,
  ClipSpec,
  ConnectStart,
  Job,
  ClipDraftInput,
  PostRecord,
  PublishBatch,
  PublishJob,
  Settings,
  SocialPlatform,
  ToolStatus,
  UpdateState,
  Vod,
  VodArchiveJob
} from '@shared/types'
import { api, errorMessage } from './api'
import { AddVodModal } from './components/AddVodModal'
import { ArchiveView } from './components/ArchiveView'
import { ConnectModal } from './components/ConnectModal'
import { JobsView } from './components/JobsView'
import { PublishView } from './components/PublishView'
import { SettingsView } from './components/SettingsView'
import { Toasts, type ToastItem } from './components/Toasts'
import { TopBar, type View } from './components/TopBar'
import { VodDetail } from './components/VodDetail'
import { VodsView } from './components/VodsView'
import { Button, Empty, Spinner } from './components/ui'

const ACTIVE_STATUSES: Job['status'][] = ['queued', 'downloading', 'cutting', 'rendering']

function mergeBy<T extends { id: string; createdAt?: string }>(prev: T[], incoming: T[], sortByDate = false): T[] {
  const map = new Map(prev.map((item) => [item.id, item]))
  for (const item of incoming) map.set(item.id, item)
  const merged = [...map.values()]
  if (sortByDate) merged.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
  return merged
}

function upsertJobs(prev: Job[], incoming: Job[]): Job[] {
  return mergeBy(prev, incoming, true)
}

function upsertVods(prev: Vod[], incoming: Vod[]): Vod[] {
  return mergeBy(prev, incoming, true)
}

function upsertPublishJobs(prev: PublishJob[], incoming: PublishJob[]): PublishJob[] {
  return mergeBy(prev, incoming, true)
}

export default function App(): ReactNode {
  const [boot, setBoot] = useState<Bootstrap | null>(null)
  const [fatal, setFatal] = useState<string | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [auth, setAuth] = useState<AuthState>({ status: 'disconnected', scopes: [] })
  const [tools, setTools] = useState<ToolStatus | null>(null)
  const [toolsBusy, setToolsBusy] = useState(false)
  const [jobs, setJobs] = useState<Job[]>([])
  const [vods, setVods] = useState<Vod[]>([])
  const [cursor, setCursor] = useState<string | undefined>(undefined)
  const [vodsBusy, setVodsBusy] = useState(false)
  const [view, setView] = useState<View>('vods')
  const [selectedVodId, setSelectedVodId] = useState<string | null>(null)
  const [connectOpen, setConnectOpen] = useState(false)
  const [addVodOpen, setAddVodOpen] = useState(false)
  const [accounts, setAccounts] = useState<AccountState[]>([])
  const [publishJobs, setPublishJobs] = useState<PublishJob[]>([])
  const [posts, setPosts] = useState<PostRecord[]>([])
  const [publishBatches, setPublishBatches] = useState<PublishBatch[]>([])
  const [vodJobs, setVodJobs] = useState<VodArchiveJob[]>([])
  const [update, setUpdate] = useState<UpdateState>({ status: 'idle' })
  const [archiveVodId, setArchiveVodId] = useState<string | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const toastSeq = useRef(0)
  const loadedForUser = useRef<string | null>(null)

  const pushToast = useCallback((kind: Toast['kind'], message: string) => {
    const id = (toastSeq.current += 1)
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }])
    window.setTimeout(() => setToasts((prev) => prev.filter((toast) => toast.id !== id)), kind === 'error' ? 9000 : 4500)
  }, [])

  useEffect(() => {
    let alive = true
    api
      .bootstrap()
      .then((data) => {
        if (!alive) return
        setBoot(data)
        setSettings(data.settings)
        setAuth(data.auth)
        setTools(data.tools)
        setJobs(data.jobs)
        setVods(data.vods)
        setAccounts(data.accounts)
        setPublishJobs(data.publishJobs)
        setPublishBatches(data.publishBatches)
        setPosts(data.posts)
        setVodJobs(data.vodJobs)
        setUpdate(data.update)
        setSelectedVodId(data.vods[0]?.id ?? null)
        // Tool probing runs in the background in the main process; ask for the result.
        void api.tools
          .status()
          .then((status) => setTools(status))
          .catch(() => undefined)
      })
      .catch((err) => {
        if (alive) setFatal(errorMessage(err))
      })

    const offJob = api.onJob((job) => setJobs((prev) => upsertJobs(prev, [job])))
    const offAuth = api.onAuth((state) => setAuth(state))
    const offTools = api.onTools((status) => setTools(status))
    const offToast = api.onToast((toast) => pushToast(toast.kind, toast.message))
    const offAccounts = api.onAccounts((list) => setAccounts(list))
    const offPublishJob = api.onPublishJob((job) => setPublishJobs((prev) => upsertPublishJobs(prev, [job])))
    const offPosts = api.onPosts((list) => setPosts(list))
    const offVodJob = api.onVodJob((job) => setVodJobs((prev) => mergeBy(prev, [job])))
    const offUpdate = api.updates.onState((state) => setUpdate(state))
    return () => {
      alive = false
      offJob()
      offAuth()
      offTools()
      offToast()
      offAccounts()
      offPublishJob()
      offPosts()
      offVodJob()
      offUpdate()
    }
  }, [pushToast])

  const refreshVods = useCallback(async (): Promise<void> => {
    setVodsBusy(true)
    try {
      const page = await api.vods.list({ refresh: true })
      setVods((prev) => upsertVods(prev, page.vods))
      setCursor(page.cursor)
      setSelectedVodId((current) => current ?? page.vods[0]?.id ?? null)
    } catch (err) {
      pushToast('error', errorMessage(err))
    } finally {
      setVodsBusy(false)
    }
  }, [pushToast])

  // Pull the broadcast list once per signed-in account.
  useEffect(() => {
    if (auth.status !== 'connected' || !auth.user) {
      if (auth.status === 'disconnected') loadedForUser.current = null
      return
    }
    if (loadedForUser.current === auth.user.id) return
    loadedForUser.current = auth.user.id
    void refreshVods()
  }, [auth.status, auth.user, refreshVods])

  useEffect(() => {
    if (selectedVodId && vods.some((vod) => vod.id === selectedVodId)) return
    setSelectedVodId(vods[0]?.id ?? null)
  }, [vods, selectedVodId])

  const loadMoreVods = async (): Promise<void> => {
    if (!cursor || vodsBusy) return
    setVodsBusy(true)
    try {
      const page = await api.vods.list({ cursor })
      setVods((prev) => upsertVods(prev, page.vods))
      setCursor(page.cursor)
    } catch (err) {
      pushToast('error', errorMessage(err))
    } finally {
      setVodsBusy(false)
    }
  }

  const saveSettings = async (patch: Partial<Settings>): Promise<void> => {
    try {
      setSettings(await api.settings.save(patch))
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const installTools = async (): Promise<void> => {
    setToolsBusy(true)
    try {
      const status = await api.tools.install()
      setTools(status)
      if (status.ytDlp.ok && status.ffmpeg.ok) pushToast('success', 'yt-dlp and ffmpeg are ready')
      else pushToast('error', status.installError ?? 'Tools are still missing — see Settings → Tools')
    } catch (err) {
      pushToast('error', errorMessage(err))
    } finally {
      setToolsBusy(false)
    }
  }

  const pickTool = async (kind: 'ytdlp' | 'ffmpeg'): Promise<void> => {
    try {
      setTools(await api.tools.pick(kind))
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const pickFolder = async (): Promise<void> => {
    try {
      const dir = await api.dialog.pickFolder(settings?.outputDir)
      if (dir) await saveSettings({ outputDir: dir })
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const checkUpdate = async (): Promise<void> => {
    try {
      setUpdate(await api.updates.check())
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const downloadUpdate = async (): Promise<void> => {
    try {
      setUpdate(await api.updates.download())
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const installUpdate = async (): Promise<void> => {
    try {
      await api.updates.install()
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const dismissUpdate = async (): Promise<void> => {
    try {
      setUpdate(await api.updates.dismiss())
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const pickArchiveFolder = async (): Promise<void> => {
    try {
      const dir = await api.dialog.pickFolder(settings?.archiveDir || settings?.outputDir)
      if (dir) await saveSettings({ archiveDir: dir })
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const removeVod = async (vod: Vod): Promise<void> => {
    try {
      await api.vods.remove(vod.id)
      setVods((prev) => prev.filter((item) => item.id !== vod.id))
      pushToast('info', `Removed "${vod.title}" from the list`)
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const exportClips = async (specs: ClipSpec[], vertical: boolean): Promise<void> => {
    const created = await api.clips.export({ specs, vertical })
    setJobs((prev) => upsertJobs(prev, created))
    pushToast('success', `${created.length} clip${created.length === 1 ? '' : 's'} queued`)
    setView('queue')
  }

  const disconnect = async (): Promise<void> => {
    try {
      setAuth(await api.auth.disconnect())
      loadedForUser.current = null
      pushToast('info', 'Disconnected from Twitch')
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }


  const refreshBatches = useCallback(async (): Promise<void> => {
    try {
      setPublishBatches(await api.publish.batches())
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }, [pushToast])

  const enqueueBatch = async (request: { label: string; clips: ClipDraftInput[] }) => {
    const result = await api.publish.enqueueBatch(request)
    await refreshBatches()
    return result
  }

  const verifyBatch = async (id: string): Promise<void> => {
    try {
      const verified = await api.publish.verifyBatch(id)
      setPublishJobs((prev) => upsertPublishJobs(prev, verified))
      await refreshBatches()
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const exportLog = async (id: string): Promise<void> => {
    try {
      const saved = await api.publish.exportLog(id)
      if (saved) pushToast('success', 'Log saved to ' + saved)
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const retryFailed = async (id: string): Promise<void> => {
    try {
      const retried = await api.publish.retryFailed(id)
      setPublishJobs((prev) => upsertPublishJobs(prev, retried))
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const cancelBatch = async (id: string): Promise<void> => {
    try {
      const cancelled = await api.publish.cancelBatch(id)
      setPublishJobs((prev) => upsertPublishJobs(prev, cancelled))
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }
  const saveCredentials = async (platform: SocialPlatform, input: { clientId: string; clientSecret?: string }): Promise<void> => {
    setAccounts(await api.accounts.save(platform, input))
  }

  const connectPlatform = (platform: SocialPlatform): Promise<ConnectStart> => api.accounts.connect(platform)

  const submitRedirect = async (platform: SocialPlatform, input: string): Promise<void> => {
    setAccounts(await api.accounts.submitRedirect(platform, input))
  }

  const cancelConnect = async (platform: SocialPlatform): Promise<void> => {
    await api.accounts.cancelConnect(platform)
  }

  const disconnectPlatform = async (platform: SocialPlatform): Promise<void> => {
    setAccounts(await api.accounts.disconnect(platform))
    pushToast('info', 'Account disconnected')
  }

  const testPlatform = async (platform: SocialPlatform): Promise<void> => {
    try {
      setAccounts(await api.accounts.test(platform))
      pushToast('success', 'The connection works')
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const refreshMetrics = async (platforms?: SocialPlatform[]): Promise<void> => {
    try {
      setPosts(await api.publish.refreshMetrics(platforms))
      pushToast('success', 'Metrics refreshed')
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const removePost = async (id: string): Promise<void> => {
    setPosts(await api.publish.removePost(id))
  }


  const openConnect = (): void => {
    if (!settings?.clientId) {
      setView('settings')
      pushToast('info', 'Add your Twitch Client ID in Settings first, then connect.')
      return
    }
    setConnectOpen(true)
  }

  if (fatal) {
    return (
      <div className="app app-fatal">
        <Empty
          icon="!"
          title="The app could not start"
          body={fatal}
          action={
            <Button variant="subtle" onClick={() => window.location.reload()}>
              Reload
            </Button>
          }
        />
      </div>
    )
  }

  if (!boot || !settings) {
    return (
      <div className="app app-loading">
        <Spinner label="Starting Stream VOD Manager…" />
      </div>
    )
  }

  const selectedVod = vods.find((vod) => vod.id === selectedVodId) ?? null
  const activeJobs = jobs.filter((job) => ACTIVE_STATUSES.includes(job.status)).length
  const connected = auth.status === 'connected'

  return (
    <div className="app">
      <TopBar
        view={view}
        onChangeView={setView}
        auth={auth}
        activeJobs={activeJobs}
        activePublishes={publishJobs.filter((job) => ['queued', 'uploading', 'processing'].includes(job.status)).length}
        activeArchives={vodJobs.filter((job) => ['queued', 'downloading', 'uploading', 'processing'].includes(job.status)).length}
        update={update}
        onDownloadUpdate={() => void downloadUpdate()}
        onInstallUpdate={() => void installUpdate()}
        onConnect={openConnect}
        onOpenSettings={() => setView('settings')}
      />

      <main className="content">
        {view === 'vods' ? (
          <VodsView
            vods={vods}
            selectedId={selectedVodId}
            busy={vodsBusy}
            hasCursor={Boolean(cursor)}
            setupNeeded={!boot.isMock && (!settings.clientId || !connected)}
            connected={connected}
            onSelect={setSelectedVodId}
            onRefresh={() => void refreshVods()}
            onLoadMore={() => void loadMoreVods()}
            onAddVod={() => setAddVodOpen(true)}
            onRemoveVod={(vod) => void removeVod(vod)}
            onOpenSettings={() => setView('settings')}
          >
            {selectedVod ? (
              <VodDetail
                key={selectedVod.id}
                vod={selectedVod}
                settings={settings}
                onExport={exportClips}
                onArchive={() => {
                  setArchiveVodId(selectedVod.id)
                  setView('archive')
                }}
                pushToast={pushToast}
              />
            ) : (
              <Empty
                icon="◍"
                title="Pick a broadcast"
                body={
                  vods.length === 0
                    ? 'Your past broadcasts appear here once Twitch is connected. You can also add any public VOD by link.'
                    : 'Select a stream on the left to see its markers and cut clips from them.'
                }
                action={
                  vods.length === 0 ? (
                    <Button variant="subtle" onClick={() => setAddVodOpen(true)}>
                      Add a VOD by link
                    </Button>
                  ) : null
                }
              />
            )}
          </VodsView>
        ) : view === 'archive' ? (
          <ArchiveView
            vods={vods}
            vodsBusy={vodsBusy}
            jobs={vodJobs}
            posts={posts}
            accounts={accounts}
            initialVodId={archiveVodId ?? selectedVodId}
            onRefreshVods={() => void refreshVods()}
            onOpenSettings={() => setView('settings')}
          />
        ) : view === 'publish' ? (
          <PublishView
            settings={settings}
            accounts={accounts}
            vods={vods}
            vodsBusy={vodsBusy}
            onRefreshVods={() => void refreshVods()}
            jobs={publishJobs}
            posts={posts}
            batches={publishBatches}
            onRefreshBatches={() => void refreshBatches()}
            onEnqueueBatch={enqueueBatch}
            onVerifyBatch={(id) => void verifyBatch(id)}
            onExportLog={(id) => void exportLog(id)}
            onRetryFailed={(id) => void retryFailed(id)}
            onCancelBatch={(id) => void cancelBatch(id)}
            onRefreshMetrics={refreshMetrics}
            onRemovePost={(id) => void removePost(id)}
            onOpenSettings={() => setView('settings')}
            pushToast={pushToast}
            isMock={boot.isMock}
          />
        ) : view === 'queue' ? (
          <JobsView
            jobs={jobs}
            onCancel={(id) => void api.jobs.cancel(id)}
            onRetry={(id) => void api.jobs.retry(id)}
            onClearFinished={() => {
              void api.jobs.clearFinished().then(setJobs)
            }}
            onOpenPath={(path) => void api.openPath(path)}
            onShowInFolder={(path) => void api.showInFolder(path)}
          />
        ) : (
          <SettingsView
            settings={settings}
            auth={auth}
            tools={tools}
            toolsBusy={toolsBusy}
            appVersion={boot.appVersion}
            paths={boot.paths}
            isMock={boot.isMock}
            update={update}
            onCheckUpdate={checkUpdate}
            onDownloadUpdate={downloadUpdate}
            onInstallUpdate={installUpdate}
            onDismissUpdate={dismissUpdate}
            onSave={saveSettings}
            onInstallTools={installTools}
            onPickTool={pickTool}
            onPickFolder={pickFolder}
            onPickArchiveFolder={pickArchiveFolder}
            onConnect={() => setConnectOpen(true)}
            onDisconnect={() => void disconnect()}
            accounts={accounts}
            onSaveCredentials={saveCredentials}
            onConnectAccount={connectPlatform}
            onSubmitRedirect={submitRedirect}
            onCancelConnect={cancelConnect}
            onDisconnectAccount={disconnectPlatform}
            onTestAccount={testPlatform}
            pushToast={pushToast}
          />
        )}
      </main>

      {connectOpen ? (
        <ConnectModal
          onClose={() => setConnectOpen(false)}
          onConnected={(state) => {
            setAuth(state)
            loadedForUser.current = null
            pushToast('success', `Connected as ${state.user?.displayName ?? state.user?.login ?? 'Twitch user'}`)
          }}
        />
      ) : null}

      {addVodOpen ? (
        <AddVodModal
          onClose={() => setAddVodOpen(false)}
          onAdded={(vod) => {
            setVods((prev) => upsertVods(prev, [vod]))
            setSelectedVodId(vod.id)
            setView('vods')
            pushToast('success', `Added "${vod.title}"`)
          }}
        />
      ) : null}

      <Toasts items={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((toast) => toast.id !== id))} />
    </div>
  )
}

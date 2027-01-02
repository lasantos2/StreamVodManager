import { contextBridge, ipcRenderer } from 'electron'
import { CH } from '../shared/api'
import type { AppApi, PollResult, Toast } from '../shared/api'
import type {
  AccountState,
  ArchiveDefaults,
  ArchiveRequest,
  ClipSettings,
  AuthState,
  ConnectStart,
  DeviceFlow,
  EndpointStatus,
  Job,
  Marker,
  MediaCheck,
  PostRecord,
  PublishBatch,
  PublishBatchRequest,
  PublishJob,
  PublishRequest,
  PublishSource,
  Settings,
  SocialPlatform,
  ToolStatus,
  UpdateState,
  Vod,
  VodArchiveJob
} from '../shared/types'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>

const subscribe = <T>(channel: string, callback: (payload: T) => void): (() => void) => {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const api: AppApi = {
  bootstrap: () => invoke(CH.bootstrap),

  auth: {
    start: () => invoke<DeviceFlow>(CH.authStart),
    poll: (deviceCode: string) => invoke<PollResult>(CH.authPoll, deviceCode),
    status: () => invoke<AuthState>(CH.authStatus),
    disconnect: () => invoke<AuthState>(CH.authDisconnect)
  },

  vods: {
    list: (opts) => invoke(CH.vodsList, opts ?? {}),
    addByUrl: (url: string) => invoke<Vod>(CH.vodsAddByUrl, url),
    remove: (id: string) => invoke<void>(CH.vodsRemove, id)
  },

  markers: {
    list: (vodId: string) => invoke<Marker[]>(CH.markersList, vodId),
    add: (input) => invoke<Marker>(CH.markersAdd, input),
    remove: (id: string) => invoke<void>(CH.markersRemove, id)
  },

  clips: {
    export: (request) => invoke<Job[]>(CH.clipsExport, request)
  },

  jobs: {
    list: () => invoke<Job[]>(CH.jobsList),
    cancel: (id: string) => invoke<void>(CH.jobsCancel, id),
    retry: (id: string) => invoke<void>(CH.jobsRetry, id),
    clearFinished: () => invoke<Job[]>(CH.jobsClearFinished)
  },

  tools: {
    status: () => invoke<ToolStatus>(CH.toolsStatus),
    install: () => invoke<ToolStatus>(CH.toolsInstall),
    pick: (kind) => invoke<ToolStatus>(CH.toolsPick, kind)
  },

  settings: {
    get: () => invoke<Settings>(CH.settingsGet),
    save: (patch) => invoke<Settings>(CH.settingsSave, patch)
  },

  dialog: {
    pickFolder: (current?: string) => invoke<string | null>(CH.pickFolder, current),
    pickFile: (kind) => invoke<string | null>(CH.pickFile, kind)
  },

  endpoint: {
    status: () => invoke<EndpointStatus>(CH.endpointStatus),
    start: () => invoke<EndpointStatus>(CH.endpointStart),
    stop: () => invoke<EndpointStatus>(CH.endpointStop)
  },

  accounts: {
    list: () => invoke<AccountState[]>(CH.accountsList),
    save: (platform: SocialPlatform, input) => invoke<AccountState[]>(CH.accountsSave, platform, input),
    connect: (platform: SocialPlatform) => invoke<ConnectStart>(CH.accountsConnect, platform),
    submitRedirect: (platform: SocialPlatform, input: string) => invoke<AccountState[]>(CH.accountsSubmitRedirect, platform, input),
    cancelConnect: (platform: SocialPlatform) => invoke<void>(CH.accountsCancelConnect, platform),
    disconnect: (platform: SocialPlatform) => invoke<AccountState[]>(CH.accountsDisconnect, platform),
    test: (platform: SocialPlatform) => invoke<AccountState[]>(CH.accountsTest, platform)
  },

  publish: {
    sources: () => invoke<PublishSource[]>(CH.publishSources),
    pickFile: () => invoke<{ path: string; check: MediaCheck } | null>(CH.publishPickFile),
    check: (path: string) => invoke<MediaCheck>(CH.publishCheck, path),
    enqueue: (request: PublishRequest) => invoke<PublishJob[]>(CH.publishEnqueue, request),
    enqueueBatch: (request: PublishBatchRequest) => invoke<{ batch: PublishBatch; jobs: PublishJob[] }>(CH.publishEnqueueBatch, request),
    batches: () => invoke<PublishBatch[]>(CH.publishBatches),
    verifyBatch: (id: string) => invoke<PublishJob[]>(CH.publishVerifyBatch, id),
    exportLog: (id: string) => invoke<string | null>(CH.publishExportLog, id),
    cancelBatch: (id: string) => invoke<PublishJob[]>(CH.publishCancelBatch, id),
    retryFailed: (id: string) => invoke<PublishJob[]>(CH.publishRetryFailed, id),
    drafts: (vodId: string) => invoke<ClipSettings[]>(CH.publishDrafts, vodId),
    saveDraft: (entry: ClipSettings) => invoke<ClipSettings[]>(CH.publishSaveDraft, entry),
    clearDraft: (vodId: string, key: string) => invoke<ClipSettings[]>(CH.publishClearDraft, vodId, key),
    jobs: () => invoke<PublishJob[]>(CH.publishJobs),
    cancel: (id: string) => invoke<void>(CH.publishCancel, id),
    retry: (id: string) => invoke<void>(CH.publishRetry, id),
    clearFinished: () => invoke<PublishJob[]>(CH.publishClearFinished),
    posts: () => invoke<PostRecord[]>(CH.publishPosts),
    refreshMetrics: (platforms?: SocialPlatform[]) => invoke<PostRecord[]>(CH.publishRefreshMetrics, platforms),
    removePost: (id: string) => invoke<PostRecord[]>(CH.publishRemovePost, id)
  },

  archive: {
    list: () => invoke<VodArchiveJob[]>(CH.archiveList),
    defaults: (vodId: string) => invoke<ArchiveDefaults>(CH.archiveDefaults, vodId),
    enqueue: (request: ArchiveRequest) => invoke<VodArchiveJob[]>(CH.archiveEnqueue, request),
    cancel: (id: string) => invoke<void>(CH.archiveCancel, id),
    retry: (id: string) => invoke<void>(CH.archiveRetry, id),
    remove: (id: string) => invoke<VodArchiveJob[]>(CH.archiveRemove, id),
    verify: (id: string) => invoke<VodArchiveJob[]>(CH.archiveVerify, id),
    clearFinished: () => invoke<VodArchiveJob[]>(CH.archiveClearFinished)
  },

  updates: {
    state: () => invoke<UpdateState>(CH.updatesState),
    check: () => invoke<UpdateState>(CH.updatesCheck),
    download: () => invoke<UpdateState>(CH.updatesDownload),
    install: () => invoke<void>(CH.updatesInstall),
    dismiss: () => invoke<UpdateState>(CH.updatesDismiss),
    onState: (callback) => subscribe<UpdateState>(CH.evUpdate, callback)
  },

  openExternal: (url: string) => invoke<void>(CH.openExternal, url),
  openPath: (path: string) => invoke<string>(CH.openPath, path),
  showInFolder: (path: string) => invoke<void>(CH.showInFolder, path),

  onJob: (callback) => subscribe<Job>(CH.evJob, callback),
  onAuth: (callback) => subscribe<AuthState>(CH.evAuth, callback),
  onTools: (callback) => subscribe<ToolStatus>(CH.evTools, callback),
  onToast: (callback) => subscribe<Toast>(CH.evToast, callback),
  onAccounts: (callback) => subscribe<AccountState[]>(CH.evAccounts, callback),
  onPublishJob: (callback) => subscribe<PublishJob>(CH.evPublishJob, callback),
  onPosts: (callback) => subscribe<PostRecord[]>(CH.evPosts, callback),
  onVodJob: (callback) => subscribe<VodArchiveJob>(CH.evVodJob, callback)
}

contextBridge.exposeInMainWorld('api', api)

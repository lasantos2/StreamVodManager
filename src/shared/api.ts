import type {
  AccountState,
  ArchiveDefaults,
  ArchiveRequest,
  EndpointStatus,
  AuthState,
  ClipSettings,
  ClipSpec,
  ConnectStart,
  DeviceFlow,
  Job,
  Marker,
  MediaCheck,
  PostRecord,
  PublishBatch,
  PublishBatchRequest,
  PublishJob,
  PublishRequest,
  PublishSource,
  VodArchiveJob,
  Settings,
  SocialPlatform,
  ToolStatus,
  UpdateState,
  Vod,
  VodPage
} from './types'

/** IPC channel names, shared by main and preload. */
export const CH = {
  bootstrap: 'app:bootstrap',
  openExternal: 'app:openExternal',
  openPath: 'app:openPath',
  showInFolder: 'app:showInFolder',
  pickFolder: 'app:pickFolder',
  pickFile: 'app:pickFile',

  authStart: 'auth:start',
  authPoll: 'auth:poll',
  authStatus: 'auth:status',
  authDisconnect: 'auth:disconnect',

  vodsList: 'vods:list',
  vodsAddByUrl: 'vods:addByUrl',
  vodsRemove: 'vods:remove',

  markersList: 'markers:list',
  markersAdd: 'markers:add',
  markersRemove: 'markers:remove',

  clipsExport: 'clips:export',

  jobsList: 'jobs:list',
  jobsCancel: 'jobs:cancel',
  jobsRetry: 'jobs:retry',
  jobsClearFinished: 'jobs:clearFinished',

  toolsStatus: 'tools:status',
  toolsInstall: 'tools:install',
  toolsPick: 'tools:pick',

  settingsGet: 'settings:get',
  settingsSave: 'settings:save',

  endpointStatus: 'endpoint:status',
  endpointStart: 'endpoint:start',
  endpointStop: 'endpoint:stop',

  accountsList: 'accounts:list',
  accountsSave: 'accounts:save',
  accountsConnect: 'accounts:connect',
  accountsSubmitRedirect: 'accounts:submitRedirect',
  accountsCancelConnect: 'accounts:cancelConnect',
  accountsDisconnect: 'accounts:disconnect',
  accountsTest: 'accounts:test',

  publishSources: 'publish:sources',
  publishPickFile: 'publish:pickFile',
  publishCheck: 'publish:check',
  publishEnqueue: 'publish:enqueue',
  publishEnqueueBatch: 'publish:enqueueBatch',
  publishBatches: 'publish:batches',
  publishVerifyBatch: 'publish:verifyBatch',
  publishExportLog: 'publish:exportLog',
  publishCancelBatch: 'publish:cancelBatch',
  archiveList: 'archive:list',
  archiveDefaults: 'archive:defaults',
  archiveEnqueue: 'archive:enqueue',
  archiveCancel: 'archive:cancel',
  archiveRetry: 'archive:retry',
  archiveRemove: 'archive:remove',
  archiveVerify: 'archive:verify',
  archiveClearFinished: 'archive:clearFinished',

  publishDrafts: 'publish:drafts',
  publishSaveDraft: 'publish:saveDraft',
  publishClearDraft: 'publish:clearDraft',
  publishRetryFailed: 'publish:retryFailed',
  publishJobs: 'publish:jobs',
  publishCancel: 'publish:cancel',
  publishRetry: 'publish:retry',
  publishClearFinished: 'publish:clearFinished',
  publishPosts: 'publish:posts',
  publishRefreshMetrics: 'publish:refreshMetrics',
  publishRemovePost: 'publish:removePost',

  // main -> renderer events
  evJob: 'event:job',
  evAuth: 'event:auth',
  evTools: 'event:tools',
  evToast: 'event:toast',
  evAccounts: 'event:accounts',
  evPublishJob: 'event:publishJob',
  evPosts: 'event:posts',
  evVodJob: 'event:vodJob',

  updatesState: 'updates:state',
  updatesCheck: 'updates:check',
  updatesDownload: 'updates:download',
  updatesInstall: 'updates:install',
  updatesDismiss: 'updates:dismiss',
  evUpdate: 'event:update'
} as const

export type PollResult =
  | { status: 'pending' }
  | { status: 'slow_down' }
  | { status: 'expired'; message: string }
  | { status: 'denied'; message: string }
  | { status: 'connected'; auth: AuthState }

export interface Bootstrap {
  settings: Settings
  auth: AuthState
  tools: ToolStatus
  jobs: Job[]
  vods: Vod[]
  accounts: AccountState[]
  publishJobs: PublishJob[]
  publishBatches: PublishBatch[]
  vodJobs: VodArchiveJob[]
  posts: PostRecord[]
  update: UpdateState
  appVersion: string
  isMock: boolean
  paths: { userData: string; binDir: string; defaultOutputDir: string }
}

export interface Toast {
  kind: 'info' | 'success' | 'error'
  message: string
}

export interface ClipExportRequest {
  specs: ClipSpec[]
  vertical: boolean
}

/** The API exposed on `window.api` by the preload script. */
export interface AppApi {
  bootstrap(): Promise<Bootstrap>

  auth: {
    start(): Promise<DeviceFlow>
    poll(deviceCode: string): Promise<PollResult>
    status(): Promise<AuthState>
    disconnect(): Promise<AuthState>
  }

  vods: {
    list(opts?: { refresh?: boolean; cursor?: string }): Promise<VodPage>
    addByUrl(url: string): Promise<Vod>
    remove(id: string): Promise<void>
  }

  markers: {
    list(vodId: string): Promise<Marker[]>
    add(input: { vodId: string; positionSec: number; description: string }): Promise<Marker>
    remove(id: string): Promise<void>
  }

  clips: {
    export(req: ClipExportRequest): Promise<Job[]>
  }

  jobs: {
    list(): Promise<Job[]>
    cancel(id: string): Promise<void>
    retry(id: string): Promise<void>
    clearFinished(): Promise<Job[]>
  }

  tools: {
    status(): Promise<ToolStatus>
    install(): Promise<ToolStatus>
    pick(kind: 'ytdlp' | 'ffmpeg'): Promise<ToolStatus>
  }

  settings: {
    get(): Promise<Settings>
    save(patch: Partial<Settings>): Promise<Settings>
  }

  dialog: {
    pickFolder(current?: string): Promise<string | null>
    pickFile(kind: 'binary' | 'cookies'): Promise<string | null>
  }

  endpoint: {
    status(): Promise<EndpointStatus>
    start(): Promise<EndpointStatus>
    stop(): Promise<EndpointStatus>
  }

  accounts: {
    list(): Promise<AccountState[]>
    save(
      platform: SocialPlatform,
      input: { clientId: string; clientSecret?: string; configId?: string; loginMode?: 'instagram' | 'facebook' }
    ): Promise<AccountState[]>
    connect(platform: SocialPlatform): Promise<ConnectStart>
    submitRedirect(platform: SocialPlatform, input: string): Promise<AccountState[]>
    cancelConnect(platform: SocialPlatform): Promise<void>
    disconnect(platform: SocialPlatform): Promise<AccountState[]>
    test(platform: SocialPlatform): Promise<AccountState[]>
  }

  publish: {
    sources(): Promise<PublishSource[]>
    pickFile(): Promise<{ path: string; check: MediaCheck } | null>
    check(path: string): Promise<MediaCheck>
    enqueue(req: PublishRequest): Promise<PublishJob[]>
    enqueueBatch(req: PublishBatchRequest): Promise<{ batch: PublishBatch; jobs: PublishJob[] }>
    batches(): Promise<PublishBatch[]>
    verifyBatch(id: string): Promise<PublishJob[]>
    exportLog(id: string): Promise<string | null>
    cancelBatch(id: string): Promise<PublishJob[]>
    retryFailed(id: string): Promise<PublishJob[]>
    drafts(vodId: string): Promise<ClipSettings[]>
    saveDraft(entry: ClipSettings): Promise<ClipSettings[]>
    clearDraft(vodId: string, key: string): Promise<ClipSettings[]>
    jobs(): Promise<PublishJob[]>
    cancel(id: string): Promise<void>
    retry(id: string): Promise<void>
    clearFinished(): Promise<PublishJob[]>
    posts(): Promise<PostRecord[]>
    refreshMetrics(platforms?: SocialPlatform[]): Promise<PostRecord[]>
    removePost(id: string): Promise<PostRecord[]>
  }

  archive: {
    list(): Promise<VodArchiveJob[]>
    defaults(vodId: string): Promise<ArchiveDefaults>
    enqueue(request: ArchiveRequest): Promise<VodArchiveJob[]>
    cancel(id: string): Promise<void>
    retry(id: string): Promise<void>
    remove(id: string): Promise<VodArchiveJob[]>
    verify(id: string): Promise<VodArchiveJob[]>
    clearFinished(): Promise<VodArchiveJob[]>
  }

  updates: {
    state(): Promise<UpdateState>
    /** A manual check: clears a skipped version and reports errors. */
    check(): Promise<UpdateState>
    download(): Promise<UpdateState>
    /** Quits, installs the downloaded update and reopens the app. */
    install(): Promise<void>
    /** Hides this version until a newer one is released. */
    dismiss(): Promise<UpdateState>
    onState(cb: (state: UpdateState) => void): () => void
  }

  openExternal(url: string): Promise<void>
  openPath(path: string): Promise<string>
  showInFolder(path: string): Promise<void>

  onJob(cb: (job: Job) => void): () => void
  onAuth(cb: (auth: AuthState) => void): () => void
  onTools(cb: (status: ToolStatus) => void): () => void
  onToast(cb: (toast: Toast) => void): () => void
  onAccounts(cb: (accounts: AccountState[]) => void): () => void
  onPublishJob(cb: (job: PublishJob) => void): () => void
  onPosts(cb: (posts: PostRecord[]) => void): () => void
  onVodJob(cb: (job: VodArchiveJob) => void): () => void
}

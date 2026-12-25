/**
 * Shared domain types. This file must stay type-only: the pure modules in
 * `src/core` import it with `import type`, so Node can run them directly with
 * type stripping (no runtime import of this file happens).
 */

export type Platform = 'twitch'

export type Quality = 'best' | '1080' | '720'

/** How the 9:16 render frames the source. */
export type VerticalMode = 'blur' | 'crop' | 'top'

export interface Vod {
  id: string
  userId: string
  userLogin: string
  userName: string
  title: string
  /** ISO timestamp of stream start. */
  createdAt: string
  durationSec: number
  thumbnailUrl: string
  url: string
  viewCount: number
  viewable: 'public' | 'private'
  /** 'archive' for past broadcasts, 'highlight' for highlights. */
  type: string
  platform: Platform
}

export interface Marker {
  id: string
  videoId: string
  /** Seconds from the start of the VOD. */
  positionSec: number
  description: string
  createdAt: string | null
  source: 'twitch' | 'manual'
}

export interface ClipSpec {
  markerId: string
  vodId: string
  title: string
  startSec: number
  endSec: number
}

export type JobStatus =
  | 'queued'
  | 'downloading'
  | 'cutting'
  | 'rendering'
  | 'done'
  | 'failed'
  | 'cancelled'

export interface JobOutput {
  path: string
  kind: 'source' | 'vertical'
  sizeBytes: number
  durationSec: number
  width: number
  height: number
  /** True when the 9:16 render came from the stream's own vertical feed. */
  native?: boolean
}

export interface Job {
  id: string
  spec: ClipSpec
  vodTitle: string
  channel: string
  vodUrl: string
  quality: Quality
  vertical: boolean
  verticalMode: VerticalMode
  keepSource: boolean
  exactCuts: boolean
  status: JobStatus
  /** 0..100 */
  progress: number
  phase: string
  outputs: JobOutput[]
  error?: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
}

export interface User {
  id: string
  login: string
  displayName: string
  profileImageUrl: string
}

export interface AuthState {
  status: 'disconnected' | 'pending' | 'connected' | 'expired'
  user?: User
  scopes: string[]
  expiresAt?: number
  /** Human readable detail, e.g. why the connection expired. */
  message?: string
}

export interface DeviceFlow {
  deviceCode: string
  userCode: string
  /** Twitch verification page the user has to open. */
  verificationUri: string
  expiresIn: number
  interval: number
}

export interface Settings {
  clientId: string
  quality: Quality
  outputDir: string
  filenameTemplate: string
  exactCuts: boolean
  verticalMode: VerticalMode
  defaultLeadSec: number
  defaultTailSec: number
  concurrency: number
  cookieFile: string
  ytDlpPath: string
  ffmpegPath: string
  keepSourceCut: boolean
  /**
   * When the VOD carries a vertical feed (portrait frame, or a centred portrait
   * picture inside a landscape frame), render the 9:16 version from that
   * instead of reframing the landscape picture.
   */
  preferNativeVertical: boolean
  /** How Instagram gets a public HTTPS link for the clip. */
  instagramHostMode: 'catbox' | 'manual'
  /** Explicit consent for uploading clips to the public host. */
  instagramCatboxOptIn: boolean
  /** Default visibility preselected in the composer. */
  defaultPrivacy: PublishPrivacy
  /** Where full broadcasts are downloaded before they are uploaded. */
  archiveDir: string
  /** Uploads allowed per platform per local day (YouTube's quota is the real limit). */
  /**
   * Optional OAuth redirect URI overrides. Empty = the built-in loopback
   * (http://127.0.0.1:<port>/callback). Platforms that insist on HTTPS
   * (Instagram) need a tunnel or a hosted callback page instead.
   */
  youtubeRedirectUri: string
  tiktokRedirectUri: string
  instagramRedirectUri: string
  /** Optional local endpoint (OAuth callback + Meta webhooks), reachable through a tunnel. */
  localEndpointEnabled: boolean
  /** Public HTTPS base of that endpoint, e.g. https://abc.trycloudflare.com (no trailing slash). */
  publicBaseUrl: string
  /** Secret Meta echoes back during webhook verification. */
  webhookVerifyToken: string
  /** Look for a newer release quietly when the app starts. */
  autoCheckUpdates: boolean
  /** A version the user skipped: the chip and toast stay quiet for it. */
  skippedUpdateVersion: string
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'error'
  | 'unsupported'

/** What the updater is doing, as the renderer sees it. */
export interface UpdateState {
  status: UpdateStatus
  /** Version the update installs (or the version found on the last check). */
  version?: string
  /** 0..100 while downloading. */
  percent?: number
  /** Human-readable detail: the error text, or why updates are unavailable. */
  message?: string
  /** ISO time of the last finished check. */
  checkedAt?: string
  /** The user pressed "Skip this version" for the version on offer. */
  skipped?: boolean
}

export interface EndpointStatus {
  running: boolean
  port: number
  publicBaseUrl: string
  /** <publicBaseUrl>/callback — paste into Meta as the OAuth redirect URI. */
  oauthUrl?: string
  /** <publicBaseUrl>/webhook — paste into Meta as the webhook callback URL. */
  webhookUrl?: string
  verifyToken: string
  error?: string
}

// ---------------------------------------------------------------------------
// Publishing to YouTube / TikTok / Instagram
// ---------------------------------------------------------------------------

export type SocialPlatform = 'youtube' | 'tiktok' | 'instagram'

export type PublishPrivacy = 'public' | 'unlisted' | 'private' | 'friends'

/** The two things a clip can be turned into. */
export type ClipFormat = 'shorts' | 'full'

/** What a clip asks to be published as. */
export type ClipFormatChoice = 'shorts' | 'full' | 'both'

/** Saved per broadcast + marker, so a user's edits survive everything. */
export interface ClipSettings {
  /** "${vodId}:${markerId}" or "${vodId}:${filePath}". */
  key: string
  vodId: string
  markerId?: string
  filePath?: string
  /** undefined = follow the batch defaults. */
  title?: string
  caption?: string
  /** Raw tag text, parsed when the batch is queued. */
  tags?: string
  startSec?: number
  endSec?: number
  formats?: ClipFormatChoice
  updatedAt: string
}

export interface AccountState {
  platform: SocialPlatform
  /** Credentials (client id + secret) saved. */
  configured: boolean
  connected: boolean
  clientId?: string
  hasSecret: boolean
  /** Instagram only: which login flow the credentials belong to. */
  loginMode?: 'instagram' | 'facebook'
  /** Instagram only: Facebook Login for Business configuration id. */
  configId?: string
  displayName?: string
  accountId?: string
  avatarUrl?: string
  /** epoch ms when the access token expires, when known. */
  expiresAt?: number
  /** Platform caveat to show in the UI (e.g. private-only uploads). */
  note?: string
  error?: string
}

export interface ConnectStart {
  platform: SocialPlatform
  authUrl: string
  redirectUri: string
  port: number
  /** False when the local callback listener could not start; use the paste fallback. */
  listening: boolean
}

export interface PublishTargetInput {
  platform: SocialPlatform
  enabled: boolean
  /** YouTube title (other platforms ignore it and use the caption). */
  title: string
  caption: string
  privacy: PublishPrivacy
  /** YouTube only. */
  tags?: string[]
  madeForKids?: boolean
  /** YouTube category id (24 = Entertainment for clips, 20 = Gaming for archives). */
  categoryId?: string
  /** YouTube + TikTok. */
  disableComments?: boolean
  /** TikTok only. */
  disableDuet?: boolean
  disableStitch?: boolean
  coverTimeMs?: number
  /** Instagram only. */
  shareToFeed?: boolean
  /** Instagram only: pin a specific public URL instead of uploading to the host. */
  videoUrl?: string
}

export interface PublishRequest {
  filePath: string
  targets: PublishTargetInput[]
}

/** One clip inside a batch, already resolved by the composer (defaults + overrides applied). */
export interface ClipDraftInput {
  /** Marker id, or the file path for clips added with "choose a file". */
  key: string
  markerId?: string
  vodId?: string
  /** "12:50 — Balls near me :3" */
  label: string
  /** Present when the file still has to be exported from the broadcast. */
  clipSpec?: ClipSpec
  /** Present when the user picked a finished file. */
  filePath?: string
  /** Shorts, full landscape video, or both (ignored for file clips). */
  formats?: ClipFormatChoice
  /** Only the enabled platforms, with title/caption/tags already resolved. */
  targets: PublishTargetInput[]
}

export interface PublishBatchRequest {
  clips: ClipDraftInput[]
  label: string
}

export interface PublishBatch {
  id: string
  createdAt: string
  label: string
  /** Clips the user asked to publish. */
  clipCount: number
  /** Clips × platforms. */
  jobCount: number
  platforms: SocialPlatform[]
  notes?: string
}

export interface BatchSummary {
  requested: number
  posted: number
  failed: number
  /** Queued or actively running. */
  pending: number
  /** Parked until a platform's quota resets. */
  waiting: number
  cancelled: number
  verified: number
}

/** A batch with its live job list, as the renderer receives it. */
export interface BatchView {
  batch: PublishBatch
  summary: BatchSummary
  jobs: PublishJob[]
}

export type PublishStatus = 'queued' | 'exporting' | 'uploading' | 'processing' | 'posted' | 'failed' | 'cancelled'

export interface PublishJob {
  id: string
  platform: SocialPlatform
  filePath: string
  fileName: string
  caption: string
  /** Full composer section, kept so a retry needs no extra input. */
  target: PublishTargetInput
  status: PublishStatus
  /** 0..100 */
  progress: number
  phase: string
  postId?: string
  postUrl?: string
  error?: string
  createdAt: string
  finishedAt?: string
  batchId?: string
  batchLabel?: string
  /** Position of the clip inside its batch (0-based). */
  clipIndex?: number
  clipLabel?: string
  /** Which variant this job uploads. */
  format?: ClipFormat
  /** What the clip as a whole asked for. */
  clipFormats?: ClipFormatChoice
  /** Kept so an interrupted export can be resumed. */
  clipSpec?: ClipSpec
  attempts?: number
  /** Set while the job waits for a platform's daily quota to reset. */
  deferredUntil?: string
  verified?: boolean
  verifiedAt?: string
  verifyNote?: string
}

export interface PostMetrics {
  views?: number
  likes?: number
  comments?: number
  shares?: number
  saves?: number
}

export interface PostRecord {
  id: string
  platform: SocialPlatform
  postId: string
  postUrl?: string
  caption: string
  fileName: string
  filePath: string
  publishedAt: string
  thumbnailUrl?: string
  metrics?: PostMetrics
  metricsAt?: string
  metricsError?: string
}

export interface MediaCheck {
  width: number
  height: number
  durationSec: number
  vertical: boolean
  warnings: string[]
}

/** Whole-broadcast archival to YouTube. */
export type ArchiveStatus = 'queued' | 'downloading' | 'uploading' | 'processing' | 'posted' | 'failed' | 'cancelled'

export interface VodArchiveJob {
  id: string
  vodId: string
  vodUrl: string
  vodTitle: string
  channel: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  status: ArchiveStatus
  /** 0..100 across both stages (download 0-55, upload 55-100). */
  progress: number
  phase: string
  title: string
  description: string
  tags: string[]
  privacy: 'public' | 'unlisted' | 'private'
  madeForKids: boolean
  durationSec: number
  downloadedBytes?: number
  totalBytes?: number
  /** Download target; kept while downloading and for a retry. */
  filePath?: string
  /** YouTube resumable session URL, so an upload can resume after a restart. */
  uploadUrl?: string
  bytesSent?: number
  postId?: string
  postUrl?: string
  verified?: boolean
  verifiedAt?: string
  verifyNote?: string
  error?: string
  /** Set when a cap or pause pushed this job to a later time. */
  deferredUntil?: string
  /** Keep the downloaded file after a successful upload (default false). */
  deleteFileAfterUpload?: boolean
  updatedAt?: string
}

export interface ArchiveDefaults {
  title: string
  description: string
  tags: string[]
}

export interface ArchiveRequest {
  vodId: string
  title: string
  description: string
  tags: string[]
  privacy: 'public' | 'unlisted' | 'private'
  madeForKids: boolean
  /** Default true: the download is deleted once YouTube confirms the upload. */
  deleteFileAfterUpload?: boolean
}

export interface PublishSource {
  path: string
  fileName: string
  kind: 'source' | 'vertical'
  width: number
  height: number
  durationSec: number
  createdAt: string
  vodTitle?: string
}

export interface ToolInfo {
  path: string | null
  version: string | null
  ok: boolean
  error?: string
  /** Resolved from the app's own resources/bin folder. */
  bundled: boolean
}

export interface ToolStatus {
  ytDlp: ToolInfo
  ffmpeg: ToolInfo
  installing: boolean
  installError?: string
}

export interface MediaInfo {
  durationSec: number
  width: number
  height: number
  videoCodec: string
  audioCodec: string
}

export interface VodPage {
  vods: Vod[]
  cursor?: string
}

export interface MarkerPage {
  markers: Marker[]
  cursor?: string
}

/** OAuth token set as persisted on disk (encrypted when possible). */
export interface StoredToken {
  accessToken: string
  refreshToken: string
  /** epoch ms */
  expiresAt: number
  scopes: string[]
  userId: string
  login: string
}

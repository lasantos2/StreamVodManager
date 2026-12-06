/** Draft clips for the multi-clip publish composer. Pure helpers, no React. */
import type {
  ClipFormatChoice,
  ClipSettings,
  ClipSpec,
  Marker,
  PublishTargetInput,
  SocialPlatform,
  Vod
} from '@shared/types'
import { defaultClipWindow } from './format'
import { parseTags } from '@core/publish/plans.mts'
import { resolveClipFields } from '@core/publish/batch.mts'
import { normaliseClipWindow } from '@core/publish/clips.mts'

export interface ClipOverrides {
  title?: string
  caption?: string
  tags?: string
}

export interface ClipDraft {
  /** Stable key: the marker id, or the file path for chosen files. */
  key: string
  markerId?: string
  vodId?: string
  label: string
  /** Marker description, used by the {desc} naming token. */
  description?: string
  /** Present for marker clips (exported on publish). */
  clipSpec?: ClipSpec
  /** Present for clips that already exist as files. */
  filePath?: string
  startSec: number
  endSec: number
  durationSec: number
  /** The marker's own window, for “reset”. */
  markerStartSec: number
  markerEndSec: number
  markerPositionSec: number
  vodDurationSec: number
  formats: ClipFormatChoice
  selected: boolean
  expanded: boolean
  overrides: ClipOverrides
  /** True once the clip has saved settings on disk. */
  saved?: boolean
}

export interface PublishDefaults {
  caption: string
  title: string
  tags: string
}

export interface PlatformOptions {
  youtube: { enabled: boolean; privacy: string; madeForKids: boolean }
  tiktok: { enabled: boolean; privacy: string; comments: boolean; duet: boolean; stitch: boolean; coverSec: number }
  instagram: { enabled: boolean; shareToFeed: boolean; ownUrl: boolean; videoUrl: string }
}

export const ALL_PLATFORMS: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']

export function clipKey(vodId: string, markerId: string): string {
  return `${vodId}:${markerId}`
}

export function formatHms(seconds: number): string {
  const secs = Math.max(0, Math.floor(seconds))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

export function labelForMarker(marker: Marker, index: number): string {
  const description = marker.description?.trim()
  return `${formatHms(marker.positionSec)} — ${description || `Marker ${index + 1}`}`
}

/** Overrides that were saved for this clip (undefined = follow the defaults). */
function overridesFrom(settings: ClipSettings | undefined): ClipOverrides {
  if (!settings) return {}
  const overrides: ClipOverrides = {}
  if (settings.title !== undefined) overrides.title = settings.title
  if (settings.caption !== undefined) overrides.caption = settings.caption
  if (settings.tags !== undefined) overrides.tags = settings.tags
  return overrides
}

/** One draft per marker of the selected broadcast, with saved edits applied. */
export function draftsFromMarkers(
  markers: Marker[],
  vod: Vod | undefined,
  leadSec: number,
  tailSec: number,
  saved: ClipSettings[] = []
): ClipDraft[] {
  const vodId = vod?.id ?? ''
  const duration = vod?.durationSec ?? 0
  const byKey = new Map(saved.map((entry) => [entry.key, entry]))

  return markers.map((marker, index) => {
    const markerWindow = defaultClipWindow(marker.positionSec, leadSec, tailSec, duration)
    const stored = byKey.get(clipKey(vodId, marker.id))
    const window = normaliseClipWindow(
      stored?.startSec ?? markerWindow.startSec,
      stored?.endSec ?? markerWindow.endSec,
      duration
    )
    return {
      key: marker.id,
      markerId: marker.id,
      vodId,
      label: labelForMarker(marker, index),
      description: marker.description?.trim() || '',
      clipSpec: {
        markerId: marker.id,
        vodId,
        title: marker.description?.trim() || `marker ${formatHms(marker.positionSec)}`,
        startSec: window.startSec,
        endSec: window.endSec
      },
      startSec: window.startSec,
      endSec: window.endSec,
      durationSec: Math.max(1, window.endSec - window.startSec),
      markerStartSec: markerWindow.startSec,
      markerEndSec: markerWindow.endSec,
      markerPositionSec: marker.positionSec,
      vodDurationSec: duration,
      formats: stored?.formats ?? 'shorts',
      selected: true,
      expanded: false,
      overrides: overridesFrom(stored),
      saved: Boolean(stored)
    }
  })
}

export function draftFromFile(filePath: string, check: { durationSec: number; width: number; height: number }): ClipDraft {
  const fileName = filePath.split(/[\\/]/).pop() ?? filePath
  const duration = Math.max(1, Math.round(check.durationSec) || 1)
  return {
    key: filePath,
    label: fileName,
    filePath,
    startSec: 0,
    endSec: duration,
    durationSec: duration,
    markerStartSec: 0,
    markerEndSec: duration,
    markerPositionSec: 0,
    vodDurationSec: duration,
    formats: 'full',
    selected: true,
    expanded: false,
    overrides: {}
  }
}

/** Applies a hand-edited window to a draft, clamped to the VOD. */
export function withWindow(draft: ClipDraft, startSec: number, endSec: number): ClipDraft {
  const window = normaliseClipWindow(startSec, endSec, draft.vodDurationSec)
  return {
    ...draft,
    startSec: window.startSec,
    endSec: window.endSec,
    durationSec: Math.max(1, window.endSec - window.startSec),
    clipSpec: draft.clipSpec ? { ...draft.clipSpec, startSec: window.startSec, endSec: window.endSec } : draft.clipSpec
  }
}

/** Which fields of this clip are customised (for the row badges). */
export function customFields(draft: ClipDraft): string[] {
  const fields: string[] = []
  if (draft.overrides.title !== undefined) fields.push('title')
  if (draft.overrides.caption !== undefined) fields.push('caption')
  if (draft.overrides.tags !== undefined) fields.push('tags')
  return fields
}

/** True when the window was changed from what the marker produced. */
export function windowChanged(draft: ClipDraft): boolean {
  return draft.startSec !== draft.markerStartSec || draft.endSec !== draft.markerEndSec
}

/** The persisted shape for this clip. Windows are only stored when edited. */
export function toDraftSettings(draft: ClipDraft): ClipSettings {
  return {
    key: draft.vodId ? clipKey(draft.vodId, draft.markerId ?? draft.filePath ?? draft.key) : draft.key,
    vodId: draft.vodId ?? '',
    markerId: draft.markerId,
    filePath: draft.filePath,
    title: draft.overrides.title,
    caption: draft.overrides.caption,
    tags: draft.overrides.tags,
    startSec: windowChanged(draft) ? draft.startSec : undefined,
    endSec: windowChanged(draft) ? draft.endSec : undefined,
    formats: draft.formats,
    updatedAt: new Date().toISOString()
  }
}

/** Defaults + this clip's overrides, per platform, for the active platforms. */
export function buildTargets(
  draft: ClipDraft,
  defaults: PublishDefaults,
  options: PlatformOptions,
  activePlatforms: SocialPlatform[]
): PublishTargetInput[] {
  const fields = resolveClipFields(
    { title: defaults.title, caption: defaults.caption, tags: parseTags(defaults.tags) },
    draft.overrides
  )
  const targets: PublishTargetInput[] = []
  if (activePlatforms.includes('youtube') && options.youtube.enabled) {
    targets.push({
      platform: 'youtube',
      enabled: true,
      title: fields.title,
      caption: fields.caption,
      privacy: options.youtube.privacy as PublishTargetInput['privacy'],
      tags: fields.tags,
      madeForKids: options.youtube.madeForKids
    })
  }
  if (activePlatforms.includes('tiktok') && options.tiktok.enabled) {
    targets.push({
      platform: 'tiktok',
      enabled: true,
      title: '',
      caption: fields.caption,
      privacy: options.tiktok.privacy as PublishTargetInput['privacy'],
      disableComments: !options.tiktok.comments,
      disableDuet: !options.tiktok.duet,
      disableStitch: !options.tiktok.stitch,
      coverTimeMs: Math.max(0, Math.round(options.tiktok.coverSec * 1000))
    })
  }
  if (activePlatforms.includes('instagram') && options.instagram.enabled) {
    targets.push({
      platform: 'instagram',
      enabled: true,
      title: '',
      caption: fields.caption,
      privacy: 'public',
      shareToFeed: options.instagram.shareToFeed,
      videoUrl: options.instagram.ownUrl ? options.instagram.videoUrl.trim() : undefined
    })
  }
  return targets
}

/** Rough wall-clock estimate for the review bar (mirrors core/publish/batch). */
export function estimateSeconds(uploads: number, clips: number): number {
  const perPlatformGap = 25 // average of YouTube 20 s / TikTok+Instagram 60 s
  return clips * 45 + uploads * 45 + Math.max(0, clips - 1) * perPlatformGap
}

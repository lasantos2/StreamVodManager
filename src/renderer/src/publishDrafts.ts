/** Draft clips for the multi-clip publish composer. Pure helpers, no React. */
import type { ClipSpec, Marker, PublishTargetInput, SocialPlatform, Vod } from '@shared/types'
import { defaultClipWindow } from './format'
import { parseTags } from '@core/publish/plans.mts'
import { resolveClipFields } from '@core/publish/batch.mts'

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
  /** Present for marker clips (exported on publish). */
  clipSpec?: ClipSpec
  /** Present for clips that already exist as files. */
  filePath?: string
  startSec: number
  endSec: number
  durationSec: number
  selected: boolean
  expanded: boolean
  overrides: ClipOverrides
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

export function labelForMarker(marker: Marker, index: number): string {
  const description = marker.description?.trim()
  return `${formatHms(marker.positionSec)} — ${description || `Marker ${index + 1}`}`
}

function formatHms(seconds: number): string {
  const secs = Math.max(0, Math.floor(seconds))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

/** One draft per marker of the selected broadcast (all selected to start with). */
export function draftsFromMarkers(
  markers: Marker[],
  vod: Vod | undefined,
  leadSec: number,
  tailSec: number
): ClipDraft[] {
  const duration = vod?.durationSec ?? 0
  return markers.map((marker, index) => {
    const window = defaultClipWindow(marker.positionSec, leadSec, tailSec, duration)
    return {
      key: marker.id,
      markerId: marker.id,
      vodId: vod?.id,
      label: labelForMarker(marker, index),
      clipSpec: {
        markerId: marker.id,
        vodId: vod?.id ?? '',
        title: marker.description?.trim() || `marker ${formatHms(marker.positionSec)}`,
        startSec: window.startSec,
        endSec: window.endSec
      },
      startSec: window.startSec,
      endSec: window.endSec,
      durationSec: Math.max(1, window.endSec - window.startSec),
      selected: true,
      expanded: false,
      overrides: {}
    }
  })
}

export function draftFromFile(filePath: string, check: { durationSec: number; width: number; height: number }): ClipDraft {
  const fileName = filePath.split(/[\\/]/).pop() ?? filePath
  return {
    key: filePath,
    label: fileName,
    filePath,
    startSec: 0,
    endSec: Math.round(check.durationSec) || 1,
    durationSec: Math.max(1, Math.round(check.durationSec) || 1),
    selected: true,
    expanded: false,
    overrides: {}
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

/** Defaults + this clip's overrides, per platform, for the enabled platforms. */
/**
 * Targets for one clip: only the platforms that are both switched on **and
 * connected**. A user who set up nothing but YouTube gets a YouTube-only batch.
 */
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
export function estimateSeconds(clips: ClipDraft[], jobsPerClip: number): number {
  const perPlatformGap = 25 // average of YouTube 20 s / TikTok+Instagram 60 s
  return clips.length * 45 + clips.length * jobsPerClip * 45 + Math.max(0, clips.length - 1) * perPlatformGap
}

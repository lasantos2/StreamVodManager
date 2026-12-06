/**
 * Clip-level publishing logic: which uploads a clip produces (9:16 short, full
 * landscape video, or both), the form for a clip window, and the bulk naming
 * templates. Pure so `scripts/e2e-batch.mts` can test it.
 */
import type { ClipFormat, ClipFormatChoice, SocialPlatform } from '../../shared/types.ts'

/** The variants a clip asks for, in upload order. */
export function formatsOf(choice: ClipFormatChoice): ClipFormat[] {
  return choice === 'both' ? ['shorts', 'full'] : [choice]
}

export interface PlannedUpload {
  format: ClipFormat
  platform: SocialPlatform
}

/**
 * The uploads for one clip: every format × every selected platform, minus the
 * combinations the platform cannot accept. Instagram's API only publishes 9:16
 * Reels, so the full (landscape) variant never goes there.
 */
export function planUploads(choice: ClipFormatChoice, platforms: SocialPlatform[]): PlannedUpload[] {
  const uploads: PlannedUpload[] = []
  for (const format of formatsOf(choice)) {
    for (const platform of platforms) {
      if (format === 'full' && platform === 'instagram') continue
      uploads.push({ format, platform })
    }
  }
  return uploads
}

/** Blocking problems for a clip + the platforms of the batch. */
export function clipFormatIssues(choice: ClipFormatChoice, platforms: SocialPlatform[]): string[] {
  if (choice === 'full' && platforms.includes('instagram')) {
    return [
      'Instagram only publishes 9:16 shorts — set this clip to Shorts or Both, or switch Instagram off for the batch.'
    ]
  }
  return []
}

/** `m:ss`, or `h:mm:ss` from an hour onwards. */
export function formatTimecode(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0))
  const pad = (value: number): string => String(value).padStart(2, '0')
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

export interface NameTemplateValues {
  /** 1-based position inside the selection. */
  n: number
  /** Marker timecode, already formatted. */
  time: string
  /** Marker description (may be empty). */
  desc: string
}

/** `Base #{n} — {time}` → `Base #3 — 12:50`. Unknown tokens are left alone. */
export function applyNameTemplate(template: string, values: NameTemplateValues): string {
  const text = (template ?? '').replace(/\{(n|time|desc)\}/g, (_whole, key: string) => {
    if (key === 'n') return String(values.n)
    if (key === 'time') return values.time
    return values.desc
  })
  return text.replace(/[ \t]{2,}/g, ' ').trim()
}

/**
 * Keeps a hand-edited window inside the VOD and at least five seconds long.
 * Returns whole seconds so the clip queue and the UI agree.
 */
export function normaliseClipWindow(
  startSec: number,
  endSec: number,
  durationSec = 0
): { startSec: number; endSec: number } {
  const max = durationSec > 0 ? Math.floor(durationSec) : 0
  let start = Math.max(0, Math.round(Number(startSec) || 0))
  let end = Math.round(Number(endSec) || 0)
  if (max > 0) {
    start = Math.min(start, Math.max(0, max - 1))
    end = Math.min(end, max)
  }
  if (end <= start) end = start + 1
  if (end - start < 5) {
    end = start + 5
    if (max > 0 && end > max) {
      end = max
      start = Math.max(0, end - 5)
    }
  }
  return { startSec: start, endSec: Math.max(start + 1, end) }
}

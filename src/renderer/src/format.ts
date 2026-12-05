/** Small formatting helpers shared by the UI. */

/** Default clip window around a marker: by default the 30 s *before* it. */
export function defaultClipWindow(
  markerSec: number,
  leadSec: number,
  tailSec: number,
  vodDurationSec = 0
): { startSec: number; endSec: number } {
  const max = vodDurationSec > 0 ? vodDurationSec : 0
  const start = Math.max(0, markerSec - Math.max(0, leadSec))
  let end = Math.max(start + 5, markerSec + Math.max(0, tailSec))
  if (max > 0) {
    if (start > max - 2) return { startSec: Math.max(0, max - 10), endSec: max }
    end = Math.min(max, end)
  }
  return { startSec: Math.round(start), endSec: Math.round(end) }
}

export function pad2(value: number): string {
  return String(Math.floor(Math.abs(value))).padStart(2, '0')
}

/** 3725 -> "1:02:05", 125 -> "2:05" */
export function timecode(totalSeconds: number, forceHours = false): string {
  const secs = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  if (h > 0 || forceHours) return `${h}:${pad2(m)}:${pad2(s)}`
  return `${m}:${pad2(s)}`
}

/** Parses "83", "1:23", "1:02:03", "1h2m3s" into seconds, or null. */
export function parseTimecode(input: string): number | null {
  const text = input.trim().toLowerCase()
  if (!text) return null
  const hms = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(text)
  if (hms) {
    const [, a, b, c] = hms
    const first = Number(a)
    const second = Number(b)
    const third = c === undefined ? null : Number(c)
    if (third === null) return first * 60 + second
    return first * 3600 + second * 60 + third
  }
  const plain = /^(\d+(?:\.\d+)?)$/.exec(text)
  if (plain) return Number(plain[1])
  return null
}

/** 12852 -> "3h 34m" */
export function duration(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  if (h > 0) return `${h}h ${pad2(m)}m`
  if (m > 0) return `${m}m ${pad2(s)}s`
  return `${s}s`
}

export function shortDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.round(totalSeconds))
  if (secs < 60) return `${secs}s`
  const m = Math.floor(secs / 60)
  const s = secs % 60
  return s ? `${m}m ${s}s` : `${m}m`
}

export function dateShort(iso: string | null | undefined): string {
  if (!iso) return 'unknown date'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'unknown date'
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const diff = Date.now() - then
  const minutes = Math.round(diff / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days}d ago`
  return dateShort(iso)
}

export function bytes(size: number): string {
  if (!size) return ''
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function plural(count: number, word: string, pluralWord = `${word}s`): string {
  return `${count} ${count === 1 ? word : pluralWord}`
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

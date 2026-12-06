/** Metadata for archiving a whole broadcast on YouTube. Pure, unit-tested. */
import type { ArchiveDefaults, Vod } from '../shared/types.ts'

export function formatDuration(seconds: number): string {
  const secs = Math.max(0, Math.floor(Number(seconds) || 0))
  const pad = (value: number): string => String(value).padStart(2, '0')
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  if (h > 0) return `${h}h ${pad(m)}m`
  if (m > 0) return `${m}m ${pad(s)}s`
  return `${s}s`
}

function dateOnly(iso: string | undefined | null): string {
  if (!iso) return 'unknown date'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'unknown date'
  return date.toISOString().slice(0, 10)
}

function clamp(text: string, max: number): string {
  const value = (text ?? '').trim()
  return value.length <= max ? value : value.slice(0, max).trimEnd()
}

/**
 * Title = stream title + date (YouTube allows 100 chars), description with the
 * channel, stream date, duration and the original Twitch link, and tags that
 * include the channel so the archive is findable.
 */
export function archiveDefaults(vod: Vod, tagDefaults: string[] = []): ArchiveDefaults {
  const date = dateOnly(vod.createdAt)
  const channel = vod.userName || vod.userLogin || 'unknown channel'
  const title = clamp(`${vod.title} — ${date}`, 100)

  const lines = [
    `Preserved from Twitch.`,
    `Channel: ${channel}`,
    `Streamed: ${date}${vod.durationSec ? ` (${formatDuration(vod.durationSec)})` : ''}`,
    `Original broadcast: ${vod.url || `https://www.twitch.tv/videos/${vod.id}`}`
  ]

  const tags = [...new Set([...tagDefaults, 'stream', 'vod', vod.userLogin].map((tag) => tag.trim()).filter(Boolean))]
    .map((tag) => tag.replace(/^#+/, ''))
    .slice(0, 15)

  return { title, description: lines.join('\n'), tags }
}

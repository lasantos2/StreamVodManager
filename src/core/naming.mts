/** Filename building for exported clips. Electron-free. */
import { access, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

export interface NameContext {
  channel: string
  /** YYYY-MM-DD of the stream. */
  date: string
  vodid: string
  /** Marker number inside the VOD, or a manual marker's timestamp. */
  marker: string
  desc: string
  title: string
  /** Clip start as HH-MM-SS. */
  start: string
}

export const DEFAULT_TEMPLATE = '{channel}_{date}_{start}_{desc}'

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** Strips characters Windows refuses and keeps paths short. */
export function sanitizeFileName(input: string, maxLength = 120): string {
  let name = input
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/, '')
    .trim()
  if (RESERVED.test(name)) name = `_${name}`
  if (name.length > maxLength) name = name.slice(0, maxLength).trim()
  return name || 'clip'
}

export function pad2(value: number): string {
  return String(Math.floor(value)).padStart(2, '0')
}

/** Seconds -> HH-MM-SS (safe inside a filename). */
export function timecodeName(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  return `${pad2(h)}-${pad2(m)}-${pad2(s)}`
}

export function timecode(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`
}

export function buildFileName(template: string, ctx: NameContext): string {
  const values: Record<string, string> = {
    channel: ctx.channel,
    date: ctx.date,
    vodid: ctx.vodid,
    marker: ctx.marker,
    desc: ctx.desc,
    title: ctx.title,
    start: ctx.start
  }
  const substituted = (template || DEFAULT_TEMPLATE).replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole)
  return sanitizeFileName(substituted)
}

/** Returns a path that does not exist yet, appending _2, _3… when needed. */
export async function uniquePath(dir: string, base: string, ext = 'mp4'): Promise<string> {
  await mkdir(dir, { recursive: true })
  for (let i = 1; i < 500; i += 1) {
    const candidate = join(dir, `${base}${i === 1 ? '' : `_${i}`}.${ext}`)
    try {
      await access(candidate)
    } catch {
      return candidate
    }
  }
  return join(dir, `${base}_${Date.now()}.${ext}`)
}

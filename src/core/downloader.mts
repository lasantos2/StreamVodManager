/**
 * yt-dlp wrapper: downloads only the slice of a VOD that a clip needs.
 * Electron-free so it can be exercised by `scripts/e2e-cut.mts`.
 */
import { spawn } from 'node:child_process'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Quality } from '../shared/types.ts'

/** Extra seconds pulled either side of a clip so the exact trim has footage to cut into. */
export const PAD_BEFORE_SEC = 10
export const PAD_AFTER_SEC = 5

export interface DownloadProgress {
  /** 0..100 of the yt-dlp download */
  percent: number
  line: string
}

export interface SegmentRequest {
  vodUrl: string
  startSec: number
  endSec: number
  outDir: string
  quality: Quality
  ytDlpPath: string
  /** Folder containing ffmpeg/ffprobe; needed because Twitch VODs are HLS. */
  ffmpegDir?: string | null
  cookiesFile?: string
  onProgress?: (p: DownloadProgress) => void
  signal?: AbortSignal
}

export interface SegmentResult {
  filePath: string
  /** Time, in seconds of the VOD, that corresponds to 0s in `filePath`. */
  paddedStartSec: number
  requestedDurationSec: number
}

export function formatSelector(quality: Quality): string {
  switch (quality) {
    case '1080':
      return 'best[height<=1080]/best'
    case '720':
      return 'best[height<=720]/best'
    default:
      return 'best'
  }
}

export function buildArgs(req: SegmentRequest, paddedStart: number, paddedEnd: number): string[] {
  const args = [
    '--no-playlist',
    '--newline',
    '--no-warnings',
    '--no-mtime',
    '--socket-timeout',
    '30',
    '--retries',
    '3',
    '--fragment-retries',
    '5',
    '--concurrent-fragments',
    '4',
    '-f',
    formatSelector(req.quality)
  ]
  if (req.ffmpegDir) args.push('--ffmpeg-location', req.ffmpegDir)
  if (req.cookiesFile) args.push('--cookies', req.cookiesFile)
  // The leading '*' forces keyframes at the cut points, so the file really starts
  // at paddedStart and the later exact trim can trust its offsets.
  args.push('--download-sections', `*${paddedStart.toFixed(3)}-${paddedEnd.toFixed(3)}`)
  args.push('-o', join(req.outDir, 'source.%(ext)s'))
  args.push(req.vodUrl)
  return args
}

function runProcess(
  file: string,
  args: string[],
  onLine: (line: string, stream: 'stdout' | 'stderr') => void,
  signal?: AbortSignal
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true })
    let killed = false

    const onAbort = (): void => {
      killed = true
      try {
        child.kill()
      } catch {
        /* already gone */
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const pump = (stream: NodeJS.ReadableStream | null, name: 'stdout' | 'stderr'): void => {
      if (!stream) return
      let buffer = ''
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => {
        buffer += chunk
        const parts = buffer.split(/\r?\n/)
        buffer = parts.pop() ?? ''
        for (const line of parts) {
          if (line.trim()) onLine(line, name)
        }
      })
      stream.on('end', () => {
        if (buffer.trim()) onLine(buffer, name)
      })
    }
    pump(child.stdout, 'stdout')
    pump(child.stderr, 'stderr')

    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort)
      reject(err)
    })
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (killed || signal?.aborted) {
        reject(new Error('Cancelled'))
        return
      }
      resolve(code ?? -1)
    })
  })
}

async function findOutput(outDir: string): Promise<string | null> {
  const entries = await readdir(outDir).catch(() => [] as string[])
  const candidates = entries.filter((name) => name.startsWith('source.') && !name.endsWith('.part'))
  if (candidates.length === 0) return null
  // Prefer a real container over leftover subtitle/thumbnail side files.
  const video = candidates.find((name) => /\.(mp4|mkv|mov|webm|ts|flv)$/i.test(name))
  return join(outDir, video ?? candidates[0]!)
}

/**
 * Downloads `[startSec, endSec]` of `vodUrl` into `outDir`.
 * Returns the local file plus the VOD timestamp that maps to its first frame.
 */
export async function downloadSegment(req: SegmentRequest): Promise<SegmentResult> {
  await rm(req.outDir, { recursive: true, force: true })
  await mkdir(req.outDir, { recursive: true })

  const paddedStart = Math.max(0, Math.floor(req.startSec) - PAD_BEFORE_SEC)
  const paddedEnd = Math.ceil(req.endSec) + PAD_AFTER_SEC
  const args = buildArgs(req, paddedStart, paddedEnd)

  let lastPercent = 0
  let lastError = ''
  const code = await runProcess(
    req.ytDlpPath,
    args,
    (line, stream) => {
      const match = line.match(/(\d{1,3}(?:\.\d+)?)%/)
      if (match) {
        const value = Math.min(100, Number(match[1]))
        if (value >= lastPercent) {
          lastPercent = value
          req.onProgress?.({ percent: value, line })
        }
        return
      }
      if (/^\[download\].*(Destination|has already)/.test(line)) {
        req.onProgress?.({ percent: 0, line })
      }
      if (stream === 'stderr' || /^ERROR:/i.test(line)) lastError = line
    },
    req.signal
  )

  if (code !== 0) {
    const detail = lastError || `yt-dlp exited with code ${code}`
    throw new Error(cleanYtDlpError(detail))
  }

  const filePath = await findOutput(req.outDir)
  if (!filePath) throw new Error('yt-dlp finished but produced no file in the work folder')

  req.onProgress?.({ percent: 100, line: 'download complete' })
  return {
    filePath,
    paddedStartSec: paddedStart,
    requestedDurationSec: paddedEnd - paddedStart
  }
}

/** Turns yt-dlp's noisy errors into something a streamer can act on. */
export function cleanYtDlpError(message: string): string {
  const text = message.replace(/^ERROR:\s*/i, '').replace(/\s+/g, ' ').trim()
  if (/private|subscriber|sub-only|login|authentication|sign in/i.test(text)) {
    return `${text} — this VOD may be subscriber-only, private or deleted. Try setting a cookies file in Settings.`
  }
  if (/not available|unavailable|removed|404/i.test(text)) {
    return `${text} — the VOD no longer exists on Twitch (past broadcasts expire after 14–60 days).`
  }
  if (/ffmpeg/i.test(text)) {
    return `${text} — check that ffmpeg was downloaded (Settings → Tools).`
  }
  return text
}

export function ffmpegDirOf(ffmpegPath: string | null | undefined): string | null {
  if (!ffmpegPath) return null
  return dirname(ffmpegPath)
}

export interface VodInfo {
  id: string
  title: string
  channel: string
  durationSec: number
  /** ISO timestamp, if the source provided one. */
  createdAt: string | null
  thumbnailUrl: string
  webpageUrl: string
}

/**
 * Reads VOD metadata with yt-dlp. Works without a Twitch login, which is what
 * makes "add a VOD by URL" usable for any public VOD.
 */
export async function fetchVodInfo(opts: {
  ytDlpPath: string
  url: string
  cookiesFile?: string
}): Promise<VodInfo> {
  const args = ['--no-playlist', '--no-warnings', '--skip-download', '--dump-single-json']
  if (opts.cookiesFile) args.push('--cookies', opts.cookiesFile)
  args.push(opts.url)

  let out = ''
  let err = ''
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(opts.ytDlpPath, args, { windowsHide: true })
    child.stdout?.setEncoding('utf8').on('data', (c: string) => (out += c))
    child.stderr?.setEncoding('utf8').on('data', (c: string) => {
      err += c
      if (err.length > 8000) err = err.slice(-8000)
    })
    child.on('error', reject)
    child.on('close', (code) => resolve(code ?? -1))
  })
  if (code !== 0) throw new Error(cleanYtDlpError(err.trim() || `yt-dlp exited with code ${code}`))

  const json = JSON.parse(out.trim().split(/\r?\n/).pop() ?? '{}') as {
    id?: string
    title?: string
    duration?: number
    uploader?: string
    uploader_id?: string
    timestamp?: number
    release_timestamp?: number
    webpage_url?: string
    thumbnails?: Array<{ url?: string }>
  }
  const timestamp = json.timestamp ?? json.release_timestamp
  return {
    id: json.id ?? '',
    title: json.title ?? 'Untitled VOD',
    channel: json.uploader_id ?? json.uploader ?? '',
    durationSec: Math.round(json.duration ?? 0),
    createdAt: timestamp ? new Date(timestamp * 1000).toISOString() : null,
    thumbnailUrl: json.thumbnails?.at(-1)?.url ?? '',
    webpageUrl: json.webpage_url ?? opts.url
  }
}

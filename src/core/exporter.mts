/**
 * ffmpeg wrapper: probes media, trims a clip and renders the 9:16 version.
 * Electron-free so `scripts/e2e-cut.mts` can run the whole pipeline headlessly.
 */
import { spawn } from 'node:child_process'
import type { MediaInfo, VerticalMode } from '../shared/types.ts'

export const SHORTS_W = 1080
export const SHORTS_H = 1920

/** Video rectangle inside the frame; equals the full frame when there are no bars. */
export interface CropRect {
  w: number
  h: number
  x: number
  y: number
}

export interface SourceAnalysis {
  width: number
  height: number
  /** Content rectangle found by cropdetect (black bars removed). */
  crop: CropRect
  /** Content width / height. */
  contentAspect: number
  /**
   * True when the VOD already carries a vertical (portrait) feed — either the
   * whole frame is portrait, or a centred portrait picture sits inside a
   * landscape frame (pillarboxed). In that case the 9:16 render uses that feed
   * instead of reframing the landscape picture.
   */
  nativeVertical: boolean
  /** Where the vertical picture came from, for messaging. */
  reason: 'portrait-frame' | 'pillarboxed-feed' | 'none'
}

export interface CutRequest {
  inputPath: string
  outputPath: string
  /** Start of the clip inside `inputPath` (seconds). */
  localStartSec: number
  /** Length of the clip (seconds). */
  durationSec: number
  vertical: boolean
  verticalMode: VerticalMode
  /** When set with `vertical`, render this rectangle as-is (the native vertical feed). */
  nativeCrop?: CropRect
  /** false = stream copy trim (fast, keyframe aligned). */
  exact: boolean
  ffmpegPath: string
  /** Explicit ffprobe; defaults to the one sitting next to ffmpeg. */
  ffprobePath?: string
  onProgress?: (percent: number) => void
  signal?: AbortSignal
}

/** Scales a rect to exactly 1080×1920, cropping only the sub-pixel overshoot. */
export function nativeVerticalFilter(rect: CropRect): string {
  return (
    `[0:v]crop=${rect.w}:${rect.h}:${rect.x}:${rect.y},` +
    `scale=${SHORTS_W}:${SHORTS_H}:force_original_aspect_ratio=increase,` +
    `crop=${SHORTS_W}:${SHORTS_H},setsar=1,format=yuv420p[v]`
  )
}

export function verticalFilter(mode: VerticalMode): string {
  const size = `${SHORTS_W}:${SHORTS_H}`
  if (mode === 'blur') {
    return [
      `[0:v]split=2[bg][fg]`,
      `[bg]scale=${size}:force_original_aspect_ratio=increase,crop=${SHORTS_W}:${SHORTS_H},gblur=sigma=25[b]`,
      `[fg]scale=${size}:force_original_aspect_ratio=decrease[f]`,
      `[b][f]overlay=(W-w)/2:(H-h)/2:shortest=1,format=yuv420p[v]`
    ].join(';')
  }
  const y = mode === 'top' ? '0' : '(ih-out_h)/2'
  return `[0:v]crop=w=floor(ih*9/16/2)*2:h=ih:x=(iw-out_w)/2:y=${y},scale=${size},setsar=1,format=yuv420p[v]`
}

/** Shared encoder settings: fast enough for 45–90s clips, good enough to publish. */
function encoderArgs(): string[] {
  return [
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ac',
    '2',
    '-movflags',
    '+faststart'
  ]
}

export function buildCutArgs(req: Omit<CutRequest, 'signal' | 'onProgress'>): string[] {
  const ss = Math.max(0, req.localStartSec).toFixed(3)
  const dur = Math.max(0.2, req.durationSec).toFixed(3)
  const base = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', ss, '-i', req.inputPath, '-t', dur]

  if (!req.vertical && !req.exact) {
    // Fast path: cut on keyframes without re-encoding.
    return [...base, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', req.outputPath]
  }

  const args = [...base]
  if (req.vertical) {
    const filter = req.nativeCrop ? nativeVerticalFilter(req.nativeCrop) : verticalFilter(req.verticalMode)
    args.push('-filter_complex', filter, '-map', '[v]', '-map', '0:a:0?')
  } else {
    args.push('-map', '0:v:0', '-map', '0:a:0?')
  }
  args.push(...encoderArgs(), '-progress', 'pipe:1', '-nostats', req.outputPath)
  return args
}

function spawnWithProgress(
  file: string,
  args: string[],
  totalDurationSec: number,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true })
    let stderr = ''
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

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      const match = /out_time_us=(\d+)/.exec(chunk)
      if (match && totalDurationSec > 0) {
        const percent = Math.min(99, (Number(match[1]) / 1_000_000 / totalDurationSec) * 100)
        if (percent >= 0) onProgress?.(percent)
      }
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
      if (stderr.length > 20_000) stderr = stderr.slice(-20_000)
    })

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
      if (code !== 0) {
        reject(new Error(`ffmpeg failed (${code}): ${stderr.trim().split(/\r?\n/).slice(-3).join(' | ')}`))
        return
      }
      onProgress?.(100)
      resolve(code)
    })
  })
}

interface RawProbe {
  format?: { duration?: string }
  streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; duration?: string }>
}

export async function probeMedia(ffprobePath: string, file: string): Promise<MediaInfo> {
  const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]
  const raw = await new Promise<string>((resolve, reject) => {
    const child = spawn(ffprobePath, args, { windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c))
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`ffprobe failed (${code}): ${err.trim()}`))))
  })
  const parsed = JSON.parse(raw) as RawProbe
  const streams = parsed.streams ?? []
  const video = streams.find((s) => s.codec_type === 'video')
  const audio = streams.find((s) => s.codec_type === 'audio')
  return {
    durationSec: Number(parsed.format?.duration ?? video?.duration ?? 0) || 0,
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    videoCodec: video?.codec_name ?? '',
    audioCodec: audio?.codec_name ?? ''
  }
}

/** Trims (and optionally reframes) a downloaded range into the final clip. */
export async function cutClip(req: CutRequest): Promise<MediaInfo> {
  const args = buildCutArgs(req)
  await spawnWithProgress(req.ffmpegPath, args, req.durationSec, req.onProgress, req.signal)
  try {
    return await probeMedia(req.ffprobePath ?? probeBinaryFor(req.ffmpegPath), req.outputPath)
  } catch {
    // The clip exists; missing ffprobe should not fail the job.
    return { durationSec: 0, width: 0, height: 0, videoCodec: '', audioCodec: '' }
  }
}

/** Runs cropdetect over a short sample and returns the widest content box seen. */
async function detectCrop(opts: { ffmpegPath: string; file: string; atSec?: number; sampleSec?: number }): Promise<CropRect | null> {
  const sample = Math.max(2, Math.min(12, opts.sampleSec ?? 8))
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'info',
    '-ss',
    Math.max(0, opts.atSec ?? 0).toFixed(2),
    '-t',
    sample.toFixed(2),
    '-i',
    opts.file,
    '-an',
    '-vf',
    'cropdetect=limit=32:round=2',
    '-f',
    'null',
    '-'
  ]
  const stderr = await new Promise<string>((resolve, reject) => {
    const child = spawn(opts.ffmpegPath, args, { windowsHide: true })
    let err = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      err += chunk
      if (err.length > 200_000) err = err.slice(-200_000)
    })
    child.on('error', reject)
    child.on('close', () => resolve(err))
  })

  let best: CropRect | null = null
  for (const match of stderr.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)) {
    const rect: CropRect = { w: Number(match[1]), h: Number(match[2]), x: Number(match[3]), y: Number(match[4]) }
    if (rect.w > 0 && rect.h > 0 && (!best || rect.w * rect.h > best.w * best.h)) best = rect
  }
  return best
}

/**
 * Looks for a vertical picture in the downloaded range: either the frame is
 * already portrait, or a centred portrait feed sits inside a landscape frame
 * (black bars on the sides). Sampling a few seconds with cropdetect is enough.
 */
export async function analyzeSource(opts: {
  ffmpegPath: string
  file: string
  atSec?: number
  sampleSec?: number
  ffprobePath?: string
}): Promise<SourceAnalysis> {
  const info = await probeMedia(opts.ffprobePath ?? probeBinaryFor(opts.ffmpegPath), opts.file)
  const width = info.width
  const height = info.height
  const full: CropRect = { w: width, h: height, x: 0, y: 0 }
  const base: SourceAnalysis = {
    width,
    height,
    crop: full,
    contentAspect: height > 0 ? width / height : 0,
    nativeVertical: false,
    reason: 'none'
  }
  if (!width || !height) return base

  // A portrait frame is the vertical feed already.
  if (height > width) return { ...base, nativeVertical: true, reason: 'portrait-frame' }

  let detected: CropRect | null = null
  try {
    detected = await detectCrop(opts)
  } catch {
    return base
  }
  if (!detected) return base

  const coversFrame = detected.w >= width * 0.97 && detected.h >= height * 0.97
  const crop = coversFrame ? full : detected
  const contentAspect = crop.h > 0 ? crop.w / crop.h : base.contentAspect
  const centred = Math.abs(crop.x - (width - crop.w) / 2) <= Math.max(4, width * 0.02)
  const fullHeight = crop.h >= height * 0.94
  const portraitish = contentAspect >= 0.5 && contentAspect <= 0.64 // between 8:16 and 10.2:16
  const hasSideBars = crop.w <= width * 0.85

  if (centred && fullHeight && portraitish && hasSideBars) {
    return { width, height, crop, contentAspect, nativeVertical: true, reason: 'pillarboxed-feed' }
  }
  return base
}

/** Writes a single frame to a PNG — used by the smoke test to eyeball framing. */
export async function grabFrame(ffmpegPath: string, file: string, atSec: number, outPath: string): Promise<void> {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', atSec.toFixed(3), '-i', file, '-frames:v', '1', outPath]
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true })
    let err = ''
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg frame grab failed: ${err.trim()}`))))
  })
}

export function probeBinaryFor(ffmpegPath: string): string {
  return ffmpegPath.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1')
}

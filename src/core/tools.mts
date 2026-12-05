/**
 * Locating, probing and bootstrapping the external binaries the app needs
 * (yt-dlp + ffmpeg/ffprobe). Electron-free on purpose: `scripts/e2e-cut.mts`
 * imports this module directly with Node.
 */
import { execFile } from 'node:child_process'
import { constants, createWriteStream, existsSync, statSync } from 'node:fs'
import { access, chmod, copyFile, mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'

/** Tried in order. GitHub first: gyan.dev is frequently slow or serves broken archives. */
export const FFMPEG_MIRRORS = [
  'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip',
  'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
]

const isWin = process.platform === 'win32'
const exe = (name: string): string => (isWin ? `${name}.exe` : name)

export interface ToolPaths {
  binDir: string | null
  ytDlp: string | null
  ffmpeg: string | null
  ffprobe: string | null
}

export interface InstallProgress {
  stage: 'yt-dlp' | 'ffmpeg' | 'extract'
  percent: number | null
  receivedBytes?: number
  totalBytes?: number
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

/** Looks for an executable next to a known file, or on PATH. */
export function findOnPath(fileName: string): string | null {
  const dirs = (process.env.PATH ?? '').split(isWin ? ';' : ':')
  for (const dir of dirs) {
    if (!dir) continue
    const full = join(dir.replace(/^"|"$/g, ''), fileName)
    try {
      if (existsSync(full) && statSync(full).isFile()) return full
    } catch {
      /* ignore unreadable PATH entries */
    }
  }
  return null
}

/**
 * Resolves the binaries in priority order: explicit setting -> app bundle bin dir -> PATH.
 */
export async function resolveToolPaths(opts: {
  binDir?: string | null
  ytDlpPath?: string
  ffmpegPath?: string
}): Promise<ToolPaths> {
  const binDir = opts.binDir ?? null
  const fromBin = async (name: string): Promise<string | null> => {
    if (!binDir) return null
    const candidate = join(binDir, exe(name))
    return (await exists(candidate)) ? candidate : null
  }

  let ytDlp: string | null = null
  let ffmpeg: string | null = null
  let ffprobe: string | null = null

  if (opts.ffmpegPath && (await exists(opts.ffmpegPath))) {
    ffmpeg = opts.ffmpegPath
    const sibling = join(dirname(opts.ffmpegPath), exe('ffprobe'))
    ffprobe = (await exists(sibling)) ? sibling : findOnPath(exe('ffprobe'))
  }
  if (!ffmpeg) ffmpeg = (await fromBin('ffmpeg')) ?? findOnPath(exe('ffmpeg'))
  if (!ffprobe) ffprobe = (await fromBin('ffprobe')) ?? findOnPath(exe('ffprobe'))

  if (opts.ytDlpPath && (await exists(opts.ytDlpPath))) {
    ytDlp = opts.ytDlpPath
  }
  if (!ytDlp) ytDlp = (await fromBin('yt-dlp')) ?? findOnPath(exe('yt-dlp'))

  return { binDir, ytDlp, ffmpeg, ffprobe }
}

function run(file: string, args: string[], timeoutMs = 30_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(Object.assign(err, { stdout, stderr }))
        return
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

/** Returns yt-dlp's version, or null if the binary does not run. */
export async function ytDlpVersion(file: string): Promise<string | null> {
  try {
    const { stdout } = await run(file, ['--version'], 20_000)
    return stdout.trim().split(/\r?\n/)[0] ?? null
  } catch {
    return null
  }
}

/** Returns ffmpeg's version string, or null if the binary does not run. */
export async function ffmpegVersion(file: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await run(file, ['-hide_banner', '-version'], 20_000)
    const text = stdout || stderr
    const match = text.match(/ffmpeg version (\S+)/i)
    return match ? match[1] : text.split(/\r?\n/)[0] || null
  } catch {
    return null
  }
}

async function downloadTo(
  url: string,
  dest: string,
  onProgress?: (p: InstallProgress) => void,
  stage: InstallProgress['stage'] = 'yt-dlp'
): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status} ${res.statusText}) for ${url}`)
  const total = Number(res.headers.get('content-length') ?? 0) || undefined
  let received = 0
  let last = 0

  // Count bytes inside the pipeline: attaching a 'data' listener would put the
  // stream in flowing mode and silently eat the first chunks.
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      const now = Date.now()
      if (now - last > 150) {
        last = now
        onProgress?.({
          stage,
          percent: total ? Math.min(100, (received / total) * 100) : null,
          receivedBytes: received,
          totalBytes: total
        })
      }
      callback(null, chunk)
    }
  })

  const body = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>)
  await mkdir(dirname(dest), { recursive: true })
  await pipeline(body, counter, createWriteStream(dest))
  if (total && received !== total) {
    throw new Error(`Download of ${url} was truncated (${received} of ${total} bytes)`)
  }
  onProgress?.({ stage, percent: 100, receivedBytes: received, totalBytes: total })
}

async function findFileRecursive(root: string, fileName: string, depth = 4): Promise<string | null> {
  if (depth < 0) return null
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) {
      return join(root, entry.name)
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const found = await findFileRecursive(join(root, entry.name), fileName, depth - 1)
      if (found) return found
    }
  }
  return null
}

/** A real zip starts with "PK\x03\x04"; a truncated or HTML error page does not. */
async function looksLikeZip(path: string): Promise<boolean> {
  try {
    const size = await stat(path)
    if (size.size < 1_000_000) return false
    const handle = await open(path, 'r')
    try {
      const buffer = Buffer.alloc(4)
      await handle.read(buffer, 0, 4, 0)
      return buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
}

async function extractZip(zipPath: string, destDir: string): Promise<void> {
  await mkdir(destDir, { recursive: true })
  // bsdtar ships with Windows 10+ and handles .zip files.
  try {
    await run('tar', ['-xf', zipPath, '-C', destDir], 600_000)
    return
  } catch {
    /* fall through to PowerShell */
  }
  await run(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destDir}' -Force`],
    900_000
  )
}

/**
 * Downloads yt-dlp.exe and ffmpeg/ffprobe into `destDir`, verifying that what
 * arrived is a usable archive and that the binaries actually run.
 */
export async function installTools(opts: {
  destDir: string
  tmpDir: string
  onProgress?: (p: InstallProgress) => void
  signal?: AbortSignal
}): Promise<ToolPaths> {
  const { destDir, tmpDir, onProgress } = opts
  await mkdir(destDir, { recursive: true })
  await mkdir(tmpDir, { recursive: true })

  // 1. yt-dlp
  const ytDlpDest = join(destDir, exe('yt-dlp'))
  onProgress?.({ stage: 'yt-dlp', percent: 0 })
  await downloadTo(YTDLP_URL, ytDlpDest, onProgress, 'yt-dlp')
  if (!isWin) await chmod(ytDlpDest, 0o755).catch(() => undefined)
  if (!(await ytDlpVersion(ytDlpDest))) {
    throw new Error('The downloaded yt-dlp does not run on this PC. Try again, or point Settings → Tools at an existing yt-dlp.exe.')
  }

  // 2. ffmpeg — try each mirror until one produces a working binary pair.
  const zipPath = join(tmpDir, 'ffmpeg.zip')
  const unpackDir = join(tmpDir, 'ffmpeg-unpacked')
  let lastError: Error | null = null

  for (const url of FFMPEG_MIRRORS) {
    try {
      onProgress?.({ stage: 'ffmpeg', percent: 0 })
      await rm(zipPath, { force: true })
      await downloadTo(url, zipPath, onProgress, 'ffmpeg')
      if (!(await looksLikeZip(zipPath))) {
        throw new Error(`the download from ${new URL(url).host} was not a valid zip archive`)
      }
      onProgress?.({ stage: 'extract', percent: null })
      await rm(unpackDir, { recursive: true, force: true })
      await extractZip(zipPath, unpackDir)

      for (const name of ['ffmpeg', 'ffprobe']) {
        const found = await findFileRecursive(unpackDir, exe(name))
        if (!found) throw new Error(`Could not find ${exe(name)} inside the archive from ${new URL(url).host}`)
        await copyFile(found, join(destDir, exe(name)))
        if (!isWin) await chmod(join(destDir, exe(name)), 0o755).catch(() => undefined)
      }

      const version = await ffmpegVersion(join(destDir, exe('ffmpeg')))
      if (!version) throw new Error('The downloaded ffmpeg does not run on this PC')
      lastError = null
      break
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err))
      onProgress?.({ stage: 'ffmpeg', percent: null })
    }
  }

  await rm(zipPath, { force: true }).catch(() => undefined)
  await rm(unpackDir, { recursive: true, force: true }).catch(() => undefined)

  if (lastError) throw lastError

  return resolveToolPaths({ binDir: destDir })
}

/** Size of a file, 0 when missing. */
export async function fileSize(path: string): Promise<number> {
  try {
    const st = await stat(path)
    return st.isFile() ? st.size : 0
  } catch {
    return 0
  }
}

export function exeName(name: string): string {
  return exe(name)
}

export function baseName(path: string): string {
  return basename(path)
}

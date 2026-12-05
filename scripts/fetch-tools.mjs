#!/usr/bin/env node
/**
 * Downloads the external tools the app ships with (yt-dlp + ffmpeg) into
 * resources/bin. Run once after cloning: `npm run fetch-tools`.
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installTools, ffmpegVersion, ytDlpVersion } from '../src/core/tools.mts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const destDir = resolve(root, 'resources/bin')
const tmpDir = resolve(root, 'resources/.tmp')

let lastLine = ''
let lastAt = 0
function report(p) {
  const mb = (bytes) => (bytes ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : '')
  const pct = p.percent != null ? `${p.percent.toFixed(1)}%` : '…'
  const line = `[${p.stage}] ${pct} ${mb(p.receivedBytes)}${p.totalBytes ? ` / ${mb(p.totalBytes)}` : ''}`
  const now = Date.now()
  if (line !== lastLine && now - lastAt > 2000) {
    lastLine = line
    lastAt = now
    process.stdout.write(`\r${line.padEnd(60)}`)
  }
}

console.log(`Downloading tools into ${destDir}`)
const paths = await installTools({ destDir, tmpDir, onProgress: report })
process.stdout.write('\n')

const ytv = paths.ytDlp ? await ytDlpVersion(paths.ytDlp) : null
const ffv = paths.ffmpeg ? await ffmpegVersion(paths.ffmpeg) : null
console.log(`yt-dlp : ${paths.ytDlp ?? 'MISSING'} ${ytv ? `(v${ytv})` : ''}`)
console.log(`ffmpeg : ${paths.ffmpeg ?? 'MISSING'} ${ffv ? `(v${ffv})` : ''}`)
console.log(`ffprobe: ${paths.ffprobe ?? 'MISSING'}`)

if (!ytv || !ffv) {
  console.error('\nTool setup failed: one of the binaries does not run.')
  process.exit(1)
}
console.log('\nTools ready.')

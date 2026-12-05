#!/usr/bin/env node
/**
 * Headless end-to-end check of the clip pipeline, no Twitch login needed:
 *   node scripts/e2e-cut.mts [twitch-vod-url]
 *
 * Without a URL it finds a public Twitch VOD to test against. It downloads a
 * 20s slice, cuts a landscape clip, renders a 9:16 shorts version, probes both,
 * checks that a pillarboxed/portrait feed is picked up as a native vertical
 * source, and dumps frames so the framing can be eyeballed.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { downloadSegment } from '../src/core/downloader.mts'
import { analyzeSource, cutClip, grabFrame, probeMedia, probeBinaryFor } from '../src/core/exporter.mts'
import { ffmpegVersion, resolveToolPaths, ytDlpVersion } from '../src/core/tools.mts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const workDir = resolve(root, 'resources/.tmp/e2e')
const outDir = resolve(workDir, 'out')

const CLIP_START = 120
const CLIP_LENGTH = 20

// Twitch's public web client id — only used to find a public VOD to test with.
const TWITCH_GQL = 'https://gql.twitch.tv/gql'
const TWITCH_WEB_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'

async function findPublicVod(): Promise<string> {
  const channels = ['twitch', 'riotgames', 'shroud', 'lirik', 'esl_csgo', 'kaicenat', 'summit1g']
  for (const login of channels) {
    try {
      const res = await fetch(TWITCH_GQL, {
        method: 'POST',
        headers: { 'Client-Id': TWITCH_WEB_CLIENT_ID, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: `query { user(login: "${login}") { videos(first: 5, type: ARCHIVE) { edges { node { id } } } } }`
        })
      })
      if (!res.ok) continue
      const json = (await res.json()) as {
        data?: { user?: { videos?: { edges?: Array<{ node?: { id?: string } }> } } }
      }
      const id = json.data?.user?.videos?.edges?.[0]?.node?.id
      if (id) {
        console.log(`Using public VOD ${id} from channel "${login}"`)
        return `https://www.twitch.tv/videos/${id}`
      }
    } catch (err) {
      console.log(`  lookup for "${login}" failed: ${(err as Error).message}`)
    }
  }
  throw new Error('Could not find a public VOD to test with — pass a VOD URL explicitly.')
}

async function main(): Promise<void> {
  const url = process.argv[2] ?? (await findPublicVod())

  const paths = await resolveToolPaths({ binDir: resolve(root, 'resources/bin') })
  assert.ok(paths.ytDlp, 'yt-dlp missing — run `npm run fetch-tools` first')
  assert.ok(paths.ffmpeg, 'ffmpeg missing — run `npm run fetch-tools` first')
  assert.ok(paths.ffprobe, 'ffprobe missing — run `npm run fetch-tools` first')
  console.log(`yt-dlp ${await ytDlpVersion(paths.ytDlp)}`)
  console.log(`ffmpeg ${await ffmpegVersion(paths.ffmpeg)}`)

  await rm(outDir, { recursive: true, force: true })
  await mkdir(outDir, { recursive: true })

  console.log(`\n1/4 downloading ${CLIP_LENGTH}s at ${url} …`)
  const download = await downloadSegment({
    vodUrl: url,
    startSec: CLIP_START,
    endSec: CLIP_START + CLIP_LENGTH,
    outDir: resolve(workDir, 'src'),
    quality: '720',
    ytDlpPath: paths.ytDlp,
    ffmpegDir: dirname(paths.ffmpeg),
    onProgress: (p) => process.stdout.write(`\r  ${p.percent.toFixed(0)}%`)
  })
  process.stdout.write('\n')
  const sourceInfo = await probeMedia(paths.ffprobe, download.filePath)
  console.log(
    `   got ${download.filePath} (${sourceInfo.durationSec.toFixed(1)}s, ${sourceInfo.width}x${sourceInfo.height})`
  )
  // The pad is 10s before / 5s after, so the file should be ~35s long.
  assert.ok(sourceInfo.durationSec > CLIP_LENGTH, 'downloaded file is shorter than the clip')

  const localStart = CLIP_START - download.paddedStartSec

  console.log('\n2/4 cutting landscape clip …')
  const landscapePath = resolve(outDir, 'clip_landscape.mp4')
  const landscape = await cutClip({
    inputPath: download.filePath,
    outputPath: landscapePath,
    localStartSec: localStart,
    durationSec: CLIP_LENGTH,
    vertical: false,
    verticalMode: 'blur',
    exact: true,
    ffmpegPath: paths.ffmpeg
  })
  console.log(`   ${landscape.width}x${landscape.height} ${landscape.durationSec.toFixed(2)}s ${landscape.videoCodec}`)
  assert.ok(Math.abs(landscape.durationSec - CLIP_LENGTH) < 1, `landscape duration ${landscape.durationSec} is not ~${CLIP_LENGTH}s`)

  console.log('\n3/4 rendering 9:16 shorts version (blurred background) …')
  const verticalPath = resolve(outDir, 'clip_vertical_blur.mp4')
  const vertical = await cutClip({
    inputPath: download.filePath,
    outputPath: verticalPath,
    localStartSec: localStart,
    durationSec: CLIP_LENGTH,
    vertical: true,
    verticalMode: 'blur',
    exact: true,
    ffmpegPath: paths.ffmpeg
  })
  console.log(`   ${vertical.width}x${vertical.height} ${vertical.durationSec.toFixed(2)}s ${vertical.videoCodec}`)
  assert.equal(vertical.width, 1080, 'vertical width should be 1080')
  assert.equal(vertical.height, 1920, 'vertical height should be 1920')
  assert.ok(Math.abs(vertical.durationSec - CLIP_LENGTH) < 1, `vertical duration ${vertical.durationSec} is not ~${CLIP_LENGTH}s`)

  // Crop variant, so both reframes are proven to work.
  const cropPath = resolve(outDir, 'clip_vertical_crop.mp4')
  const crop = await cutClip({
    inputPath: download.filePath,
    outputPath: cropPath,
    localStartSec: localStart,
    durationSec: 4,
    vertical: true,
    verticalMode: 'crop',
    exact: true,
    ffmpegPath: paths.ffmpeg
  })
  assert.equal(crop.width, 1080)
  assert.equal(crop.height, 1920)
  console.log(`   crop   ${crop.width}x${crop.height} ${crop.durationSec.toFixed(2)}s`)

  assert.ok(paths.ffprobe === probeBinaryFor(paths.ffmpeg), 'ffprobe should sit next to ffmpeg')

  console.log('\n4/4 checking vertical-feed detection …')

  // A normal landscape VOD must not be mistaken for a vertical feed.
  const landscapeAnalysis = await analyzeSource({ ffmpegPath: paths.ffmpeg, file: download.filePath, atSec: 5, sampleSec: 5 })
  assert.equal(landscapeAnalysis.nativeVertical, false, 'a landscape VOD must not be detected as vertical')
  console.log(`   landscape VOD: ${landscapeAnalysis.width}x${landscapeAnalysis.height}, no vertical feed (${landscapeAnalysis.reason})`)

  // A portrait picture pillarboxed inside a landscape frame is a vertical feed.
  const pillarboxPath = resolve(workDir, 'pillarbox.mp4')
  await makePillarbox(paths.ffmpeg, pillarboxPath)
  const pillarbox = await analyzeSource({ ffmpegPath: paths.ffmpeg, file: pillarboxPath, atSec: 1, sampleSec: 4 })
  assert.equal(pillarbox.nativeVertical, true, 'the pillarboxed feed should be detected')
  assert.equal(pillarbox.reason, 'pillarboxed-feed')
  assert.ok(
    Math.abs(pillarbox.crop.w - 404) <= 6 && Math.abs(pillarbox.crop.h - 720) <= 6,
    `unexpected crop ${JSON.stringify(pillarbox.crop)}`
  )
  console.log(`   pillarboxed feed: crop ${JSON.stringify(pillarbox.crop)} aspect ${pillarbox.contentAspect.toFixed(3)}`)

  const nativePath = resolve(outDir, 'clip_vertical_native.mp4')
  const native = await cutClip({
    inputPath: pillarboxPath,
    outputPath: nativePath,
    localStartSec: 1,
    durationSec: 4,
    vertical: true,
    verticalMode: 'blur',
    nativeCrop: pillarbox.crop,
    exact: true,
    ffmpegPath: paths.ffmpeg
  })
  assert.equal(native.width, 1080)
  assert.equal(native.height, 1920)
  console.log(`   native 9:16 render: ${native.width}x${native.height} ${native.durationSec.toFixed(2)}s`)

  // A portrait VOD is its own vertical feed.
  const portraitPath = resolve(workDir, 'portrait.mp4')
  await makePortrait(paths.ffmpeg, portraitPath)
  const portrait = await analyzeSource({ ffmpegPath: paths.ffmpeg, file: portraitPath, atSec: 0, sampleSec: 3 })
  assert.equal(portrait.nativeVertical, true, 'a portrait frame should be detected')
  assert.equal(portrait.reason, 'portrait-frame')
  console.log(`   portrait VOD: ${portrait.width}x${portrait.height} (${portrait.reason})`)

  await grabFrame(paths.ffmpeg, landscapePath, 3, resolve(outDir, 'frame_landscape.png'))
  await grabFrame(paths.ffmpeg, verticalPath, 3, resolve(outDir, 'frame_vertical.png'))
  await grabFrame(paths.ffmpeg, nativePath, 1.5, resolve(outDir, 'frame_native_vertical.png'))

  await writeFile(
    resolve(outDir, 'report.json'),
    JSON.stringify({ url, source: sourceInfo, landscape, vertical, crop, native, landscapeAnalysis, pillarbox, portrait }, null, 2)
  )

  console.log(`\nAll checks passed. Outputs + frames in:\n  ${outDir}`)
}

function runFfmpeg(ffmpegPath: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { windowsHide: true })
    let err = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolvePromise() : reject(new Error(`ffmpeg failed (${code}): ${err.trim()}`))))
  })
}

/** 1280×720 black canvas with a 404×720 portrait picture in the middle (9:16 feed pillarboxed). */
function makePillarbox(ffmpegPath: string, outPath: string): Promise<void> {
  return runFfmpeg(ffmpegPath, [
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=1280x720:r=30:d=6',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x2e7d32:s=404x720:r=30:d=6',
    '-filter_complex',
    '[0:v][1:v]overlay=(W-w)/2:0:shortest=1,format=yuv420p',
    '-an',
    outPath
  ])
}

/** A plain portrait video, as a vertically broadcast stream would be stored. */
function makePortrait(ffmpegPath: string, outPath: string): Promise<void> {
  return runFfmpeg(ffmpegPath, ['-f', 'lavfi', '-i', 'testsrc2=s=720x1280:r=30:d=4', '-pix_fmt', 'yuv420p', '-an', outPath])
}

main().catch((err) => {
  console.error(`\nFAILED: ${(err as Error).stack ?? err}`)
  process.exitCode = 1
})

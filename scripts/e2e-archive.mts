#!/usr/bin/env node
/**
 * Whole-broadcast archiving: YouTube chunk planning and resume, YouTube error
 * messages, the auto-filled metadata and the full-VOD yt-dlp arguments.
 * Fixtures only — no network, no credentials.
 *
 *   npm run e2e-archive
 */
import assert from 'node:assert/strict'
import { archiveDefaults } from '../src/core/archive.mts'
import { buildVodArgs, parseVodProgress } from '../src/core/downloader.mts'
import { YOUTUBE_CHUNK_BYTES, describeYouTubeError, planUploadChunks, resumeOffsetFromRange } from '../src/core/publish/youtube-upload.mts'
import type { Vod } from '../src/shared/types.ts'

let checks = 0
function check(condition: unknown, message: string): void {
  checks += 1
  assert.ok(condition, message)
}
function equal<T>(actual: T, expected: T, message: string): void {
  checks += 1
  assert.deepEqual(actual, expected, message)
}

const MB = 1024 * 1024

// ---------------------------------------------------------------------------
// chunk planning
// ---------------------------------------------------------------------------
equal(planUploadChunks(0).length, 0, 'an empty file has no chunks')
equal(planUploadChunks(10 * MB), [{ start: 0, end: 10 * MB - 1 }], 'a small file is one chunk')
equal(planUploadChunks(YOUTUBE_CHUNK_BYTES).length, 1, 'exactly one chunk size stays one chunk')

{
  const chunks = planUploadChunks(100 * MB)
  equal(chunks.length, 4, '100 MB becomes four chunks')
  equal(chunks[0], { start: 0, end: YOUTUBE_CHUNK_BYTES - 1 }, 'the first chunk is full')
  equal(chunks.at(-1)?.end, 100 * MB - 1, 'the last chunk ends at the last byte')
  for (let index = 1; index < chunks.length; index += 1) {
    equal(chunks[index]!.start, chunks[index - 1]!.end + 1, 'chunks are contiguous')
  }
  check(chunks.every((chunk) => chunk.end >= chunk.start), 'no empty chunk')
}

{
  const chunks = planUploadChunks(YOUTUBE_CHUNK_BYTES + 1)
  equal(chunks.length, 2, 'one byte over the chunk size needs a second chunk')
  equal(chunks[1], { start: YOUTUBE_CHUNK_BYTES, end: YOUTUBE_CHUNK_BYTES }, 'the last chunk holds the remainder')
}

{
  const chunks = planUploadChunks(50 * MB, 8 * MB)
  equal(chunks[0]?.end, 8 * MB - 1, 'a custom chunk size is honoured')
  equal(chunks.length, 7, '50 MB at 8 MB per chunk is seven chunks')
}

{
  const chunks = planUploadChunks(1 * MB, 1000)
  check((chunks[0]?.end ?? 0) + 1 <= 256 * 1024, 'chunks never go below the 256 KB minimum')
}

equal(resumeOffsetFromRange('bytes=0-1023'), 1024, 'resume offset is one past the last byte')
equal(resumeOffsetFromRange('bytes=0-1023', 512), 512, 'the offset never passes the file size')
equal(resumeOffsetFromRange(null), null, 'a missing Range header means restart')
equal(resumeOffsetFromRange('nonsense'), null, 'a garbage Range header means restart')

// ---------------------------------------------------------------------------
// error messages
// ---------------------------------------------------------------------------
check(
  /youtube\.com\/verify/.test(describeYouTubeError('The video is too long. The maximum allowed length is 15 minutes.')),
  'the 15-minute limit points at channel verification'
)
check(/quota/i.test(describeYouTubeError('[403] quotaExceeded')), 'quota errors explain the daily budget')
check(/process/i.test(describeYouTubeError('Upload failed (uploadStatus=failed)')), 'failed processing is explained')
check(/connect/i.test(describeYouTubeError('Unauthorized 401')), 'auth errors ask for a reconnect')
equal(describeYouTubeError('something odd'), 'something odd', 'unknown errors pass through')

// ---------------------------------------------------------------------------
// metadata
// ---------------------------------------------------------------------------
const vod: Vod = {
  id: '2949425063',
  userId: '594853247',
  userLogin: 'appletrufflemuffinkins',
  userName: 'AppleTruffleMuffinKins',
  title: 'Playing games...making games...maybe lol',
  createdAt: '2026-12-05T00:44:57Z',
  durationSec: 2351,
  thumbnailUrl: 'https://example/thumb.jpg',
  url: 'https://www.twitch.tv/videos/2949425063',
  viewCount: 120,
  viewable: 'public',
  type: 'archive',
  platform: 'twitch'
}

{
  const filled = archiveDefaults(vod, ['shorts', 'vod'])
  check(filled.title.includes('2026-12-05'), 'the title carries the stream date')
  check(filled.title.startsWith('Playing games'), 'the title starts with the stream title')
  check(filled.description.includes('AppleTruffleMuffinKins'), 'the description names the channel')
  check(filled.description.includes('39m 11s'), 'the description shows the duration')
  check(filled.description.includes('https://www.twitch.tv/videos/2949425063'), 'the description links the Twitch VOD')
  check(filled.tags.includes('appletrufflemuffinkins'), 'the channel is a tag')
  check(filled.tags.includes('stream') && filled.tags.includes('shorts'), 'default tags are kept')
  equal(new Set(filled.tags).size, filled.tags.length, 'tags are unique')
}

{
  const long = archiveDefaults({ ...vod, title: 'x'.repeat(200) })
  equal(long.title.length, 100, 'the title is clamped to YouTube’s 100 characters')
  const many = archiveDefaults(vod, Array.from({ length: 30 }, (_, index) => `tag${index}`))
  equal(many.tags.length, 15, 'tags are capped at 15')
}

// ---------------------------------------------------------------------------
// yt-dlp arguments for a full broadcast
// ---------------------------------------------------------------------------
{
  const args = buildVodArgs({
    vodUrl: 'https://www.twitch.tv/videos/2949425063',
    outDir: 'C:/archive/2949425063',
    quality: '720',
    ytDlpPath: 'C:/bin/yt-dlp.exe',
    ffmpegDir: 'C:/bin',
    cookiesFile: 'C:/cookies.txt'
  })
  check(args.includes('--continue'), 'the download resumes instead of restarting')
  check(!args.includes('--download-sections'), 'no section is cut out of a full broadcast')
  check(args.includes('best[height<=720]/best'), 'the quality setting is applied')
  check(args.includes('C:/cookies.txt'), 'the cookies file is passed for restricted VODs')
  check(
    args.some((arg) => arg.endsWith('vod.%(ext)s') && arg.includes('2949425063')),
    'the file name pattern is per VOD'
  )
  equal(args.at(-1), 'https://www.twitch.tv/videos/2949425063', 'the URL comes last')
}

{
  const progress = parseVodProgress('[download]  42.0% of ~ 1.20GiB at 3.10MiB/s ETA 00:12')
  check(progress !== null, 'a download progress line is parsed')
  equal(progress?.percent, 42, 'percentage parsed')
  check(Math.abs((progress?.totalBytes ?? 0) - 1.2 * 1024 ** 3) < 2 * MB, 'total size parsed from GiB')
  check((progress?.bytes ?? 0) > 0, 'downloaded bytes estimated')
  equal(parseVodProgress('[download] 100.0% of 500.00MiB in 00:10')?.percent, 100, 'completion parsed')
  equal(parseVodProgress('[info] Downloading item 1 of 1'), null, 'other lines are ignored')
}

console.log(`\nAll ${checks} archive checks passed.`)

/** Resumable-upload planning for YouTube + its error messages. Pure, unit-tested. */
import { youtubeResumeOffset } from './plans.mts'

/** YouTube requires chunk sizes that are a multiple of 256 KB. */
export const YOUTUBE_CHUNK_MIN = 256 * 1024
export const YOUTUBE_CHUNK_BYTES = 32 * 1024 * 1024

export interface UploadChunk {
  start: number
  /** Inclusive. */
  end: number
}

/**
 * Splits a file into PUT chunks for the resumable upload. Small files are one
 * chunk; bigger ones are 32 MB slices with a shorter last chunk.
 */
export function planUploadChunks(totalBytes: number, chunkBytes: number = YOUTUBE_CHUNK_BYTES): UploadChunk[] {
  const total = Math.floor(Number(totalBytes) || 0)
  if (total <= 0) return []
  const aligned = Math.max(YOUTUBE_CHUNK_MIN, Math.floor(chunkBytes / YOUTUBE_CHUNK_MIN) * YOUTUBE_CHUNK_MIN)
  if (total <= aligned) return [{ start: 0, end: total - 1 }]
  const chunks: UploadChunk[] = []
  for (let start = 0; start < total; start += aligned) {
    chunks.push({ start, end: Math.min(total, start + aligned) - 1 })
  }
  return chunks
}

/** Next byte to send after a `308 Resume Incomplete` with a `Range` header. */
export function resumeOffsetFromRange(rangeHeader: string | null | undefined, totalBytes = 0): number | null {
  const offset = youtubeResumeOffset(rangeHeader)
  if (offset === null) return null
  if (totalBytes > 0) return Math.min(offset, totalBytes)
  return offset
}

/** Turns YouTube's upload errors into something a streamer can act on. */
export function describeYouTubeError(message: string): string {
  const text = (message ?? '').trim()
  if (!text) return 'YouTube rejected the upload without saying why.'

  if (/not verified|verify your (account|channel)|15 minute|exceeded the maximum allowed length/i.test(text)) {
    return (
      `${text} — YouTube only accepts videos longer than 15 minutes from verified channels. ` +
      'Verify the channel at youtube.com/verify (or upload a shorter broadcast), then retry.'
    )
  }
  if (/quota/i.test(text)) {
    return (
      `${text} — the project's daily quota is used up. One upload costs 1,600 of the 10,000 units a day, ` +
      'so about six uploads fit; the queue resumes after the reset at 00:00.'
    )
  }
  if (/uploadstatus|failed \(upload status/i.test(text)) {
    return `${text} — YouTube accepted the file but could not process it. Check the video's format/duration and retry.`
  }
  if (/privacy|public|unlisted/i.test(text) && /not allowed|restricted/i.test(text)) {
    return `${text} — the channel cannot publish with that visibility. Try Unlisted or Private in the form.`
  }
  if (/unauthorized|401|token/i.test(text)) {
    return 'YouTube rejected the login — connect the YouTube account again in Settings.'
  }
  return text
}

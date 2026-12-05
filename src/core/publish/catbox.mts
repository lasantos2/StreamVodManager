/**
 * Public hosting for Instagram: Instagram only accepts a URL, so the clip is
 * handed to catbox.moe (opt-in in Settings) and the returned link is used once.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { buildMultipart, multipartBoundary } from './multipart.mts'

export const CATBOX_ENDPOINT = 'https://catbox.moe/user/api.php'
export const CATBOX_MAX_BYTES = 200 * 1024 * 1024
const USER_AGENT = 'StreamVodManager/0.1 (+https://github.com/)'

/**
 * Uploads the file and returns its public HTTPS URL.
 * Throws with an actionable message when the host refuses the file.
 */
export async function uploadToCatbox(opts: {
  filePath: string
  onProgress?: (percent: number) => void
  signal?: AbortSignal
}): Promise<string> {
  const info = await stat(opts.filePath).catch(() => null)
  if (!info || !info.isFile() || info.size <= 0) throw new Error('The clip file could not be read.')
  if (info.size > CATBOX_MAX_BYTES) {
    throw new Error('catbox.moe only accepts files under 200 MB — export a smaller clip or paste your own link.')
  }

  const boundary = multipartBoundary()
  const frame = buildMultipart(
    { reqtype: 'fileupload' },
    {
      field: 'fileToUpload',
      fileName: basename(opts.filePath).replace(/[^\w.\- ]+/g, '_'),
      contentType: 'video/mp4',
      size: info.size
    },
    boundary
  )

  let sent = frame.head.length
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sent += chunk.length
      opts.onProgress?.(Math.min(99, (sent / frame.contentLength) * 100))
      callback(null, chunk)
    }
  })

  const fileStream = createReadStream(opts.filePath)
  const body = Readable.from(
    (async function* bodyParts() {
      yield frame.head
      for await (const chunk of fileStream) yield chunk as Buffer
      yield frame.tail
    })()
  ).pipe(counter)

  opts.onProgress?.(0)
  let response: Response
  try {
    response = await fetch(CATBOX_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': frame.contentType,
        'Content-Length': String(frame.contentLength),
        'User-Agent': USER_AGENT
      },
      body: Readable.toWeb(body) as unknown as RequestInit['body'],
      duplex: 'half',
      signal: opts.signal
    } as RequestInit & { duplex: 'half' })
  } catch (err) {
    if (opts.signal?.aborted) throw new Error('Cancelled')
    throw new Error(`Uploading the clip for Instagram failed: ${(err as Error).message}`)
  }

  const text = (await response.text().catch(() => '')).trim()
  if (!response.ok) {
    throw new Error(`catbox.moe refused the upload (${response.status}): ${text.slice(0, 200) || 'no detail'}`)
  }
  if (!/^https?:\/\//i.test(text)) {
    throw new Error(`catbox.moe did not return a link: ${text.slice(0, 200) || 'empty response'}`)
  }
  opts.onProgress?.(100)
  return text
}

/** Streamed file uploads with byte progress (used by YouTube and TikTok). */
import { createReadStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'

export interface PutResult {
  status: number
  headers: Headers
  text: string
  json: unknown
}

export interface PutFileOptions {
  url: string
  filePath: string
  totalSize: number
  /** Inclusive byte offsets; the whole file when omitted. */
  start?: number
  end?: number
  contentType: string
  headers?: Record<string, string>
  onProgress?: (bytesSent: number) => void
  signal?: AbortSignal
}

/**
 * PUTs a byte range of a file from disk without loading it into memory.
 * Returns the response instead of throwing, because 308/206 are normal here.
 */
export async function putFileRange(options: PutFileOptions): Promise<PutResult> {
  const start = Math.max(0, options.start ?? 0)
  const end = Math.min(options.totalSize - 1, options.end ?? options.totalSize - 1)
  const length = end - start + 1
  if (length <= 0) throw new Error('Nothing to upload')

  let sent = 0
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sent += chunk.length
      options.onProgress?.(sent)
      callback(null, chunk)
    }
  })
  const body = createReadStream(options.filePath, { start, end }).pipe(counter)

  const headers: Record<string, string> = {
    'Content-Type': options.contentType,
    'Content-Length': String(length),
    ...(options.headers ?? {})
  }

  const response = await fetch(options.url, {
    method: 'PUT',
    headers,
    body: Readable.toWeb(body) as unknown as RequestInit['body'],
    duplex: 'half',
    signal: options.signal
  } as RequestInit & { duplex: 'half' })

  const text = await response.text().catch(() => '')
  let json: unknown = null
  if (text) {
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
  }
  return { status: response.status, headers: response.headers, text, json }
}

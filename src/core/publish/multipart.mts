/**
 * multipart/form-data framing for the catbox.moe upload (Node only — the
 * renderer only needs the pure helpers in plans.mts).
 */

export interface MultipartFilePart {
  field: string
  fileName: string
  contentType: string
  size: number
}

export interface MultipartFrame {
  head: Buffer
  tail: Buffer
  contentLength: number
  contentType: string
}

export function buildMultipart(fields: Record<string, string>, file: MultipartFilePart, boundary: string): MultipartFrame {
  const parts: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8'))
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.fileName}"\r\n` +
        `Content-Type: ${file.contentType}\r\n\r\n`,
      'utf8'
    )
  )
  const head = Buffer.concat(parts)
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
  return {
    head,
    tail,
    contentLength: head.length + file.size + tail.length,
    contentType: `multipart/form-data; boundary=${boundary}`
  }
}

/** Random boundary for a multipart body. */
export function multipartBoundary(): string {
  return `----svm${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
}

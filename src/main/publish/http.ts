/** Shared HTTP helpers for the publish adapters. */

export class HttpError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.body = body
  }
}

interface ErrorShape {
  error?: unknown
  error_description?: string
  message?: string
}

/** Pulls the most human-readable bit out of whatever the API returned. */
export function describeBody(body: unknown, raw: string): string {
  if (body && typeof body === 'object') {
    const shape = body as ErrorShape & {
      error?: { code?: string; message?: string; error?: string; type?: string } | string
      data?: unknown
      message?: string
    }
    if (typeof shape.error === 'string') {
      return shape.error_description ? `${shape.error}: ${shape.error_description}` : shape.error
    }
    if (shape.error && typeof shape.error === 'object') {
      const code = shape.error.code ?? shape.error.type
      const message = shape.error.message ?? shape.error.error
      if (code || message) return `[${code ?? 'error'}] ${message ?? ''}`.trim()
    }
    if (shape.error_description) return shape.error_description
    if (shape.message) return shape.message
  }
  const text = (raw ?? '').trim()
  return text ? text.slice(0, 300) : 'no detail'
}

export async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, init)
  const raw = await response.text().catch(() => '')
  let body: unknown = null
  if (raw) {
    try {
      body = JSON.parse(raw)
    } catch {
      body = null
    }
  }
  if (!response.ok) {
    throw new HttpError(response.status, describeBody(body, raw), body)
  }
  return body as T
}

/**
 * Same as requestJson but keeps 19-digit integers (TikTok post ids) intact by
 * quoting long numeric literals before parsing — JSON.parse would round them.
 */
export async function requestJsonBigIds<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, init)
  const raw = await response.text().catch(() => '')
  const quoted = raw.replace(/(:\s*|\[\s*|,\s*)(\d{16,})(?=\s*[,}\]])/g, '$1"$2"')
  let body: unknown = null
  if (raw) {
    try {
      body = JSON.parse(quoted)
    } catch {
      body = null
    }
  }
  if (!response.ok) {
    let plain: unknown = null
    try {
      plain = JSON.parse(raw)
    } catch {
      plain = null
    }
    throw new HttpError(response.status, describeBody(plain, raw), plain)
  }
  return body as T
}

export function formBody(values: Record<string, string | number | undefined>): URLSearchParams {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  return params
}

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` }
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 401 || error.status === 403)
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Cancelled'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('Cancelled'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

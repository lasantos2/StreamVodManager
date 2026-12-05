import type { AppApi } from '@shared/api'

/** Typed handle on the preload bridge. */
export const api: AppApi = window.api

/** Electron wraps rejected IPC errors; strip the wrapper so users see the real text. */
export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim()
}

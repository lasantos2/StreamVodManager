/**
 * Words for the updater: the Settings status line, the top-bar chip and
 * friendly explanations of electron-updater's errors. Pure, so the renderer,
 * the main process and `scripts/e2e-update.mts` all use the same text.
 */
import type { UpdateState } from '../shared/types.ts'

function clock(iso: string | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

function version(state: UpdateState): string {
  return state.version ? `v${state.version}` : 'A new version'
}

/** One line for Settings → About & updates. */
export function describeUpdate(state: UpdateState): string {
  const checked = state.checkedAt ? ` · checked ${clock(state.checkedAt)}` : ''
  switch (state.status) {
    case 'checking':
      return 'Checking for updates…'
    case 'available':
      return state.skipped
        ? `Update ${version(state)} is available — you skipped this version.`
        : `Update ${version(state)} is available.`
    case 'downloading':
      return `Downloading update ${state.version ? `v${state.version}` : ''} — ${Math.round(clampPercent(state.percent))}%.`
    case 'downloaded':
      return `Update ${version(state)} is ready — restart to install.`
    case 'up-to-date':
      return `Up to date${checked}.`
    case 'error':
      return state.message || 'Could not check for updates.'
    case 'unsupported':
      return state.message || 'Updates work in the installed app only.'
    default:
      return state.checkedAt ? `Not checked since ${clock(state.checkedAt)}.` : 'Not checked yet.'
  }
}

/** Label for the top-bar chip, or null when there is nothing to click. */
export function updateChip(state: UpdateState): string | null {
  switch (state.status) {
    case 'available':
      return state.skipped ? null : `Update ${version(state)}`
    case 'downloading':
      return `Downloading ${Math.round(clampPercent(state.percent))}%`
    case 'downloaded':
      return 'Restart to update'
    default:
      return null
  }
}

/** What a word on the close button of the Settings status line should say. */
export function updateAction(state: UpdateState): 'check' | 'download' | 'install' | 'busy' {
  if (state.status === 'available') return 'download'
  if (state.status === 'downloaded') return 'install'
  if (state.status === 'checking' || state.status === 'downloading') return 'busy'
  return 'check'
}

function clampPercent(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}

/** Turns electron-updater's error text into something a person can act on. */
export function describeUpdateError(raw: string | undefined | null): string {
  const text = (raw ?? '').trim()
  const lower = text.toLowerCase()
  if (!lower) return 'The update failed for an unknown reason.'
  if (
    lower.includes('err_internet_disconnected') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('eai_again') ||
    lower.includes('offline')
  ) {
    return 'No internet connection — could not check for updates.'
  }
  if (lower.includes('latest.yml') || lower.includes('404')) {
    return 'The latest release has no update files yet (latest.yml is missing).'
  }
  if (lower.includes('403') || lower.includes('429') || lower.includes('rate limit')) {
    return 'GitHub refused the request (rate limit) — try again in a little while.'
  }
  if (lower.includes('sha512') || lower.includes('checksum')) {
    return 'The downloaded update failed its checksum and was discarded.'
  }
  if (lower.includes('code signature') || lower.includes('not signed') || lower.includes('signature')) {
    return 'The downloaded update could not be verified (signature check failed).'
  }
  // Keep the message short: electron-updater likes multi-line stack text.
  const firstLine = text.split(/\r?\n/)[0] ?? text
  return firstLine.length > 200 ? `${firstLine.slice(0, 197)}…` : firstLine
}

#!/usr/bin/env node
/**
 * Auto-update state machine (src/main/updater.ts) driven by a fake backend,
 * plus the wording helpers in src/core/updates.mts. No network, no Electron.
 *
 *   npm run e2e-update
 */
import assert from 'node:assert/strict'
import {
  describeUpdate,
  describeUpdateError,
  updateAction,
  updateChip
} from '../src/core/updates.mts'
import {
  UpdaterService,
  type UpdateEventName,
  type UpdateListener,
  type UpdatePayload,
  type UpdaterBackend,
  type UpdaterDeps
} from '../src/main/updater.ts'
import type { UpdateState } from '../src/shared/types.ts'

let checks = 0
function check(condition: unknown, message: string): void {
  checks += 1
  assert.ok(condition, message)
}
function equal<T>(actual: T, expected: T, message: string): void {
  checks += 1
  assert.deepEqual(actual, expected, message)
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const now = new Date(2026, 11, 8, 14, 3, 0)

interface Fake {
  backend: UpdaterBackend
  calls: { check: number; download: number; quit: number }
  fire: (event: UpdateEventName, payload?: UpdatePayload) => void
}

function fakeBackend(): Fake {
  const listeners = new Map<string, UpdateListener[]>()
  const calls = { check: 0, download: 0, quit: 0 }
  return {
    calls,
    backend: {
      on: (event, listener) => {
        const list = listeners.get(event) ?? []
        list.push(listener)
        listeners.set(event, list)
      },
      checkForUpdates: async () => {
        calls.check += 1
        return null
      },
      downloadUpdate: async () => {
        calls.download += 1
        return null
      },
      quitAndInstall: () => {
        calls.quit += 1
      }
    },
    fire: (event, payload) => {
      for (const listener of listeners.get(event) ?? []) listener(payload)
    }
  }
}

function make(overrides: Partial<UpdaterDeps> = {}): {
  svc: UpdaterService
  fake: Fake
  toasts: Array<{ kind: string; message: string }>
  skipped: () => string
} {
  const fake = fakeBackend()
  const toasts: Array<{ kind: string; message: string }> = []
  let skipped = ''
  const svc = new UpdaterService({
    backend: fake.backend,
    currentVersion: '0.2.0',
    packaged: true,
    autoCheck: () => true,
    skippedVersion: () => skipped,
    onSkip: (version) => {
      skipped = version
    },
    emit: () => undefined,
    toast: (kind, message) => toasts.push({ kind, message }),
    startDelayMs: 5,
    now: () => now,
    ...overrides
  })
  return { svc, fake, toasts, skipped: () => skipped }
}

// ---------------------------------------------------------------------------
// development run: there is no feed to ask
// ---------------------------------------------------------------------------

{
  const { svc, fake, toasts } = make({ packaged: false })
  equal(svc.state().status, 'unsupported', 'a development run reports updates as unsupported')
  equal(svc.state().message, 'Updates work in the installed app only.', 'and says why')
  await svc.check(true)
  svc.start()
  await sleep(25)
  equal(fake.calls.check, 0, 'no check is sent from a development run')
  equal(toasts.length, 0, 'and nothing is toasted')

  const mock = make({ packaged: false, mock: true })
  equal(mock.svc.state().status, 'idle', 'the mock harness behaves like an installed app')
  await mock.svc.check(true)
  equal(mock.fake.calls.check, 1, 'and does reach the (fake) feed')
}

// ---------------------------------------------------------------------------
// start-up check
// ---------------------------------------------------------------------------

{
  const { svc, fake } = make()
  equal(svc.state().status, 'idle', 'a fresh service is idle')
  equal(describeUpdate(svc.state()), 'Not checked yet.', 'idle text')

  svc.start()
  await sleep(30)
  equal(fake.calls.check, 1, 'start() runs one quiet check after the delay')
  equal(svc.state().status, 'checking', 'and the state says it is checking')
  equal(describeUpdate(svc.state()), 'Checking for updates…', 'checking text')
  equal(updateChip(svc.state()), null, 'no chip while checking')
  equal(updateAction(svc.state()), 'busy', 'the Settings button is busy while checking')
}

{
  const { svc, fake } = make({ autoCheck: () => false })
  svc.start()
  await sleep(30)
  equal(fake.calls.check, 0, '"check for updates on start" off means no start-up check')
  equal(svc.state().status, 'idle', 'and the state stays idle')
}

{
  const { svc, fake } = make({ startDelayMs: 40 })
  svc.start()
  svc.stop()
  await sleep(70)
  equal(fake.calls.check, 0, 'stop() cancels a pending start-up check')
}

// ---------------------------------------------------------------------------
// update found → download → ready → install
// ---------------------------------------------------------------------------

{
  const { svc, fake, toasts } = make()
  await svc.check(false)
  equal(svc.state().status, 'checking', 'a check goes to checking first')
  fake.fire('update-available', { version: '0.2.1' })

  const available = svc.state()
  equal(available.status, 'available', 'update-available moves to available')
  equal(available.version, '0.2.1', 'the offered version is kept')
  equal(available.checkedAt, now.toISOString(), 'the check time is recorded')
  equal(available.skipped, undefined, 'and it is not marked skipped')
  equal(updateChip(available), 'Update v0.2.1', 'the chip offers the version')
  equal(describeUpdate(available), 'Update v0.2.1 is available.', 'Settings text')
  equal(updateAction(available), 'download', 'the primary action is Download')
  equal(toasts.length, 1, 'one toast announces the update')
  equal(toasts[0]?.message, 'Update available — v0.2.1', 'with the version in it')

  fake.fire('update-available', { version: '0.2.1' })
  equal(toasts.length, 1, 'the same version is announced only once')

  await svc.download()
  equal(fake.calls.download, 1, 'download() asks the backend to download')
  equal(svc.state().status, 'downloading', 'and moves to downloading')
  equal(updateAction(svc.state()), 'busy', 'the Settings button is busy while downloading')

  fake.fire('download-progress', { percent: 42 })
  equal(svc.state().percent, 42, 'progress is recorded')
  equal(updateChip(svc.state()), 'Downloading 42%', 'the chip shows progress')
  equal(describeUpdate(svc.state()), 'Downloading update v0.2.1 — 42%.', 'Settings text shows progress')

  fake.fire('download-progress', { percent: 140 })
  equal(svc.state().percent, 100, 'percent is clamped to 100')

  fake.fire('update-available', { version: '9.9.9' })
  equal(svc.state().status, 'downloading', 'a late check answer cannot overwrite a download')
  fake.fire('update-not-available', {})
  equal(svc.state().status, 'downloading', 'neither can "not available"')

  fake.fire('update-downloaded', { version: '0.2.1' })
  const ready = svc.state()
  equal(ready.status, 'downloaded', 'update-downloaded moves to downloaded')
  equal(ready.percent, 100, 'and completes the progress')
  equal(updateChip(ready), 'Restart to update', 'the chip now offers the restart')
  equal(describeUpdate(ready), 'Update v0.2.1 is ready — restart to install.', 'Settings text')
  equal(updateAction(ready), 'install', 'the primary action is Restart')
  equal(toasts.at(-1)?.message, 'Update ready — restart to install', 'one toast announces it is ready')
  const toastCount = toasts.length
  fake.fire('update-downloaded', { version: '0.2.1' })
  equal(toasts.length, toastCount, 'the ready toast is shown only once')

  svc.install()
  equal(fake.calls.quit, 1, 'install() hands over to quitAndInstall')
}

{
  const { svc, fake } = make()
  await svc.download()
  equal(fake.calls.download, 0, 'download() does nothing when no update is on offer')
  svc.install()
  equal(fake.calls.quit, 0, 'install() does nothing before a download has finished')
}

// ---------------------------------------------------------------------------
// up to date
// ---------------------------------------------------------------------------

{
  const { svc, fake } = make()
  await svc.check(false)
  fake.fire('update-not-available', { version: '0.2.0' })
  const state = svc.state()
  equal(state.status, 'up-to-date', 'update-not-available means up to date')
  equal(state.version, undefined, 'no version is on offer')
  check(/^Up to date · checked/.test(describeUpdate(state)), 'Settings says up to date and when it checked')
  equal(updateChip(state), null, 'no chip when up to date')
  equal(updateAction(state), 'check', 'the primary action is Check again')
}

// ---------------------------------------------------------------------------
// skip this version
// ---------------------------------------------------------------------------

{
  const { svc, fake, toasts, skipped } = make()
  await svc.check(false)
  fake.fire('update-available', { version: '0.2.1' })
  svc.dismiss()
  equal(skipped(), '0.2.1', 'dismiss() remembers the version')
  equal(svc.state().skipped, true, 'the state is marked skipped')
  equal(updateChip(svc.state()), null, 'the chip stays hidden for a skipped version')
  check(/skipped this version/.test(describeUpdate(svc.state())), 'Settings explains the skip')

  // The next quiet check still finds 0.2.1: no chip, no toast.
  const before = toasts.length
  await svc.check(false)
  fake.fire('update-available', { version: '0.2.1' })
  equal(svc.state().skipped, true, 'the skipped version stays skipped on later quiet checks')
  equal(toasts.length, before, 'a skipped version is not announced again')

  // A newer release surfaces again.
  fake.fire('update-available', { version: '0.2.2' })
  equal(svc.state().skipped, undefined, 'a newer version is not skipped')
  equal(updateChip(svc.state()), 'Update v0.2.2', 'and shows in the chip')
  equal(toasts.length, before + 1, 'and is announced')

  // A manual check clears the skip, so the button in Settings always shows something.
  await svc.check(true)
  equal(skipped(), '', 'a manual check clears the skipped version')
  fake.fire('update-available', { version: '0.2.1' })
  equal(svc.state().skipped, undefined, 'so 0.2.1 is offered again')
  equal(updateChip(svc.state()), 'Update v0.2.1', 'and shows in the chip')
}

{
  const { svc } = make()
  svc.dismiss()
  equal(svc.state().status, 'idle', 'dismiss() without an offer does nothing')
  equal(svc.state().version, undefined, 'and stores nothing')
}

// ---------------------------------------------------------------------------
// errors
// ---------------------------------------------------------------------------

{
  // A quiet start-up check fails: say so in the state, say nothing with a toast.
  const { svc, fake, toasts } = make()
  await svc.check(false)
  fake.fire('error', { error: 'net::ERR_INTERNET_DISCONNECTED' })
  equal(svc.state().status, 'error', 'an error event moves to error')
  equal(svc.state().message, 'No internet connection — could not check for updates.', 'with a friendly message')
  equal(toasts.length, 0, 'a quiet check does not toast its failure')
  equal(describeUpdate(svc.state()), 'No internet connection — could not check for updates.', 'Settings shows the message')
  equal(updateChip(svc.state()), null, 'no chip for an error')

  // A manual check fails: same state, plus a toast.
  await svc.check(true)
  fake.fire('error', { error: 'HttpError: 404 Not Found latest.yml' })
  equal(toasts.at(-1)?.kind, 'error', 'a manual check toasts its failure')
  check(/latest\.yml is missing/.test(toasts.at(-1)?.message ?? ''), 'with the friendly reason')
}

{
  // The backend rejects instead of emitting: still reported once.
  const { svc, fake, toasts } = make()
  fake.backend.checkForUpdates = async () => {
    throw new Error('getaddrinfo ENOTFOUND github.com')
  }
  await svc.check(true)
  equal(svc.state().status, 'error', 'a rejected check ends in error, not checking')
  equal(svc.state().message, 'No internet connection — could not check for updates.', 'and is translated')
  equal(toasts.length, 1, 'a manual check that rejects toasts once')
}

{
  // A download that fails is always loud, because the user asked for it.
  const { svc, fake, toasts } = make()
  await svc.check(false)
  fake.fire('update-available', { version: '0.2.1' })
  await svc.download()
  fake.fire('error', { error: 'sha512 checksum mismatch' })
  equal(svc.state().status, 'error', 'a failed download moves to error')
  equal(svc.state().message, 'The downloaded update failed its checksum and was discarded.', 'with the checksum message')
  equal(toasts.at(-1)?.kind, 'error', 'and toasts')
  check(/checksum/.test(toasts.at(-1)?.message ?? ''), 'mentioning the checksum')
  equal(updateChip(svc.state()), null, 'no chip after a failed download')
  equal(svc.state().version, '0.2.1', 'the version stays known so a retry can be offered')
}

// ---------------------------------------------------------------------------
// wording helpers
// ---------------------------------------------------------------------------

{
  const state: UpdateState = { status: 'idle' }
  equal(updateChip(state), null, 'no chip when idle')
  equal(updateAction(state), 'check', 'idle offers a check')
  equal(updateChip({ status: 'unsupported', message: 'x' }), null, 'no chip in a development run')
  equal(describeUpdate({ status: 'unsupported' }), 'Updates work in the installed app only.', 'unsupported text')
  equal(describeUpdate({ status: 'error' }), 'Could not check for updates.', 'error text without a message')
  equal(describeUpdate({ status: 'downloading', percent: 0 }), 'Downloading update  — 0%.', 'downloading without a version keeps a readable shape')
}

{
  equal(describeUpdateError(''), 'The update failed for an unknown reason.', 'empty error text')
  equal(describeUpdateError('connect ECONNREFUSED 127.0.0.1:443'), 'No internet connection — could not check for updates.', 'refused connection')
  equal(describeUpdateError('HttpError: 403 rate limit exceeded'), 'GitHub refused the request (rate limit) — try again in a little while.', 'GitHub rate limit')
  equal(describeUpdateError('Cannot find latest.yml in the latest release artifacts'), 'The latest release has no update files yet (latest.yml is missing).', 'missing latest.yml')
  equal(describeUpdateError('sha512 checksum mismatch'), 'The downloaded update failed its checksum and was discarded.', 'checksum')
  equal(describeUpdateError('code signature verification failed'), 'The downloaded update could not be verified (signature check failed).', 'signature')
  equal(describeUpdateError('Something unexpected happened'), 'Something unexpected happened', 'unknown errors keep their first line')
  const long = `${'x'.repeat(260)}\nsecond line`
  const trimmed = describeUpdateError(long)
  check(trimmed.length <= 200, 'long errors are trimmed')
  check(trimmed.endsWith('…') && !trimmed.includes('second line'), 'to one line with an ellipsis')
}

{
  // state() hands out a copy: the renderer cannot change the service by mutating it.
  const { svc } = make()
  const copy = svc.state()
  copy.status = 'error'
  equal(svc.state().status, 'idle', 'state() returns a copy')
}

console.log(`\nAll ${checks} update checks passed.`)

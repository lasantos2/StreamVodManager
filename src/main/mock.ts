/**
 * `SVM_MOCK=1` serves canned data so the UI can be developed and screenshotted
 * without a Twitch app. Nothing here runs in a normal build.
 */
import type { AuthState, ClipSpec, Job, Marker, Vod } from '@shared/types'
import type { UpdatePayload, UpdaterBackend } from './updater'

export const isMock = process.env.SVM_MOCK === '1'

/** `SVM_MOCK_AUTH=off` renders the app as signed out (for checking the setup screens). */
const mockSignedOut = process.env.SVM_MOCK_AUTH === 'off'

const MOCK_USER = { id: '100000001', login: 'teststreamer', displayName: 'TestStreamer', profileImageUrl: '' }

const DAY = 86_400_000
const now = Date.now()

export function mockAuth(): AuthState {
  if (mockSignedOut) return { status: 'disconnected', scopes: [] }
  return {
    status: 'connected',
    user: MOCK_USER,
    scopes: ['user:read:broadcast'],
    expiresAt: now + DAY
  }
}

const TITLES = [
  'Ranked grind to Diamond — day 4 (chat picks my loadout)',
  'Chill building stream + community games',
  'Marathon: 12 hours for charity',
  'Speedrun practice, aiming for sub 40'
]

export function mockVods(): Vod[] {
  return TITLES.map((title, i) => ({
    id: `21000000${i}`,
    userId: MOCK_USER.id,
    userLogin: MOCK_USER.login,
    userName: MOCK_USER.displayName,
    title,
    createdAt: new Date(now - (i + 1) * 2 * DAY - i * 3_600_000).toISOString(),
    durationSec: 3 * 3600 + i * 1500,
    thumbnailUrl: `https://picsum.photos/seed/svm${i}/440/248`,
    url: `https://www.twitch.tv/videos/21000000${i}`,
    viewCount: 1200 + i * 430,
    viewable: 'public',
    type: 'archive',
    platform: 'twitch'
  }))
}

const MARKER_TEXT = [
  'insane 1v4 clutch',
  'chat goes crazy',
  'new PB attempt',
  'funny rage moment',
  'good spot for a shorts hook',
  'donation shoutout + story'
]

export function mockMarkers(vodId: string): Marker[] {
  const vod = mockVods().find((v) => v.id === vodId)
  const count = 12
  return Array.from({ length: count }, (_, i) => {
    const position = Math.round(420 + i * ((vod?.durationSec ?? 7200) - 900) / count)
    return {
      id: `${vodId}-m${i}`,
      videoId: vodId,
      positionSec: position,
      description: MARKER_TEXT[i % MARKER_TEXT.length]!,
      createdAt: new Date(now - i * 600_000).toISOString(),
      source: 'twitch' as const
    }
  })
}

export class MockJobQueue {
  private jobs: Job[] = []
  private timers = new Map<string, NodeJS.Timeout>()

  constructor(private onUpdate: (job: Job) => void) {}

  list(): Job[] {
    return [...this.jobs]
  }

  enqueue(specs: ClipSpec[], opts: { vertical: boolean }, vodLookup: (id: string) => Vod | undefined): Job[] {
    const created = specs.map((spec, index) => {
      const vod = vodLookup(spec.vodId)
      const job: Job = {
        id: `mock-${Date.now()}-${index}`,
        spec,
        vodTitle: vod?.title ?? 'Mock VOD',
        channel: vod?.userName ?? 'TestStreamer',
        vodUrl: vod?.url ?? 'https://www.twitch.tv/videos/210000000',
        quality: 'best',
        vertical: opts.vertical,
        verticalMode: 'blur',
        keepSource: true,
        exactCuts: true,
        status: 'queued',
        progress: 0,
        phase: 'queued',
        outputs: [],
        createdAt: new Date().toISOString()
      }
      this.jobs.push(job)
      this.onUpdate(job)
      this.simulate(job)
      return job
    })
    return created
  }

  private simulate(job: Job): void {
    const timer = setInterval(() => {
      if (job.status === 'cancelled' || job.status === 'done') {
        clearInterval(timer)
        this.timers.delete(job.id)
        return
      }
      job.progress = Math.min(100, job.progress + 7)
      if (job.progress < 55) {
        job.status = 'downloading'
        job.phase = 'downloading from Twitch'
      } else if (job.progress < 78) {
        job.status = 'cutting'
        job.phase = 'cutting clip'
      } else if (job.progress < 100) {
        job.status = job.vertical ? 'rendering' : 'cutting'
        job.phase = job.vertical ? 'rendering 9:16' : 'cutting clip'
      } else {
        job.status = 'done'
        job.phase = job.vertical ? 'saved clip + native 9:16' : 'saved clip'
        const duration = job.spec.endSec - job.spec.startSec
        const basePath = `C:\\Users\\you\\Videos\\StreamVODManager\\${job.channel}_${job.spec.vodId}`
        job.outputs = [
          {
            path: `${basePath}_clip.mp4`,
            kind: 'source',
            sizeBytes: 24_000_000,
            durationSec: duration,
            width: 1920,
            height: 1080
          },
          ...(job.vertical
            ? [
                {
                  path: `${basePath}_shorts.mp4`,
                  kind: 'vertical' as const,
                  sizeBytes: 18_000_000,
                  durationSec: duration,
                  width: 1080,
                  height: 1920,
                  native: true
                }
              ]
            : [])
        ]
        job.finishedAt = new Date().toISOString()
        clearInterval(timer)
        this.timers.delete(job.id)
      }
      this.onUpdate(job)
    }, 400)
    this.timers.set(job.id, timer)
  }

  cancel(id: string): void {
    const job = this.jobs.find((j) => j.id === id)
    if (!job || job.status === 'done') return
    job.status = 'cancelled'
    job.phase = 'cancelled'
    this.onUpdate(job)
    const timer = this.timers.get(id)
    if (timer) clearInterval(timer)
    this.timers.delete(id)
  }

  retry(id: string): void {
    const job = this.jobs.find((j) => j.id === id)
    if (!job) return
    job.status = 'queued'
    job.progress = 0
    job.phase = 'queued'
    job.outputs = []
    this.onUpdate(job)
    this.simulate(job)
  }

  clearFinished(): Job[] {
    this.jobs = this.jobs.filter((j) => ['queued', 'downloading', 'cutting', 'rendering'].includes(j.status))
    return this.list()
  }
}

/**
 * Fake update feed for `SVM_MOCK=1 SVM_UPDATE=1`: check finds 0.2.1 after a
 * beat, download reports progress and then finishes. Mirrors the events
 * electron-updater's autoUpdater emits, so the real UpdaterService runs.
 */
export function mockUpdateBackend(offerVersion = '0.2.1'): UpdaterBackend {
  const listeners = new Map<string, Array<(payload?: UpdatePayload) => void>>()
  const fire = (event: string, payload?: UpdatePayload): void => {
    for (const listener of listeners.get(event) ?? []) listener(payload)
  }
  const later = (ms: number, fn: () => void): void => {
    setTimeout(fn, ms)
  }

  return {
    on: (event, listener) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    checkForUpdates: async () => {
      later(120, () => fire('checking-for-update'))
      later(450, () => fire('update-available', { version: offerVersion }))
      return null
    },
    downloadUpdate: async () => {
      for (let percent = 10; percent <= 90; percent += 10) {
        later(percent * 12, () => fire('download-progress', { percent }))
      }
      later(1150, () => fire('download-progress', { percent: 100 }))
      later(1300, () => fire('update-downloaded', { version: offerVersion }))
      return null
    },
    quitAndInstall: () => {
      // Nothing to quit in the mock harness.
    }
  }
}

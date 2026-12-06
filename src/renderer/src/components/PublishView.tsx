import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  AccountState,
  ClipDraftInput,
  Marker,
  PostRecord,
  PublishBatch,
  PublishJob,
  Settings,
  SocialPlatform,
  Vod
} from '@shared/types'
import { targetIssues } from '@core/publish/plans.mts'
import { uploadsToday } from '@core/publish/limits.mts'
import { applyNameTemplate, clipFormatIssues, formatTimecode, planUploads } from '@core/publish/clips.mts'
import { errorMessage, api } from '../api'
import { shortDuration } from '../format'
import {
  ALL_PLATFORMS,
  buildTargets,
  draftsFromMarkers,
  draftFromFile,
  estimateSeconds,
  toDraftSettings,
  type ClipDraft,
  type PlatformOptions,
  type PublishDefaults
} from '../publishDrafts'
import { BatchesView } from './BatchesView'
import type { BulkValues } from './BulkNaming'
import { ClipSelection } from './ClipSelection'
import { PlatformPicker } from './PlatformPicker'
import { PublishPosts } from './PublishPosts'
import { Button, Field, Progress, Spinner } from './ui'

interface PublishViewProps {
  settings: Settings
  accounts: AccountState[]
  vods: Vod[]
  vodsBusy: boolean
  onRefreshVods: () => void
  jobs: PublishJob[]
  posts: PostRecord[]
  batches: PublishBatch[]
  onRefreshBatches: () => void
  onEnqueueBatch: (request: { label: string; clips: ClipDraftInput[] }) => Promise<{ batch: PublishBatch; jobs: PublishJob[] }>
  onVerifyBatch: (id: string) => void
  onExportLog: (id: string) => void
  onRetryFailed: (id: string) => void
  onCancelBatch: (id: string) => void
  onRefreshMetrics: (platforms?: SocialPlatform[]) => void | Promise<void>
  onRemovePost: (id: string) => void
  onOpenSettings: () => void
  pushToast: (kind: 'info' | 'success' | 'error', message: string) => void
  isMock: boolean
}

const PLATFORM_LABEL: Record<SocialPlatform, string> = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' }

export function PublishView(props: PublishViewProps): ReactNode {
  const { settings, accounts, vods, jobs, batches } = props
  const [vodId, setVodId] = useState<string | null>(null)
  const [markers, setMarkers] = useState<Marker[]>([])
  const [markersLoading, setMarkersLoading] = useState(false)
  const [drafts, setDrafts] = useState<ClipDraft[]>([])
  const [defaults, setDefaults] = useState<PublishDefaults>({ caption: '', title: '', tags: 'shorts' })
  const [options, setOptions] = useState<PlatformOptions>({
    youtube: { enabled: true, privacy: 'public', madeForKids: false },
    tiktok: { enabled: true, privacy: 'public', comments: true, duet: true, stitch: true, coverSec: 1 },
    instagram: { enabled: true, shareToFeed: true, ownUrl: false, videoUrl: '' }
  })
  const [publishing, setPublishing] = useState(false)

  const draftsRef = useRef<ClipDraft[]>([])
  draftsRef.current = drafts
  const dirtyKeys = useRef(new Set<string>())
  const saveTimer = useRef<number | null>(null)

  const accountFor = (platform: SocialPlatform): AccountState | undefined => accounts.find((account) => account.platform === platform)
  const connected = (platform: SocialPlatform): boolean => Boolean(accountFor(platform)?.connected)

  // Only connected platforms can be enabled, and only enabled ones get jobs.
  const activePlatforms = useMemo(
    () => ALL_PLATFORMS.filter((platform) => connected(platform) && options[platform].enabled),
    [accounts, options]
  )

  /** Writes every pending clip edit to disk (debounced while typing). */
  const flushSaves = useCallback(async (): Promise<void> => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    const keys = [...dirtyKeys.current]
    dirtyKeys.current.clear()
    if (keys.length === 0) return
    const toSave = draftsRef.current.filter((draft) => keys.includes(draft.key))
    for (const draft of toSave) {
      if (!draft.vodId) continue
      await api.publish.saveDraft(toDraftSettings(draft)).catch(() => undefined)
    }
    setDrafts((prev) => prev.map((draft) => (keys.includes(draft.key) ? { ...draft, saved: true } : draft)))
  }, [])

  const scheduleSave = useCallback((): void => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void flushSaves(), 400)
  }, [flushSaves])

  useEffect(() => {
    return () => {
      void flushSaves()
    }
  }, [flushSaves])

  // Pick the newest broadcast once the list is available.
  useEffect(() => {
    if (vodId || vods.length === 0) return
    setVodId(vods[0]?.id ?? null)
  }, [vods, vodId])

  const loadMarkers = useCallback(
    async (id: string): Promise<void> => {
      setMarkersLoading(true)
      try {
        const [list, saved] = await Promise.all([api.markers.list(id), api.publish.drafts(id)])
        setMarkers(list)
        const vod = vods.find((item) => item.id === id)
        const built = draftsFromMarkers(list, vod, settings.defaultLeadSec, settings.defaultTailSec, saved)
        // Keep clips that were added as files; replace the marker clips.
        setDrafts((prev) => [...prev.filter((draft) => draft.filePath), ...built])
      } catch (err) {
        props.pushToast('error', errorMessage(err))
        setMarkers([])
      } finally {
        setMarkersLoading(false)
      }
    },
    [vods, settings.defaultLeadSec, settings.defaultTailSec, props.pushToast]
  )

  useEffect(() => {
    if (vodId) void loadMarkers(vodId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vodId])

  const updateDraft = (key: string, patch: Partial<ClipDraft>): void => {
    setDrafts((prev) => prev.map((draft) => (draft.key === key ? { ...draft, ...patch, saved: false } : draft)))
    dirtyKeys.current.add(key)
    scheduleSave()
  }

  const applyBulk = (values: BulkValues): void => {
    const chosen = draftsRef.current.filter((draft) => draft.selected)
    if (chosen.length === 0) return
    const byKey = new Map(chosen.map((draft, index) => [draft.key, index + 1]))
    setDrafts((prev) =>
      prev.map((draft) => {
        const position = byKey.get(draft.key)
        if (!position) return draft
        const tokens = {
          n: position,
          time: formatTimecode(draft.markerPositionSec),
          desc: draft.description ?? ''
        }
        const overrides = { ...draft.overrides }
        if (values.baseTitle.trim() || values.suffix.trim()) {
          const title = applyNameTemplate(`${values.baseTitle} ${values.suffix}`.trim(), tokens)
          if (title) overrides.title = title
        }
        if (values.caption.trim()) overrides.caption = applyNameTemplate(values.caption, tokens)
        if (values.tags.trim()) overrides.tags = values.tags
        dirtyKeys.current.add(draft.key)
        return { ...draft, overrides, saved: false }
      })
    )
    scheduleSave()
    props.pushToast('success', `Named ${chosen.length} clip${chosen.length === 1 ? '' : 's'}`)
  }

  const selected = drafts.filter((draft) => draft.selected)
  const plans = useMemo(
    () => selected.flatMap((draft) => planUploads(draft.formats, activePlatforms)),
    [selected, activePlatforms]
  )
  const uploads = plans.length
  const shortUploads = plans.filter((plan) => plan.format === 'shorts').length
  const fullUploads = plans.filter((plan) => plan.format === 'full').length

  const targetsFor = (draft: ClipDraft): ReturnType<typeof buildTargets> =>
    buildTargets(draft, defaults, options, activePlatforms)

  const issues = useMemo(() => {
    if (selected.length === 0) return ['Select at least one clip.']
    if (drafts.filter((draft) => draft.filePath).length === 0 && activePlatforms.length === 0) {
      return ['Pick at least one platform in step 1 (Where to post).']
    }
    for (const draft of selected) {
      for (const issue of clipFormatIssues(draft.formats, activePlatforms)) return [`${draft.label}: ${issue}`]
      for (const target of targetsFor(draft)) {
        const found = targetIssues(target, true)
        if (found.length > 0) return [`${draft.label} · ${PLATFORM_LABEL[target.platform]}: ${found[0]}`]
      }
    }
    if (options.instagram.enabled && connected('instagram') && options.instagram.ownUrl && !/^https:\/\//i.test(options.instagram.videoUrl.trim())) {
      return ['Instagram: the public video link must start with https://']
    }
    return []
  }, [selected, activePlatforms, defaults, options, accounts])

  const quota = useMemo(() => {
    const now = new Date()
    const lines: string[] = []
    for (const platform of activePlatforms) {
      const wanted = plans.filter((plan) => plan.platform === platform).length
      const cap =
        platform === 'youtube'
          ? settings.youtubeDailyCap
          : platform === 'tiktok'
            ? settings.tiktokDailyCap
            : settings.instagramDailyCap
      const remaining = Math.max(0, cap - uploadsToday(props.posts, platform, now))
      if (wanted > remaining) {
        lines.push(
          `${PLATFORM_LABEL[platform]}: ${remaining} of ${wanted} uploads fit today (cap ${cap}/day) — the rest wait for 00:00.`
        )
      }
    }
    return lines
  }, [plans, activePlatforms, props.posts, settings])

  const etaSeconds = estimateSeconds(uploads, selected.length)

  async function publish(): Promise<void> {
    if (issues.length > 0 || publishing) return
    setPublishing(true)
    try {
      await flushSaves()
      const clips: ClipDraftInput[] = selected.map((draft) => ({
        key: draft.key,
        markerId: draft.markerId,
        vodId: draft.vodId,
        label: draft.label,
        clipSpec: draft.clipSpec,
        filePath: draft.filePath,
        formats: draft.filePath ? undefined : draft.formats,
        targets: targetsFor(draft)
      }))
      const vod = vods.find((item) => item.id === vodId)
      const { batch } = await props.onEnqueueBatch({
        label: `${selected.length} clip${selected.length === 1 ? '' : 's'}${vod ? ` · ${vod.title}` : ''}`,
        clips
      })
      props.pushToast('success', `Queued ${batch.jobCount} upload${batch.jobCount === 1 ? '' : 's'} — see Batches & log`)
    } catch (err) {
      props.pushToast('error', errorMessage(err))
    } finally {
      setPublishing(false)
    }
  }

  async function addFile(): Promise<void> {
    try {
      const picked = await api.publish.pickFile()
      if (!picked) return
      setDrafts((prev) => {
        if (prev.some((draft) => draft.key === picked.path)) return prev
        return [draftFromFile(picked.path, picked.check), ...prev]
      })
      props.pushToast('info', 'File added to the selection')
    } catch (err) {
      props.pushToast('error', errorMessage(err))
    }
  }

  const running = jobs.filter(
    (job) =>
      ['queued', 'exporting', 'uploading', 'processing'].includes(job.status) &&
      !(job.deferredUntil && new Date(job.deferredUntil).getTime() > Date.now())
  )
  const waiting = jobs.filter((job) => job.status === 'queued' && job.deferredUntil && new Date(job.deferredUntil).getTime() > Date.now())
  const batchPreviews = batches
    .map((batch) => ({ batch, jobs: jobs.filter((job) => job.batchId === batch.id) }))
    .filter((entry) => entry.jobs.length > 0)

  return (
    <div className="page publish-page">
      <header className="page-head">
        <div>
          <h1>Publish clips</h1>
          <p className="muted">
            Every marker on a broadcast is a clip. Pick the ones to publish, set the defaults, then give any clip its own
            window, title, description, tags and format — the queue exports and uploads them one by one, within each
            platform's limits.
          </p>
        </div>
        <div className="row">
          <Button variant="subtle" onClick={props.onOpenSettings}>
            Accounts &amp; settings
          </Button>
        </div>
      </header>

      <PlatformPicker
        accounts={accounts}
        settings={settings}
        options={options}
        posts={props.posts}
        onChange={(platform, enabled) => setOptions((prev) => ({ ...prev, [platform]: { ...prev[platform], enabled } }))}
        onOptions={setOptions}
        onOpenSettings={props.onOpenSettings}
      />

      <ClipSelection
        vods={vods}
        vodId={vodId}
        onSelectVod={setVodId}
        onRefreshVods={props.onRefreshVods}
        vodsBusy={props.vodsBusy}
        markers={markers}
        markersLoading={markersLoading}
        drafts={drafts}
        defaults={defaults}
        settings={settings}
        activePlatforms={activePlatforms}
        onUpdate={updateDraft}
        onToggleAll={(value) => setDrafts((prev) => prev.map((draft) => ({ ...draft, selected: value })))}
        onAddFile={() => void addFile()}
        onApplyBulk={applyBulk}
      />

      <section className="card">
        <header className="card-head">
          <div>
            <h2>3 · Defaults for every clip</h2>
            <p className="muted small">
              Clips use these values unless they have their own title, description or tags. Platforms and their options
              are in step 1.
            </p>
          </div>
        </header>
        <textarea
          className="input textarea"
          rows={3}
          value={defaults.caption}
          onChange={(event) => setDefaults((prev) => ({ ...prev, caption: event.target.value }))}
          placeholder="Caption / description (TikTok and Instagram use this, YouTube puts it in the description) #shorts"
          maxLength={5000}
        />
        <div className="counters">
          {ALL_PLATFORMS.map((platform) => (
            <span
              key={platform}
              className={`counter ${defaults.caption.length > (platform === 'youtube' ? 5000 : 2200) ? 'is-over' : ''}`}
            >
              {PLATFORM_LABEL[platform]} {defaults.caption.length}/{platform === 'youtube' ? 5000 : 2200}
            </span>
          ))}
        </div>
        <div className="grid-2">
          <Field label="YouTube title" hint="Empty = the first caption line is used.">
            <input
              className="input"
              value={defaults.title}
              onChange={(event) => setDefaults((prev) => ({ ...prev, title: event.target.value }))}
              placeholder="Defaults to the caption"
              maxLength={100}
            />
          </Field>
          <Field label="YouTube tags" hint="Comma separated.">
            <input
              className="input"
              value={defaults.tags}
              onChange={(event) => setDefaults((prev) => ({ ...prev, tags: event.target.value }))}
              placeholder="shorts, clutch"
            />
          </Field>
        </div>
      </section>

      <div className="publish-bar">
        <div className="publish-issues">
          {issues.length > 0 ? (
            <span className="text-warn small">{issues[0]}</span>
          ) : (
            <div className="stack tight">
              <span className="muted small">
                {selected.length} clip{selected.length === 1 ? '' : 's'} × {activePlatforms.length} platform
                {activePlatforms.length === 1 ? '' : 's'} = <strong>{uploads} uploads</strong>
                {fullUploads > 0 ? ` (${shortUploads} shorts + ${fullUploads} full)` : ''} · about {shortDuration(etaSeconds)}
              </span>
              {quota.map((line) => (
                <span key={line} className="small text-warn">
                  {line}
                </span>
              ))}
            </div>
          )}
        </div>
        <Button variant="primary" onClick={() => void publish()} disabled={publishing || issues.length > 0}>
          {publishing ? 'Queueing…' : `Publish ${selected.length} clip${selected.length === 1 ? '' : 's'}`}
        </Button>
      </div>

      {running.length > 0 || waiting.length > 0 ? (
        <section className="card">
          <header className="card-head">
            <div>
              <h2>Working now</h2>
              <p className="muted small">
                {running.length} upload{running.length === 1 ? '' : 's'} in the queue
                {waiting.length > 0 ? ` · ${waiting.length} waiting for a platform quota` : ''}.
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={props.onRefreshBatches}>
              Refresh
            </Button>
          </header>
          <div className="job-list">
            {running.slice(0, 6).map((job) => (
              <div key={job.id} className="publish-job is-active">
                <span className={`platform-badge platform-${job.platform}`}>{PLATFORM_LABEL[job.platform]}</span>
                {job.format === 'full' ? <span className="tag">full</span> : null}
                <div className="publish-job-main">
                  <div className="publish-job-title">{job.clipLabel ?? job.fileName}</div>
                  <div className="muted small">{job.phase}</div>
                  <Progress value={job.progress} />
                </div>
                <Button size="sm" variant="ghost" onClick={() => void api.publish.cancel(job.id)}>
                  cancel
                </Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {props.batches.length > 0 && batchPreviews.length === 0 ? <Spinner label="Loading batches…" /> : null}

      <BatchesView
        batches={batches}
        jobs={jobs}
        onVerify={(id) => props.onVerifyBatch(id)}
        onExportLog={(id) => props.onExportLog(id)}
        onRetryFailed={(id) => props.onRetryFailed(id)}
        onCancelWaiting={(id) => props.onCancelBatch(id)}
        onOpenPost={(url) => void api.openExternal(url)}
        onRefresh={props.onRefreshBatches}
      />

      <PublishPosts
        posts={props.posts}
        accounts={accounts}
        onRefresh={props.onRefreshMetrics}
        onRemove={props.onRemovePost}
        onOpen={(url) => void api.openExternal(url)}
      />
    </div>
  )
}

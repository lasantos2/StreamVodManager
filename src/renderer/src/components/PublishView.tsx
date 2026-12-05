import { useCallback, useEffect, useMemo, useState } from 'react'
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
import { errorMessage, api } from '../api'
import { shortDuration } from '../format'
import {
  ALL_PLATFORMS,
  buildTargets,
  draftsFromMarkers,
  draftFromFile,
  estimateSeconds,
  type ClipDraft,
  type PlatformOptions,
  type PublishDefaults
} from '../publishDrafts'
import { BatchesView } from './BatchesView'
import { ClipSelection } from './ClipSelection'
import { PublishPosts } from './PublishPosts'
import { Button, Field, Pill, Progress, Spinner, Toggle } from './ui'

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

  const accountFor = (platform: SocialPlatform): AccountState | undefined => accounts.find((account) => account.platform === platform)
  const connected = (platform: SocialPlatform): boolean => Boolean(accountFor(platform)?.connected)

  // Only connected platforms can be enabled, and only enabled ones get jobs.
  const activePlatforms = useMemo(
    () => ALL_PLATFORMS.filter((platform) => connected(platform) && options[platform].enabled),
    [accounts, options]
  )

  // Pick the newest broadcast once the list is available.
  useEffect(() => {
    if (vodId || vods.length === 0) return
    setVodId(vods[0]?.id ?? null)
  }, [vods, vodId])

  const loadMarkers = useCallback(
    async (id: string): Promise<void> => {
      setMarkersLoading(true)
      try {
        const list = await api.markers.list(id)
        setMarkers(list)
        const vod = vods.find((item) => item.id === id)
        const built = draftsFromMarkers(list, vod, settings.defaultLeadSec, settings.defaultTailSec)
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

  const selected = drafts.filter((draft) => draft.selected)
  const uploads = selected.length * activePlatforms.length

  const targetsFor = (draft: ClipDraft): ReturnType<typeof buildTargets> => buildTargets(draft, defaults, options)

  const issues = useMemo(() => {
    if (selected.length === 0) return ['Select at least one clip.']
    if (activePlatforms.length === 0) return ['Enable at least one platform you have connected.']
    for (const draft of selected) {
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
    if (activePlatforms.includes('youtube')) {
      const cap = settings.youtubeDailyCap
      const used = uploadsToday(props.posts, 'youtube', now)
      const remaining = Math.max(0, cap - used)
      if (selected.length > remaining) {
        lines.push(
          `YouTube: ${remaining} of ${selected.length} can upload today (cap ${cap}/day) — the rest stay queued until 00:00.`
        )
      }
    }
    return lines
  }, [activePlatforms, selected.length, props.posts, settings.youtubeDailyCap])

  const etaSeconds = estimateSeconds(selected, Math.max(1, activePlatforms.length))

  async function publish(): Promise<void> {
    if (issues.length > 0 || publishing) return
    setPublishing(true)
    try {
      const clips: ClipDraftInput[] = selected.map((draft) => ({
        key: draft.key,
        markerId: draft.markerId,
        vodId: draft.vodId,
        label: draft.label,
        clipSpec: draft.clipSpec,
        filePath: draft.filePath,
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

  const toggleDraft = (key: string, selectedNext: boolean): void => {
    setDrafts((prev) => prev.map((draft) => (draft.key === key ? { ...draft, selected: selectedNext } : draft)))
  }

  const toggleAll = (selectedNext: boolean): void => {
    setDrafts((prev) => prev.map((draft) => ({ ...draft, selected: selectedNext })))
  }

  const expandDraft = (key: string): void => {
    setDrafts((prev) => prev.map((draft) => (draft.key === key ? { ...draft, expanded: !draft.expanded } : draft)))
  }

  const overrideDraft = (key: string, field: 'title' | 'caption' | 'tags', value: string | undefined): void => {
    setDrafts((prev) =>
      prev.map((draft) => {
        if (draft.key !== key) return draft
        const overrides = { ...draft.overrides }
        if (value === undefined) delete overrides[field]
        else overrides[field] = value
        return { ...draft, overrides }
      })
    )
  }

  const now = Date.now()
  const running = jobs.filter(
    (job) =>
      ['queued', 'exporting', 'uploading', 'processing'].includes(job.status) &&
      !(job.deferredUntil && new Date(job.deferredUntil).getTime() > now)
  )
  const waiting = jobs.filter((job) => job.status === 'queued' && job.deferredUntil && new Date(job.deferredUntil).getTime() > now)
  const batchPreviews = batches
    .map((batch) => ({ batch, jobs: jobs.filter((job) => job.batchId === batch.id) }))
    .filter((entry) => entry.jobs.length > 0)

  return (
    <div className="page publish-page">
      <header className="page-head">
        <div>
          <h1>Publish clips</h1>
          <p className="muted">
            Every marker on a broadcast is a clip. Pick the ones to publish, set the defaults, override anything per
            clip — the queue exports and uploads them one by one, within each platform's limits.
          </p>
        </div>
        <div className="row">
          <Button variant="subtle" onClick={props.onOpenSettings}>
            Accounts &amp; settings
          </Button>
        </div>
      </header>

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
        onToggle={toggleDraft}
        onToggleAll={toggleAll}
        onExpand={expandDraft}
        onOverride={overrideDraft}
        onAddFile={() => void addFile()}
      />

      <section className="card">
        <header className="card-head">
          <div>
            <h2>2 · Defaults for every clip</h2>
            <p className="muted small">Clips use these values unless you ticked “custom” for that field on the clip.</p>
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
            <span key={platform} className={`counter ${defaults.caption.length > (platform === 'youtube' ? 5000 : 2200) ? 'is-over' : ''}`}>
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

        <div className="platform-toggles">
          {ALL_PLATFORMS.map((platform) => {
            const isConnected = connected(platform)
            const on = isConnected && options[platform].enabled
            return (
              <button
                key={platform}
                type="button"
                data-platform={platform}
                className={`platform-toggle ${on ? 'is-on' : ''} ${isConnected ? '' : 'is-disabled'}`}
                disabled={!isConnected}
                onClick={() =>
                  setOptions((prev) => ({ ...prev, [platform]: { ...prev[platform], enabled: !prev[platform].enabled } }))
                }
                title={isConnected ? (on ? 'Stop posting to this platform' : 'Post to this platform') : 'Connect the account in Settings first'}
              >
                <span className={`platform-badge platform-${platform}`}>{PLATFORM_LABEL[platform]}</span>
                <span className="platform-toggle-state">{isConnected ? (on ? 'posting' : 'skipped') : 'not connected'}</span>
              </button>
            )
          })}
        </div>

        <div className="platform-grid">
          <PlatformCard label="YouTube" platform="youtube" connected={connected('youtube')} onSetup={props.onOpenSettings}>
            <Field label="Visibility">
              <select
                className="input"
                value={options.youtube.privacy}
                onChange={(event) => setOptions((prev) => ({ ...prev, youtube: { ...prev.youtube, privacy: event.target.value } }))}
              >
                <option value="public">Public</option>
                <option value="unlisted">Unlisted</option>
                <option value="private">Private</option>
              </select>
            </Field>
            <Toggle
              checked={options.youtube.madeForKids}
              onChange={(value) => setOptions((prev) => ({ ...prev, youtube: { ...prev.youtube, madeForKids: value } }))}
              label="Made for kids"
            />
          </PlatformCard>

          <PlatformCard label="TikTok" platform="tiktok" connected={connected('tiktok')} onSetup={props.onOpenSettings}>
            <Field label="Who can watch">
              <select
                className="input"
                value={options.tiktok.privacy}
                onChange={(event) => setOptions((prev) => ({ ...prev, tiktok: { ...prev.tiktok, privacy: event.target.value } }))}
              >
                <option value="public">Everyone</option>
                <option value="friends">Friends only</option>
                <option value="private">Only me</option>
              </select>
            </Field>
            <Field label="Cover frame (seconds)">
              <input
                className="input"
                type="number"
                min={0}
                max={600}
                value={options.tiktok.coverSec}
                onChange={(event) => setOptions((prev) => ({ ...prev, tiktok: { ...prev.tiktok, coverSec: Number(event.target.value) } }))}
              />
            </Field>
            <div className="stack tight">
              <Toggle checked={options.tiktok.comments} onChange={(value) => setOptions((prev) => ({ ...prev, tiktok: { ...prev.tiktok, comments: value } }))} label="Allow comments" />
              <Toggle checked={options.tiktok.duet} onChange={(value) => setOptions((prev) => ({ ...prev, tiktok: { ...prev.tiktok, duet: value } }))} label="Allow duets" />
              <Toggle checked={options.tiktok.stitch} onChange={(value) => setOptions((prev) => ({ ...prev, tiktok: { ...prev.tiktok, stitch: value } }))} label="Allow stitches" />
            </div>
          </PlatformCard>

          <PlatformCard label="Instagram" platform="instagram" connected={connected('instagram')} onSetup={props.onOpenSettings}>
            <Toggle
              checked={options.instagram.shareToFeed}
              onChange={(value) => setOptions((prev) => ({ ...prev, instagram: { ...prev.instagram, shareToFeed: value } }))}
              label="Also share to the feed"
            />
            <Toggle
              checked={options.instagram.ownUrl}
              onChange={(value) => setOptions((prev) => ({ ...prev, instagram: { ...prev.instagram, ownUrl: value } }))}
              label="Use my own public video link"
              hint={
                settings.instagramHostMode === 'catbox' && settings.instagramCatboxOptIn
                  ? 'Off = each clip is uploaded to catbox.moe so Instagram can fetch it.'
                  : 'Off = Instagram posting is blocked until you enable hosting or paste a link.'
              }
            />
            {options.instagram.ownUrl ? (
              <Field label="Public HTTPS link (used for every clip)">
                <input
                  className="input"
                  value={options.instagram.videoUrl}
                  onChange={(event) => setOptions((prev) => ({ ...prev, instagram: { ...prev.instagram, videoUrl: event.target.value } }))}
                  placeholder="https://…/clip.mp4"
                />
              </Field>
            ) : null}
          </PlatformCard>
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
                {activePlatforms.length === 1 ? '' : 's'} = <strong>{uploads} uploads</strong> · about{' '}
                {shortDuration(etaSeconds)}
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

function PlatformCard(props: {
  label: string
  platform: SocialPlatform
  connected: boolean
  onSetup: () => void
  children: ReactNode
}): ReactNode {
  return (
    <section className={`card platform-card ${props.connected ? 'is-on' : ''}`}>
      <header className="platform-head">
        <span className={`platform-badge platform-${props.platform}`}>{props.label}</span>
        {props.connected ? <Pill tone="ok">connected</Pill> : <Pill tone="muted">not connected</Pill>}
      </header>
      {props.connected ? (
        <div className="platform-fields">{props.children}</div>
      ) : (
        <div className="stack">
          <p className="muted small">Connect the account in Settings to publish here.</p>
          <Button size="sm" variant="subtle" onClick={props.onSetup}>
            Settings
          </Button>
        </div>
      )}
    </section>
  )
}

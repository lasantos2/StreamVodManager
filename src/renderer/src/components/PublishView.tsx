import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  AccountState,
  MediaCheck,
  PostRecord,
  PublishJob,
  PublishRequest,
  PublishSource,
  PublishTargetInput,
  Settings,
  SocialPlatform
} from '@shared/types'
import { activePlatforms, CAPTION_LIMITS, deriveTitle, parseTags, platformWarnings, targetIssues } from '@core/publish/plans.mts'
import { shortDuration } from '../format'
import { Button, Field, Pill, Progress, Spinner, Toggle } from './ui'
import { PublishPosts } from './PublishPosts'

interface PublishViewProps {
  accounts: AccountState[]
  sources: PublishSource[]
  sourcesLoading: boolean
  jobs: PublishJob[]
  posts: PostRecord[]
  settings: Settings
  isMock: boolean
  onRefreshSources: () => void
  onChooseFile: () => Promise<{ path: string; check: MediaCheck } | null>
  onCheck: (path: string) => Promise<MediaCheck>
  onEnqueue: (request: PublishRequest) => Promise<PublishJob[]>
  onCancelJob: (id: string) => void
  onRetryJob: (id: string) => void
  onClearJobs: () => void
  onRefreshMetrics: (platforms?: SocialPlatform[]) => void | Promise<void>
  onRemovePost: (id: string) => void
  onOpenSettings: () => void
  pushToast: (kind: 'info' | 'success' | 'error', message: string) => void
}

interface Selection {
  path: string
  fileName: string
  check: MediaCheck
}

const PLATFORM_LABEL: Record<SocialPlatform, string> = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' }
const SELECTION_KEY = 'svm.publish.enabled'
const ALL_PLATFORMS: SocialPlatform[] = ['youtube', 'tiktok', 'instagram']

function readStoredSelection(): Record<SocialPlatform, boolean> {
  const fallback = { youtube: true, tiktok: true, instagram: true }
  try {
    const raw = localStorage.getItem(SELECTION_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<Record<SocialPlatform, boolean>>
    return {
      youtube: parsed.youtube !== false,
      tiktok: parsed.tiktok !== false,
      instagram: parsed.instagram !== false
    }
  } catch {
    return fallback
  }
}

export function PublishView(props: PublishViewProps): ReactNode {
  const { accounts, sources, jobs, posts, settings } = props
  const [selection, setSelection] = useState<Selection | null>(null)
  const [checking, setChecking] = useState(false)
  const [caption, setCaption] = useState('')
  const [title, setTitle] = useState('')
  const [tags, setTags] = useState('shorts')
  const [posting, setPosting] = useState(false)
  const uploadsRef = useRef<HTMLElement | null>(null)

  const storedSelection = readStoredSelection()
  const [youtube, setYoutube] = useState({ enabled: storedSelection.youtube, privacy: 'public', madeForKids: false })
  const [tiktok, setTiktok] = useState({ enabled: storedSelection.tiktok, privacy: 'public', comments: true, duet: true, stitch: true, coverSec: 1 })
  const [instagram, setInstagram] = useState({ enabled: storedSelection.instagram, shareToFeed: true, ownUrl: false, videoUrl: '' })

  // Remember which platforms the user wants so a skipped one stays skipped.
  useEffect(() => {
    try {
      localStorage.setItem(SELECTION_KEY, JSON.stringify({ youtube: youtube.enabled, tiktok: tiktok.enabled, instagram: instagram.enabled }))
    } catch {
      /* storage can be unavailable; the selection just is not remembered */
    }
  }, [youtube.enabled, tiktok.enabled, instagram.enabled])

  const isEnabled = (platform: SocialPlatform): boolean =>
    platform === 'youtube' ? youtube.enabled : platform === 'tiktok' ? tiktok.enabled : instagram.enabled

  const setEnabled = (platform: SocialPlatform, value: boolean): void => {
    if (platform === 'youtube') setYoutube((state) => ({ ...state, enabled: value }))
    else if (platform === 'tiktok') setTiktok((state) => ({ ...state, enabled: value }))
    else setInstagram((state) => ({ ...state, enabled: value }))
  }

  const accountFor = (platform: SocialPlatform): AccountState | undefined => accounts.find((account) => account.platform === platform)
  const connected = (platform: SocialPlatform): boolean => Boolean(accountFor(platform)?.connected)

  // Default to the newest vertical export when the tab opens.
  useEffect(() => {
    if (selection || sources.length === 0) return
    const first = sources.find((source) => source.height > source.width) ?? sources[0]
    if (!first) return
    void selectSource(first)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sources])

  async function selectSource(source: PublishSource): Promise<void> {
    setChecking(true)
    try {
      const check = await props.onCheck(source.path)
      setSelection({ path: source.path, fileName: source.fileName, check })
    } catch (err) {
      props.pushToast('error', err instanceof Error ? err.message : String(err))
      setSelection({
        path: source.path,
        fileName: source.fileName,
        check: {
          width: source.width,
          height: source.height,
          durationSec: source.durationSec,
          vertical: source.height > source.width,
          warnings: []
        }
      })
    } finally {
      setChecking(false)
    }
  }

  async function chooseFile(): Promise<void> {
    const picked = await props.onChooseFile()
    if (!picked) return
    setSelection({ path: picked.path, fileName: picked.path.split(/[\\/]/).pop() ?? picked.path, check: picked.check })
  }

  const tagList = useMemo(() => parseTags(tags), [tags])
  const effectiveTitle = title.trim() || deriveTitle(caption)

  const active = useMemo(
    () =>
      activePlatforms(
        { youtube: youtube.enabled, tiktok: tiktok.enabled, instagram: instagram.enabled },
        { youtube: connected('youtube'), tiktok: connected('tiktok'), instagram: connected('instagram') }
      ),
    [youtube.enabled, tiktok.enabled, instagram.enabled, accounts]
  )

  const targets = useMemo<PublishTargetInput[]>(() => {
    const list: PublishTargetInput[] = []
    if (active.includes('youtube')) {
      list.push({
        platform: 'youtube',
        enabled: true,
        title: effectiveTitle,
        caption,
        privacy: youtube.privacy as PublishTargetInput['privacy'],
        tags: tagList,
        madeForKids: youtube.madeForKids
      })
    }
    if (active.includes('tiktok')) {
      list.push({
        platform: 'tiktok',
        enabled: true,
        title: '',
        caption,
        privacy: tiktok.privacy as PublishTargetInput['privacy'],
        disableComments: !tiktok.comments,
        disableDuet: !tiktok.duet,
        disableStitch: !tiktok.stitch,
        coverTimeMs: Math.max(0, Math.round(tiktok.coverSec * 1000))
      })
    }
    if (active.includes('instagram')) {
      list.push({
        platform: 'instagram',
        enabled: true,
        title: '',
        caption,
        privacy: 'public',
        shareToFeed: instagram.shareToFeed,
        videoUrl: instagram.ownUrl ? instagram.videoUrl.trim() : undefined
      })
    }
    return list
  }, [active, youtube, tiktok, instagram, caption, effectiveTitle, tagList])

  const issues = useMemo(() => {
    if (!selection) return ['Choose a clip first.']
    const list: string[] = []
    if (targets.length === 0) {
      list.push(accounts.some((account) => account.connected) ? 'Select at least one platform to post to.' : 'Connect a publishing account in Settings first.')
    }
    for (const target of targets) {
      const platformIssues = targetIssues(target, true)
      for (const issue of platformIssues) list.push(`${PLATFORM_LABEL[target.platform]}: ${issue}`)
    }
    if (instagram.enabled && instagram.ownUrl && !/^https:\/\//i.test(instagram.videoUrl.trim())) {
      list.push('Instagram: the video link must be a public HTTPS URL.')
    }
    return list
  }, [selection, targets, instagram, accounts])

  const captionLength = caption.length
  const tooLong = (platform: SocialPlatform): boolean => captionLength > CAPTION_LIMITS[platform].caption

  async function submit(): Promise<void> {
    if (!selection || issues.length > 0) return
    setPosting(true)
    try {
      const created = await props.onEnqueue({ filePath: selection.path, targets })
      props.pushToast('success', `${created.length} upload${created.length === 1 ? '' : 's'} queued`)
      window.setTimeout(() => uploadsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150)
    } catch (err) {
      props.pushToast('error', err instanceof Error ? err.message : String(err))
    } finally {
      setPosting(false)
    }
  }

  const activeJobs = jobs.filter((job) => ['queued', 'uploading', 'processing'].includes(job.status))
  const finishedJobs = jobs.filter((job) => !['queued', 'uploading', 'processing'].includes(job.status)).slice(0, 6)
  const warnings = selection ? platformWarnings('youtube', selection.check) : []

  return (
    <div className="page publish-page">
      <header className="page-head">
        <div>
          <h1>Publish a short</h1>
          <p className="muted">One clip, one caption — pick the platforms you want it on. Each post goes through that platform’s official API.</p>
        </div>
        <div className="row">
          <Button variant="subtle" onClick={props.onOpenSettings}>
            Accounts &amp; settings
          </Button>
        </div>
      </header>

      {/* 1 — clip */}
      <section className="card">
        <header className="card-head">
          <div>
            <h2>1 · Clip</h2>
            <p className="muted small">Finished exports from the queue, or any file on disk.</p>
          </div>
          <div className="row">
            <Button size="sm" variant="ghost" onClick={props.onRefreshSources}>
              Refresh
            </Button>
            <Button size="sm" variant="subtle" onClick={() => void chooseFile()}>
              Choose a file…
            </Button>
          </div>
        </header>
        <div className="clip-picker">
          <div className="clip-list">
            {props.sourcesLoading ? <Spinner label="Looking for exported clips…" /> : null}
            {!props.sourcesLoading && sources.length === 0 ? (
              <p className="muted small">No exports yet — cut a clip in Broadcasts first, or pick a file above.</p>
            ) : null}
            {sources.map((source) => (
              <button
                key={source.path}
                type="button"
                className={`clip-row ${selection?.path === source.path ? 'is-selected' : ''}`}
                onClick={() => void selectSource(source)}
              >
                <span className={`tag ${source.height > source.width ? '' : 'tag-warn'}`}>{source.height > source.width ? '9:16' : '16:9'}</span>
                <span className="clip-name" title={source.path}>
                  {source.fileName}
                </span>
                <span className="muted small">
                  {source.width}×{source.height} · {shortDuration(source.durationSec)}
                </span>
              </button>
            ))}
          </div>

          <div className="clip-summary">
            {selection ? (
              <>
                <div className="clip-summary-title">{selection.fileName}</div>
                <div className="muted small">
                  {selection.check.width}×{selection.check.height} · {shortDuration(selection.check.durationSec)} ·{' '}
                  {selection.check.vertical ? 'vertical' : 'landscape'}
                </div>
                {checking ? <Spinner label="Checking the file…" /> : null}
                {warnings.length > 0 ? (
                  <ul className="warn-list">
                    {warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="small text-ok">Looks good for Shorts, Reels and TikTok.</p>
                )}
              </>
            ) : (
              <p className="muted small">Pick a clip to see its length and framing.</p>
            )}
          </div>
        </div>
      </section>

      {/* 2 — caption */}
      <section className="card">
        <header className="card-head">
          <div>
            <h2>2 · Caption</h2>
            <p className="muted small">Used as the YouTube description and the TikTok / Instagram caption.</p>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard.writeText(caption)} disabled={!caption}>
            Copy
          </Button>
        </header>
        <textarea
          className="input textarea"
          rows={5}
          value={caption}
          onChange={(event) => setCaption(event.target.value)}
          placeholder="Something worth watching… #shorts"
          maxLength={CAPTION_LIMITS.youtube.caption}
        />
        <div className="counters">
          {(['youtube', 'tiktok', 'instagram'] as SocialPlatform[]).map((platform) => (
            <span key={platform} className={`counter ${tooLong(platform) ? 'is-over' : ''}`}>
              {PLATFORM_LABEL[platform]} {captionLength}/{CAPTION_LIMITS[platform].caption}
            </span>
          ))}
        </div>
        <div className="grid-2">
          <Field label="YouTube title" hint={`Defaults to the first caption line. ${effectiveTitle.length}/100`}>
            <input className="input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder={deriveTitle(caption)} maxLength={100} />
          </Field>
          <Field label="YouTube tags" hint="Comma separated. Hashtags in the caption are fine too.">
            <input className="input" value={tags} onChange={(event) => setTags(event.target.value)} placeholder="shorts, valorant, clutch" />
          </Field>
        </div>
      </section>

      {/* 3 — where to post */}
      <section className="card">
        <header className="card-head">
          <div>
            <h2>3 · Where to post</h2>
            <p className="muted small">
              Only the platforms you pick get a job — skip one and it is never touched. Unconnected accounts are
              skipped automatically.
            </p>
          </div>
          <span className="muted small">
            {active.length} of {ALL_PLATFORMS.length} selected
          </span>
        </header>
        <div className="platform-toggles">
          {ALL_PLATFORMS.map((platform) => {
            const isConnected = connected(platform)
            const on = isConnected && isEnabled(platform)
            return (
              <button
                key={platform}
                type="button"
                data-platform={platform}
                className={`platform-toggle ${on ? 'is-on' : ''} ${isConnected ? '' : 'is-disabled'}`}
                disabled={!isConnected}
                onClick={() => setEnabled(platform, !isEnabled(platform))}
                title={
                  isConnected
                    ? on
                      ? `Stop posting to ${PLATFORM_LABEL[platform]}`
                      : `Include ${PLATFORM_LABEL[platform]} in this post`
                    : `Connect ${PLATFORM_LABEL[platform]} in Settings first`
                }
              >
                <span className={`platform-badge platform-${platform}`}>{PLATFORM_LABEL[platform]}</span>
                <span className="platform-toggle-state">{isConnected ? (on ? 'posting' : 'skipped') : 'not connected'}</span>
              </button>
            )
          })}
        </div>
      </section>

      {/* 4 — per-platform options */}
      <section className="platform-grid">
        <PlatformCard
          platform="youtube"
          account={accountFor('youtube')}
          enabled={youtube.enabled}
          onEnabled={(value) => setYoutube((state) => ({ ...state, enabled: value }))}
          onSetup={props.onOpenSettings}
        >
          <Field label="Visibility">
            <select className="input" value={youtube.privacy} onChange={(event) => setYoutube((state) => ({ ...state, privacy: event.target.value }))}>
              <option value="public">Public</option>
              <option value="unlisted">Unlisted</option>
              <option value="private">Private</option>
            </select>
          </Field>
          <Toggle
            checked={youtube.madeForKids}
            onChange={(value) => setYoutube((state) => ({ ...state, madeForKids: value }))}
            label="Made for kids"
            hint="YouTube requires this flag; leave off for normal gaming clips."
          />
        </PlatformCard>

        <PlatformCard
          platform="tiktok"
          account={accountFor('tiktok')}
          enabled={tiktok.enabled}
          onEnabled={(value) => setTiktok((state) => ({ ...state, enabled: value }))}
          onSetup={props.onOpenSettings}
        >
          <Field label="Who can watch">
            <select className="input" value={tiktok.privacy} onChange={(event) => setTiktok((state) => ({ ...state, privacy: event.target.value }))}>
              <option value="public">Everyone</option>
              <option value="friends">Friends only</option>
              <option value="private">Only me</option>
            </select>
          </Field>
          <Field label="Cover frame (seconds into the clip)">
            <input
              className="input"
              type="number"
              min={0}
              max={600}
              value={tiktok.coverSec}
              onChange={(event) => setTiktok((state) => ({ ...state, coverSec: Number(event.target.value) }))}
            />
          </Field>
          <div className="stack tight">
            <Toggle checked={tiktok.comments} onChange={(value) => setTiktok((state) => ({ ...state, comments: value }))} label="Allow comments" />
            <Toggle checked={tiktok.duet} onChange={(value) => setTiktok((state) => ({ ...state, duet: value }))} label="Allow duets" />
            <Toggle checked={tiktok.stitch} onChange={(value) => setTiktok((state) => ({ ...state, stitch: value }))} label="Allow stitches" />
          </div>
        </PlatformCard>

        <PlatformCard
          platform="instagram"
          account={accountFor('instagram')}
          enabled={instagram.enabled}
          onEnabled={(value) => setInstagram((state) => ({ ...state, enabled: value }))}
          onSetup={props.onOpenSettings}
        >
          <Toggle
            checked={instagram.shareToFeed}
            onChange={(value) => setInstagram((state) => ({ ...state, shareToFeed: value }))}
            label="Also share to the feed"
          />
          <Toggle
            checked={instagram.ownUrl}
            onChange={(value) => setInstagram((state) => ({ ...state, ownUrl: value }))}
            label="Use my own public video link"
            hint={
              settings.instagramHostMode === 'catbox' && settings.instagramCatboxOptIn
                ? 'Off = the clip is uploaded to catbox.moe so Instagram can fetch it.'
                : 'Off = Instagram posting is blocked until you enable hosting or paste a link.'
            }
          />
          {instagram.ownUrl ? (
            <Field label="Public HTTPS link to the video">
              <input
                className="input"
                value={instagram.videoUrl}
                onChange={(event) => setInstagram((state) => ({ ...state, videoUrl: event.target.value }))}
                placeholder="https://…/clip.mp4"
                spellCheck={false}
              />
            </Field>
          ) : null}
        </PlatformCard>
      </section>

      <div className="publish-bar">
        <div className="publish-issues">
          {issues.length > 0 ? (
            <span className="text-warn small">{issues[0]}</span>
          ) : (
            <span className="muted small">
              Posting to {targets.map((target) => PLATFORM_LABEL[target.platform]).join(', ')} — each platform gets its own job.
            </span>
          )}
        </div>
        <Button variant="primary" onClick={() => void submit()} disabled={posting || issues.length > 0}>
          {posting ? 'Queueing…' : `Post to ${targets.length} platform${targets.length === 1 ? '' : 's'}`}
        </Button>
      </div>

      {/* uploads */}
      <section className="card" ref={uploadsRef}>
        <header className="card-head">
          <div>
            <h2>Uploads</h2>
            <p className="muted small">One job per platform. Cancel or retry any of them.</p>
          </div>
          <Button size="sm" variant="ghost" onClick={props.onClearJobs} disabled={activeJobs.length === jobs.length}>
            Clear finished
          </Button>
        </header>
        {jobs.length === 0 ? (
          <p className="muted small">Nothing uploading yet.</p>
        ) : (
          <div className="job-list">
            {[...activeJobs, ...finishedJobs].map((job) => (
              <PublishJobRow key={job.id} job={job} onCancel={() => props.onCancelJob(job.id)} onRetry={() => props.onRetryJob(job.id)} />
            ))}
          </div>
        )}
      </section>

      <PublishPosts
        posts={posts}
        accounts={accounts}
        onRefresh={props.onRefreshMetrics}
        onRemove={props.onRemovePost}
        onOpen={(url) => void window.api.openExternal(url)}
      />
    </div>
  )
}

function PlatformCard(props: {
  platform: SocialPlatform
  account?: AccountState
  enabled: boolean
  onEnabled: (value: boolean) => void
  onSetup: () => void
  children: ReactNode
}): ReactNode {
  const { platform, account } = props
  const isConnected = Boolean(account?.connected)
  return (
    <section className={`card platform-card ${props.enabled && isConnected ? 'is-on' : ''}`}>
      <header className="platform-head">
        <label className="platform-enable">
          <input type="checkbox" checked={props.enabled && isConnected} disabled={!isConnected} onChange={(event) => props.onEnabled(event.target.checked)} />
          <span className={`platform-badge platform-${platform}`}>{PLATFORM_LABEL[platform]}</span>
        </label>
        {isConnected ? <Pill tone="ok">connected</Pill> : <Pill tone="muted">not connected</Pill>}
      </header>
      {isConnected ? (
        <>
          <div className="muted small">
            {account?.displayName ?? 'account'}
            {account?.accountId ? ` · ${account.accountId.slice(0, 18)}` : ''}
          </div>
          <div className="platform-fields">{props.children}</div>
          {account?.note ? <p className="muted xs">{account.note}</p> : null}
        </>
      ) : (
        <div className="stack">
          <p className="muted small">
            {account?.configured ? 'Credentials are saved — connect the account.' : 'Add your developer app credentials in Settings to enable this platform.'}
          </p>
          <Button size="sm" variant="subtle" onClick={props.onSetup}>
            {account?.configured ? 'Set up in Settings' : 'Add credentials'}
          </Button>
        </div>
      )}
      {account?.error ? <p className="small text-bad">{account.error}</p> : null}
    </section>
  )
}

function PublishJobRow(props: { job: PublishJob; onCancel: () => void; onRetry: () => void }): ReactNode {
  const { job } = props
  const active = ['queued', 'uploading', 'processing'].includes(job.status)
  return (
    <div className={`publish-job ${active ? 'is-active' : ''}`}>
      <span className={`platform-badge platform-${job.platform}`}>{PLATFORM_LABEL[job.platform]}</span>
      <div className="publish-job-main">
        <div className="publish-job-title" title={job.fileName}>
          {job.fileName}
        </div>
        <div className="muted small">
          {job.phase}
          {job.error ? <span className="text-bad"> — {job.error}</span> : null}
          {job.postUrl ? (
            <>
              {' · '}
              <button type="button" className="link" onClick={() => void window.api.openExternal(job.postUrl as string)}>
                open post
              </button>
            </>
          ) : null}
        </div>
        {active ? <Progress value={job.progress} /> : null}
      </div>
      <div className="publish-job-actions">
        {active ? (
          <Button size="sm" variant="ghost" onClick={props.onCancel}>
            cancel
          </Button>
        ) : (
          <Button size="sm" variant="subtle" onClick={props.onRetry}>
            retry
          </Button>
        )}
      </div>
    </div>
  )
}


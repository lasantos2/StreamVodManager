import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { AccountState, ArchiveRequest, PostRecord, Vod, VodArchiveJob } from '@shared/types'
import { DEFAULT_LIMITS, uploadsToday } from '@core/publish/limits.mts'
import { api, errorMessage } from '../api'
import { bytes, dateShort, duration, relativeTime } from '../format'
import { Button, Empty, Field, Spinner, Toggle } from './ui'

interface ArchiveViewProps {
  vods: Vod[]
  vodsBusy: boolean
  jobs: VodArchiveJob[]
  posts: PostRecord[]
  accounts: AccountState[]
  initialVodId?: string | null
  onRefreshVods: () => void
  onOpenSettings: () => void
}

const PRIVACY: Array<{ value: ArchiveRequest['privacy']; label: string }> = [
  { value: 'public', label: 'Public — anyone can find it' },
  { value: 'unlisted', label: 'Unlisted — only with the link' },
  { value: 'private', label: 'Private — only you' }
]

export function ArchiveView(props: ArchiveViewProps): ReactNode {
  const { vods, jobs, posts, accounts } = props
  const [selectedId, setSelectedId] = useState<string | null>(props.initialVodId ?? vods[0]?.id ?? null)
  const [search, setSearch] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [privacy, setPrivacy] = useState<ArchiveRequest['privacy']>('public')
  const [keepFile, setKeepFile] = useState(false)
  const [loadingDefaults, setLoadingDefaults] = useState(false)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  const youtube = accounts.find((account) => account.platform === 'youtube')
  const storedToday = useMemo(() => uploadsToday(posts, 'youtube', new Date()), [posts])
  const dailyCap = DEFAULT_LIMITS.youtube.dailyCap

  const selected = vods.find((vod) => vod.id === selectedId) ?? null

  const applyDefaults = useCallback(async (vodId: string): Promise<void> => {
    setLoadingDefaults(true)
    setFormError(null)
    try {
      const filled = await api.archive.defaults(vodId)
      setTitle(filled.title)
      setDescription(filled.description)
      setTags(filled.tags.join(', '))
    } catch (error) {
      setFormError(errorMessage(error))
    } finally {
      setLoadingDefaults(false)
    }
  }, [])

  useEffect(() => {
    if (!selectedId) return
    void applyDefaults(selectedId)
  }, [selectedId, applyDefaults])

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return vods
    return vods.filter((vod) => `${vod.title} ${vod.userName} ${vod.userLogin}`.toLowerCase().includes(query))
  }, [vods, search])

  const submit = async (): Promise<void> => {
    if (!selected) return
    setBusy(true)
    setFormError(null)
    try {
      await api.archive.enqueue({
        vodId: selected.id,
        title: title.trim(),
        description: description.trim(),
        tags: tags
          .split(',')
          .map((tag) => tag.trim().replace(/^#/, ''))
          .filter(Boolean),
        privacy,
        madeForKids: false,
        deleteFileAfterUpload: !keepFile
      })
    } catch (error) {
      setFormError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="vods-layout">
      <aside className="vod-list">
        <div className="list-head">
          <div>
            <h2>Archive to YouTube</h2>
            <p className="muted small">Full broadcasts, saved before Twitch deletes them</p>
          </div>
          <Button size="sm" variant="subtle" onClick={props.onRefreshVods} disabled={props.vodsBusy}>
            {props.vodsBusy ? '…' : 'Refresh'}
          </Button>
        </div>

        <input
          className="input list-search"
          placeholder="Search broadcasts…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          spellCheck={false}
        />

        <div className="archive-quota">
          <span className={`dot-indicator ${storedToday >= dailyCap ? 'warn' : 'ok'}`} />
          {storedToday} of {dailyCap} YouTube uploads used today
          <span className="muted small"> — share out with Publish</span>
        </div>

        <div className="vod-items">
          {props.vodsBusy && vods.length === 0 ? <Spinner label="Loading broadcasts…" /> : null}
          {!props.vodsBusy && filtered.length === 0 ? (
            <Empty
              icon="▤"
              title={vods.length === 0 ? 'No broadcasts yet' : 'No matches'}
              body={vods.length === 0 ? 'Load your past broadcasts first.' : 'Try a different search.'}
            />
          ) : null}
          {filtered.map((vod) => (
            <button
              key={vod.id}
              type="button"
              className={`vod-card-main archive-pick ${vod.id === selectedId ? 'is-active' : ''}`}
              onClick={() => setSelectedId(vod.id)}
            >
              <span className="vod-thumb" style={vod.thumbnailUrl ? { backgroundImage: `url("${vod.thumbnailUrl}")` } : undefined}>
                {vod.durationSec ? <span className="vod-thumb-badge">{duration(vod.durationSec)}</span> : null}
              </span>
              <span className="vod-card-text">
                <span className="vod-card-title" title={vod.title}>
                  {vod.title}
                </span>
                <span className="vod-card-meta">{dateShort(vod.createdAt)}</span>
              </span>
            </button>
          ))}
        </div>
      </aside>

      <section className="vod-detail-pane archive-pane">
        {!youtube?.connected ? (
          <div className="list-notice">
            <strong>Connect YouTube first</strong>
            <p className="muted small">Archiving uploads the full broadcast to your YouTube channel. Connect the account in Settings → Publishing.</p>
            <Button size="sm" variant="primary" onClick={props.onOpenSettings}>
              Open settings
            </Button>
          </div>
        ) : null}

        <ArchiveJobs
          jobs={jobs}
          onCancel={(id) => void api.archive.cancel(id)}
          onRetry={(id) => void api.archive.retry(id)}
          onRemove={(id) => void api.archive.remove(id)}
          onVerify={(id) => void api.archive.verify(id)}
          onClearFinished={() => void api.archive.clearFinished()}
        />
        {selected ? (
          <div className="card archive-form">
            <header className="card-head">
              <div>
                <h2>{selected.title}</h2>
                <p className="muted small">
                  {selected.userName || selected.userLogin} · {dateShort(selected.createdAt)} · {duration(selected.durationSec)}
                  {selected.viewCount ? ` · ${selected.viewCount.toLocaleString()} views` : ''}
                </p>
              </div>
              {loadingDefaults ? <Spinner label="Filling in the details…" /> : null}
            </header>

            <Field label="YouTube title" hint={`${title.length}/100 characters`}>
              <input className="input" value={title} maxLength={100} onChange={(event) => setTitle(event.target.value)} />
            </Field>

            <Field label="Description" hint="Channel, date, duration and the Twitch link are filled in for you — edit as you like.">
              <textarea className="input textarea" rows={6} value={description} onChange={(event) => setDescription(event.target.value)} />
            </Field>

            <Field label="Tags" hint="Comma separated, up to 15.">
              <input className="input" value={tags} onChange={(event) => setTags(event.target.value)} />
            </Field>

            <Field label="Visibility">
              <select className="input" value={privacy} onChange={(event) => setPrivacy(event.target.value as ArchiveRequest['privacy'])}>
                {PRIVACY.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>

            <Toggle
              checked={keepFile}
              onChange={setKeepFile}
              label="Keep the downloaded file"
              hint="Off: the download is deleted once YouTube confirms the upload. On: the file stays in your archive folder."
            />

            {formError ? <p className="small text-error">{formError}</p> : null}

            <div className="row">
              <Button variant="primary" onClick={() => void submit()} disabled={busy || !youtube?.connected || !title.trim()}>
                {busy ? 'Queueing…' : 'Archive this broadcast'}
              </Button>
              <Button variant="ghost" onClick={() => void applyDefaults(selected.id)} disabled={loadingDefaults}>
                Reset to suggested details
              </Button>
            </div>
          </div>
        ) : (
          <Empty icon="◍" title="Pick a broadcast" body="Choose a stream on the left to save a full copy to YouTube." />
        )}

      </section>
    </div>
  )
}

function ArchiveJobs(props: {
  jobs: VodArchiveJob[]
  onCancel: (id: string) => void
  onRetry: (id: string) => void
  onRemove: (id: string) => void
  onVerify: (id: string) => void
  onClearFinished: () => void
}): ReactNode {
  const { jobs } = props
  if (jobs.length === 0) return null
  return (
    <div className="card">
      <header className="card-head">
        <div>
          <h2>Archived broadcasts</h2>
          <p className="muted small">{jobs.length} in this list</p>
        </div>
        <Button size="sm" variant="ghost" onClick={props.onClearFinished}>
          Clear finished
        </Button>
      </header>
      <ul className="archive-jobs">
        {jobs.map((job) => {
          const active = ['downloading', 'uploading', 'processing'].includes(job.status)
          return (
            <li key={job.id} className={`archive-job is-${job.status}`}>
              <div className="archive-job-head">
                <div>
                  <strong>{job.title}</strong>
                  <p className="muted small">
                    {job.channel} · {duration(job.durationSec)} · queued {relativeTime(job.createdAt)} · {job.privacy}
                  </p>
                </div>
                <span className={`tag archive-status is-${job.status}`}>{job.status}</span>
              </div>

              <div className="progress">
                <span className="progress-fill" style={{ width: `${job.progress}%` }} />
              </div>
              <p className="small">
                {job.phase}
                {active && job.downloadedBytes && job.totalBytes ? ` · ${bytes(job.downloadedBytes)} of ${bytes(job.totalBytes)}` : ''}
              </p>
              {job.deferredUntil ? <p className="muted small">Waiting until {relativeTime(job.deferredUntil)}</p> : null}
              {job.error ? <p className="small text-error">{job.error}</p> : null}
              {job.verifyNote ? <p className="muted small">YouTube check: {job.verifyNote}</p> : null}

              <div className="row">
                {active || job.status === 'queued' ? (
                  <Button size="sm" variant="ghost" onClick={() => props.onCancel(job.id)}>
                    Cancel
                  </Button>
                ) : null}
                {job.status === 'failed' || job.status === 'cancelled' ? (
                  <Button size="sm" variant="subtle" onClick={() => props.onRetry(job.id)}>
                    Retry
                  </Button>
                ) : null}
                {job.postUrl ? (
                  <>
                    <Button size="sm" variant="subtle" onClick={() => void api.openExternal(job.postUrl!)}>
                      Open on YouTube
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => props.onVerify(job.id)}>
                      Check it is still there
                    </Button>
                  </>
                ) : null}
                {!active && job.status !== 'queued' ? (
                  <Button size="sm" variant="ghost" onClick={() => props.onRemove(job.id)}>
                    Remove
                  </Button>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

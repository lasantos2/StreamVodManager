import { useState } from 'react'
import type { ReactNode } from 'react'
import type { PublishBatch, PublishJob } from '@shared/types'
import { summariseJobs } from '@core/publish/batch.mts'
import { describeSummary } from '@core/publish/batch.mts'
import { dateTime, shortDuration, timecode } from '../format'
import { Button, Empty, Pill } from './ui'

interface BatchesViewProps {
  batches: PublishBatch[]
  jobs: PublishJob[]
  onVerify: (id: string) => void
  onExportLog: (id: string) => void
  onRetryFailed: (id: string) => void
  onCancelWaiting: (id: string) => void
  onOpenPost: (url: string) => void
  onRefresh: () => void
}

const STATUS_TONE: Record<PublishJob['status'], 'ok' | 'bad' | 'muted' | 'accent' | 'warn'> = {
  queued: 'muted',
  exporting: 'accent',
  uploading: 'accent',
  processing: 'accent',
  posted: 'ok',
  failed: 'bad',
  cancelled: 'muted'
}

const PLATFORM_LABEL: Record<PublishJob['platform'], string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram'
}

export function BatchesView(props: BatchesViewProps): ReactNode {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  const batchJobs = (batchId: string): PublishJob[] =>
    props.jobs
      .filter((job) => job.batchId === batchId)
      .sort((a, b) => (a.clipIndex ?? 0) - (b.clipIndex ?? 0) || a.platform.localeCompare(b.platform))

  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>Batches &amp; log</h2>
          <p className="muted small">
            Every batch the app queued, with the upload log. A clip counts as published when the platform returned a
            post id — <strong>Verify</strong> re-queries the platform for each one.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={props.onRefresh}>
          Refresh
        </Button>
      </header>

      {props.batches.length === 0 ? (
        <Empty icon="↗" title="No batches yet" body="Publish a selection of clips and the batch shows up here with its log." />
      ) : (
        <div className="batch-list">
          {props.batches.map((batch) => {
            const jobs = batchJobs(batch.id)
            const summary = summariseJobs(jobs)
            const open = expanded[batch.id] ?? props.batches.indexOf(batch) === 0
            const hasPosted = summary.posted > 0
            const hasFailed = summary.failed > 0
            const hasWaiting = jobs.some((job) => job.status === 'queued')
            return (
              <div key={batch.id} className="batch-card">
                <div className="batch-head">
                  <div className="batch-title">
                    <strong>{batch.label}</strong>
                    <span className="muted xs">
                      {dateTime(batch.createdAt)} · {batch.clipCount} clip{batch.clipCount === 1 ? '' : 's'} ·{' '}
                      {batch.jobCount} upload{batch.jobCount === 1 ? '' : 's'} · {batch.platforms.map((platform) => PLATFORM_LABEL[platform as PublishJob['platform']] ?? platform).join(', ')}
                    </span>
                  </div>
                  <div className="row">
                    {batch.platforms.map((platform) => (
                      <span key={platform} className={`platform-badge platform-${platform}`}>
                        {PLATFORM_LABEL[platform as PublishJob['platform']] ?? platform}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="batch-summary">
                  <Pill tone={summary.failed > 0 ? 'bad' : summary.posted > 0 && summary.posted === summary.requested ? 'ok' : 'accent'}>
                    {describeSummary(summary)}
                  </Pill>
                  {summary.verified > 0 ? <Pill tone="ok">{summary.verified} verified</Pill> : null}
                  <span className="muted xs">
                    {summary.posted}/{summary.requested} published
                    {summary.waiting > 0 ? ` · ${summary.waiting} waiting for the quota to reset` : ''}
                  </span>
                  <div className="row batch-actions">
                    <Button size="sm" variant="ghost" onClick={() => setExpanded((prev) => ({ ...prev, [batch.id]: !open }))}>
                      {open ? 'hide log' : 'show log'}
                    </Button>
                    <Button size="sm" variant="subtle" onClick={() => props.onVerify(batch.id)} disabled={!hasPosted}>
                      Verify
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => props.onExportLog(batch.id)}>
                      Export CSV
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => props.onRetryFailed(batch.id)} disabled={!hasFailed}>
                      Retry failed
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => props.onCancelWaiting(batch.id)} disabled={!hasWaiting}>
                      Cancel waiting
                    </Button>
                  </div>
                </div>

                {open ? (
                  <div className="batch-log">
                    <table className="posts-table">
                      <thead>
                        <tr>
                          <th>Clip</th>
                          <th>Title / caption</th>
                          <th>Platform</th>
                          <th>Variant</th>
                          <th>Status</th>
                          <th className="num">Tries</th>
                          <th>Finished</th>
                          <th>Post</th>
                          <th>Note</th>
                        </tr>
                      </thead>
                      <tbody>
                        {jobs.map((job) => (
                          <tr key={job.id}>
                            <td className="post-cell">
                              <div className="post-caption">{job.clipLabel ?? job.fileName}</div>
                              <div className="muted xs">
                                {timecode(job.clipSpec?.startSec ?? 0)} → {timecode(job.clipSpec?.endSec ?? 0)}
                                {job.clipSpec ? ` · ${shortDuration(Math.max(0, job.clipSpec.endSec - job.clipSpec.startSec))}` : ''}
                              </div>
                            </td>
                            <td className="post-cell">
                              <div className="post-caption" title={job.target.caption}>
                                {job.target.title || job.target.caption || '(no caption)'}
                              </div>
                              {job.target.title && job.target.caption ? (
                                <div className="muted xs" title={job.target.caption}>
                                  {job.target.caption.slice(0, 60)}
                                </div>
                              ) : null}
                            </td>
                            <td>
                              <span className={`platform-badge platform-${job.platform}`}>{PLATFORM_LABEL[job.platform]}</span>
                            </td>
                            <td>
                              <span className={`tag ${job.format === 'full' ? 'tag-warn' : ''}`}>
                                {job.format === 'full' ? 'full' : 'short'}
                              </span>
                              <div className="muted xs" title={job.fileName}>
                                {job.fileName.length > 22 ? `${job.fileName.slice(0, 21)}…` : job.fileName}
                              </div>
                            </td>
                            <td>
                              <Pill tone={job.verified === false ? 'bad' : STATUS_TONE[job.status]}>
                                {job.verified === false ? 'unverified' : job.status}
                              </Pill>
                              <div className="muted xs">{job.phase}</div>
                            </td>
                            <td className="num">{job.attempts ?? 0}</td>
                            <td className="muted small">{job.finishedAt ? dateTime(job.finishedAt) : '—'}</td>
                            <td>
                              {job.postUrl ? (
                                <Button size="sm" variant="ghost" onClick={() => props.onOpenPost(job.postUrl as string)}>
                                  open
                                </Button>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="small">
                              {job.error ? <span className="text-bad">{job.error}</span> : job.verifyNote ? <span className="muted">{job.verifyNote}</span> : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

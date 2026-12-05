import type { ReactNode } from 'react'
import type { Job } from '@shared/types'
import { shortDuration, timecode } from '../format'
import { Button, Empty, Pill, Progress } from './ui'

interface JobsViewProps {
  jobs: Job[]
  onCancel: (id: string) => void
  onRetry: (id: string) => void
  onClearFinished: () => void
  onOpenPath: (path: string) => void
  onShowInFolder: (path: string) => void
}

const STATUS_LABEL: Record<Job['status'], string> = {
  queued: 'queued',
  downloading: 'downloading',
  cutting: 'cutting',
  rendering: 'rendering',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled'
}

function tone(status: Job['status']): 'ok' | 'bad' | 'muted' | 'accent' {
  if (status === 'done') return 'ok'
  if (status === 'failed') return 'bad'
  if (status === 'queued' || status === 'cancelled') return 'muted'
  return 'accent'
}

export function JobsView(props: JobsViewProps): ReactNode {
  const { jobs } = props
  const active = jobs.filter((job) => ['queued', 'downloading', 'cutting', 'rendering'].includes(job.status)).length
  const finished = jobs.length - active

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Export queue</h1>
          <p className="muted">
            {jobs.length === 0
              ? 'Clips you export show up here.'
              : `${active} active · ${finished} finished · saved to your output folder`}
          </p>
        </div>
        <Button variant="subtle" onClick={props.onClearFinished} disabled={finished === 0}>
          Clear finished
        </Button>
      </header>

      {jobs.length === 0 ? (
        <Empty
          icon="✂"
          title="No clips yet"
          body="Pick a broadcast, choose the markers you want and hit Export. Each clip is downloaded and cut locally with yt-dlp + ffmpeg."
        />
      ) : (
        <div className="job-list">
          {jobs.map((job) => (
            <div key={job.id} className={`job-row job-${job.status}`}>
              <div className="job-main">
                <div className="job-head">
                  <span className="job-title">{job.spec.title || 'Untitled clip'}</span>
                  <Pill tone={tone(job.status)}>{STATUS_LABEL[job.status]}</Pill>
                  {job.vertical ? <span className="tag">9:16</span> : null}
                </div>
                <div className="job-sub muted small">
                  {job.channel} · {timecode(job.spec.startSec)} → {timecode(job.spec.endSec)} ·{' '}
                  {shortDuration(job.spec.endSec - job.spec.startSec)} · {job.quality === 'best' ? 'best quality' : `${job.quality}p`}
                </div>

                {job.status !== 'done' && job.status !== 'failed' && job.status !== 'cancelled' ? (
                  <Progress value={job.progress} />
                ) : null}

                <div className="job-phase small">
                  <span className={job.status === 'failed' ? 'text-bad' : 'muted'}>{job.error ?? job.phase}</span>
                  {['downloading', 'cutting', 'rendering'].includes(job.status) ? (
                    <span className="muted"> · {Math.round(job.progress)}%</span>
                  ) : null}
                </div>

                {job.outputs.length > 0 ? (
                  <div className="job-outputs">
                    {job.outputs.map((output) => (
                      <div key={output.path} className="job-output">
                        <span className="tag" title={output.native ? 'Rendered from the VOD’s own vertical feed' : undefined}>
                          {output.kind === 'vertical' ? (output.native ? '9:16 native' : '9:16') : 'source'}
                        </span>
                        <span className="job-output-name" title={output.path}>
                          {output.path.split(/[\\/]/).pop()}
                        </span>
                        <span className="muted small">
                          {output.width}×{output.height}
                          {output.durationSec ? ` · ${shortDuration(output.durationSec)}` : ''}
                        </span>
                        <Button size="sm" variant="ghost" onClick={() => props.onOpenPath(output.path)}>
                          play
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => props.onShowInFolder(output.path)}>
                          folder
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="job-actions">
                {['queued', 'downloading', 'cutting', 'rendering'].includes(job.status) ? (
                  <Button size="sm" variant="ghost" onClick={() => props.onCancel(job.id)}>
                    cancel
                  </Button>
                ) : (
                  <Button size="sm" variant="subtle" onClick={() => props.onRetry(job.id)}>
                    retry
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

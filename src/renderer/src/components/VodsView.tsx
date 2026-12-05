import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { Vod } from '@shared/types'
import { dateShort, duration, relativeTime } from '../format'
import { Button, Empty, Spinner } from './ui'

interface VodsViewProps {
  vods: Vod[]
  selectedId: string | null
  busy: boolean
  hasCursor: boolean
  setupNeeded: boolean
  connected: boolean
  onSelect: (id: string) => void
  onRefresh: () => void
  onLoadMore: () => void
  onAddVod: () => void
  onRemoveVod: (vod: Vod) => void
  onOpenSettings: () => void
  children: ReactNode
}

export function VodsView(props: VodsViewProps): ReactNode {
  const { vods, selectedId, busy, setupNeeded, connected, children } = props
  const [search, setSearch] = useState('')

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return vods
    return vods.filter((vod) => `${vod.title} ${vod.userName} ${vod.userLogin}`.toLowerCase().includes(query))
  }, [vods, search])

  return (
    <div className="vods-layout">
      <aside className="vod-list">
        <div className="list-head">
          <div>
            <h2>Past broadcasts</h2>
            <p className="muted small">{vods.length > 0 ? `${vods.length} loaded` : 'Nothing loaded yet'}</p>
          </div>
          <div className="row">
            <Button size="sm" variant="subtle" onClick={props.onAddVod} title="Add any public Twitch VOD by link">
              + VOD
            </Button>
            <Button size="sm" variant="subtle" onClick={props.onRefresh} disabled={busy || !connected} title="Reload your past broadcasts from Twitch">
              {busy ? '…' : 'Refresh'}
            </Button>
          </div>
        </div>

        <input
          className="input list-search"
          placeholder="Search broadcasts…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          spellCheck={false}
        />

        {setupNeeded ? (
          <div className="list-notice">
            <strong>Connect Twitch to start</strong>
            <p className="muted small">Add your Client ID in Settings, then connect your account to see your past broadcasts and markers.</p>
            <Button size="sm" variant="primary" onClick={props.onOpenSettings}>
              Open settings
            </Button>
          </div>
        ) : null}

        <div className="vod-items">
          {busy && vods.length === 0 ? <Spinner label="Loading broadcasts…" /> : null}
          {!busy && filtered.length === 0 ? (
            <Empty
              icon="▤"
              title={vods.length === 0 ? 'No broadcasts yet' : 'No matches'}
              body={
                vods.length === 0
                  ? connected
                    ? 'Click Refresh to pull your past broadcasts from Twitch, or add a VOD by link.'
                    : 'Connect your Twitch account to see your past broadcasts.'
                  : 'Try a different search.'
              }
            />
          ) : null}
          {filtered.map((vod) => (
            <VodCard
              key={vod.id}
              vod={vod}
              active={vod.id === selectedId}
              onClick={() => props.onSelect(vod.id)}
              onRemove={() => props.onRemoveVod(vod)}
            />
          ))}
          {props.hasCursor ? (
            <Button variant="ghost" onClick={props.onLoadMore} disabled={busy}>
              {busy ? 'Loading…' : 'Load older broadcasts'}
            </Button>
          ) : null}
        </div>
      </aside>

      <section className="vod-detail-pane">{children}</section>
    </div>
  )
}

function VodCard(props: { vod: Vod; active: boolean; onClick: () => void; onRemove: () => void }): ReactNode {
  const { vod, active, onClick, onRemove } = props
  return (
    <div className={`vod-card ${active ? 'is-active' : ''}`}>
      <button type="button" className="vod-card-main" onClick={onClick}>
        <span className="vod-thumb" style={vod.thumbnailUrl ? { backgroundImage: `url("${vod.thumbnailUrl}")` } : undefined}>
          {vod.thumbnailUrl ? null : <span className="vod-thumb-fallback">{vod.userName?.slice(0, 2).toUpperCase() || '▤'}</span>}
          {vod.durationSec ? <span className="vod-thumb-badge">{duration(vod.durationSec)}</span> : null}
        </span>
        <span className="vod-card-text">
          <span className="vod-card-title" title={vod.title}>
            {vod.title}
          </span>
          <span className="vod-card-meta">
            {dateShort(vod.createdAt)}
            {vod.viewCount ? ` · ${vod.viewCount.toLocaleString()} views` : ''}
          </span>
          <span className="vod-card-meta">{relativeTime(vod.createdAt)}</span>
        </span>
      </button>
      <button type="button" className="vod-card-remove" onClick={onRemove} title="Remove from this list (does not touch Twitch)">
        ✕
      </button>
    </div>
  )
}

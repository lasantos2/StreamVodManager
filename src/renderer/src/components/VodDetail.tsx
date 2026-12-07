import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { ClipSpec, Marker, Settings, Vod } from '@shared/types'
import { api, errorMessage } from '../api'
import { clamp, dateShort, defaultClipWindow, duration, parseTimecode, plural, shortDuration, timecode } from '../format'
import { MarkerRow, type ClipWindow } from './MarkerRow'
import { Button, Empty, Spinner, Toggle } from './ui'

interface VodDetailProps {
  vod: Vod
  settings: Settings
  onExport: (specs: ClipSpec[], vertical: boolean) => Promise<void>
  onArchive: () => void
  pushToast: (kind: 'info' | 'success' | 'error', message: string) => void
}

const VERTICAL_KEY = 'svm.export.vertical'

export function VodDetail({ vod, settings, onExport, onArchive, pushToast }: VodDetailProps): ReactNode {
  const [markers, setMarkers] = useState<Marker[]>([])
  const [windows, setWindows] = useState<Record<string, ClipWindow>>({})
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [newTime, setNewTime] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [vertical, setVertical] = useState(() => localStorage.getItem(VERTICAL_KEY) !== '0')

  const maxDuration = vod.durationSec > 0 ? vod.durationSec : undefined

  const defaultWindow = useCallback(
    (marker: Marker): ClipWindow =>
      defaultClipWindow(marker.positionSec, settings.defaultLeadSec, settings.defaultTailSec, maxDuration ?? 0),
    [maxDuration, settings.defaultLeadSec, settings.defaultTailSec]
  )

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const list = await api.markers.list(vod.id)
      setMarkers(list)
      setWindows((prev) => {
        const next: Record<string, ClipWindow> = {}
        for (const marker of list) next[marker.id] = prev[marker.id] ?? defaultWindow(marker)
        return next
      })
      setChecked((prev) => {
        const next: Record<string, boolean> = {}
        for (const marker of list) next[marker.id] = prev[marker.id] ?? true
        return next
      })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [vod.id, defaultWindow])

  useEffect(() => {
    setMarkers([])
    setWindows({})
    setChecked({})
    void load()
  }, [load])

  const selected = useMemo(() => markers.filter((marker) => checked[marker.id]), [markers, checked])
  const selectedLength = useMemo(
    () => selected.reduce((total, marker) => total + Math.max(0, (windows[marker.id]?.endSec ?? 0) - (windows[marker.id]?.startSec ?? 0)), 0),
    [selected, windows]
  )

  const toggleAll = (value: boolean): void => {
    setChecked(Object.fromEntries(markers.map((marker) => [marker.id, value])))
  }

  const setVerticalAndRemember = (value: boolean): void => {
    setVertical(value)
    localStorage.setItem(VERTICAL_KEY, value ? '1' : '0')
  }

  const exportNow = async (): Promise<void> => {
    const specs: ClipSpec[] = selected
      .map((marker) => {
        const window = windows[marker.id] ?? defaultWindow(marker)
        return {
          markerId: marker.id,
          vodId: vod.id,
          title: marker.description || `marker ${timecode(marker.positionSec)}`,
          startSec: Math.round(clamp(window.startSec, 0, maxDuration ?? Number.MAX_SAFE_INTEGER)),
          endSec: Math.round(clamp(window.endSec, window.startSec + 1, maxDuration ?? Number.MAX_SAFE_INTEGER))
        }
      })
      .filter((spec) => spec.endSec - spec.startSec >= 1)
    if (specs.length === 0) {
      pushToast('error', 'Select at least one marker with a clip length of at least 1 second.')
      return
    }
    setExporting(true)
    try {
      await onExport(specs, vertical)
    } catch (err) {
      pushToast('error', errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  const addManualMarker = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const position = parseTimecode(newTime)
    if (position === null) {
      pushToast('error', 'Enter a timestamp like 12:34 or 1:02:03.')
      return
    }
    if (maxDuration && position > maxDuration) {
      pushToast('error', `That timestamp is past the end of the VOD (${timecode(maxDuration)}).`)
      return
    }
    try {
      await api.markers.add({ vodId: vod.id, positionSec: position, description: newDesc.trim() })
      setNewTime('')
      setNewDesc('')
      await load()
      pushToast('success', `Marker added at ${timecode(position)}`)
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  const openAt = (seconds: number): void => {
    void api.openExternal(`${vod.url}?t=${Math.floor(seconds)}s`)
  }

  const removeMarker = async (marker: Marker): Promise<void> => {
    try {
      await api.markers.remove(marker.id)
      await load()
    } catch (err) {
      pushToast('error', errorMessage(err))
    }
  }

  return (
    <div className="detail">
      <header className="detail-head">
        <div className="thumb" style={vod.thumbnailUrl ? { backgroundImage: `url("${vod.thumbnailUrl}")` } : undefined}>
          {vod.thumbnailUrl ? null : <span className="thumb-fallback">{vod.userName || 'VOD'}</span>}
        </div>
        <div className="detail-title">
          <h1 title={vod.title}>{vod.title}</h1>
          <div className="meta">
            <span>{vod.userName || vod.userLogin || 'unknown channel'}</span>
            <span className="dot" />
            <span>{dateShort(vod.createdAt)}</span>
            <span className="dot" />
            <span>{vod.durationSec ? duration(vod.durationSec) : 'unknown length'}</span>
            {vod.viewCount ? (
              <>
                <span className="dot" />
                <span>{vod.viewCount.toLocaleString()} views</span>
              </>
            ) : null}
          </div>
          <div className="detail-actions">
            <Button size="sm" variant="subtle" onClick={() => void api.openExternal(vod.url)}>
              Open on Twitch
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={onArchive}
              title="Save the whole broadcast to YouTube before Twitch deletes it"
            >
              Archive to YouTube
            </Button>
            <span className="muted small">VOD {vod.id}</span>
          </div>
        </div>
      </header>

      {error ? (
        <div className="banner banner-error">
          <span>{error}</span>
          <Button size="sm" variant="ghost" onClick={() => void load()}>
            retry
          </Button>
        </div>
      ) : null}

      <div className="detail-body">
        <div className="markers-head">
          <h2>
            Stream markers <span className="count">{markers.length}</span>
          </h2>
          <div className="row">
            <Button size="sm" variant="ghost" onClick={() => toggleAll(!(markers.length > 0 && selected.length === markers.length))}>
              {markers.length > 0 && selected.length === markers.length ? 'Deselect all' : 'Select all'}
            </Button>
            <Button size="sm" variant="subtle" onClick={() => void load()} disabled={loading}>
              {loading ? 'Refreshing…' : 'Refresh markers'}
            </Button>
          </div>
        </div>

        {loading && markers.length === 0 ? (
          <Spinner label="Loading markers from Twitch…" />
        ) : markers.length === 0 ? (
          <Empty
            icon="◍"
            title="No markers on this VOD"
            body={
              error
                ? 'Markers could not be loaded. Fix the problem above, then refresh.'
                : 'Either you did not place markers while live, or Twitch has none for this broadcast. You can add markers manually below.'
            }
          />
        ) : (
          <div className="marker-list">
            {markers.map((marker, index) => {
              const window = windows[marker.id] ?? defaultWindow(marker)
              return (
                <MarkerRow
                  key={marker.id}
                  marker={marker}
                  index={index}
                  window={window}
                  vodDuration={maxDuration ?? 0}
                  checked={Boolean(checked[marker.id])}
                  onToggle={(value) => setChecked((prev) => ({ ...prev, [marker.id]: value }))}
                  onChangeWindow={(next) => setWindows((prev) => ({ ...prev, [marker.id]: next }))}
                  onReset={() => setWindows((prev) => ({ ...prev, [marker.id]: defaultWindow(marker) }))}
                  onRemove={marker.source === 'manual' ? () => void removeMarker(marker) : undefined}
                  onOpenVod={openAt}
                />
              )
            })}
          </div>
        )}

        <form className="add-marker" onSubmit={(event) => void addManualMarker(event)}>
          <div>
            <h3>Add a marker manually</h3>
            <p className="muted small">For VODs without Twitch markers, or when you want extra clip points.</p>
          </div>
          <div className="add-marker-row">
            <input
              className="input input-time"
              value={newTime}
              onChange={(event) => setNewTime(event.target.value)}
              placeholder="12:34"
              aria-label="Marker timestamp"
              spellCheck={false}
            />
            <input
              className="input"
              value={newDesc}
              onChange={(event) => setNewDesc(event.target.value)}
              placeholder="What happened? (optional)"
              aria-label="Marker description"
              maxLength={120}
            />
            <Button type="submit" variant="default">
              Add marker
            </Button>
          </div>
        </form>
      </div>

      <footer className="export-bar">
        <div className="export-summary">
          <strong>{plural(selected.length, 'clip')}</strong> selected
          <span className="muted small">
            {selected.length > 0 ? ` · ${shortDuration(selectedLength)} total` : ' · pick the markers you want'}
          </span>
        </div>
        <Toggle checked={vertical} onChange={setVerticalAndRemember} label="Also render 9:16 shorts" />
        <Button variant="primary" onClick={() => void exportNow()} disabled={selected.length === 0 || exporting}>
          {exporting ? 'Adding to queue…' : `Export ${plural(selected.length, 'clip')}`}
        </Button>
      </footer>
    </div>
  )
}

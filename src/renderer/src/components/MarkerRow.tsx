import type { ReactNode } from 'react'
import type { Marker } from '@shared/types'
import { shortDuration, timecode } from '../format'
import { TimeInput } from './TimeInput'
import { Button } from './ui'

export interface ClipWindow {
  startSec: number
  endSec: number
}

interface MarkerRowProps {
  marker: Marker
  index: number
  window: ClipWindow
  vodDuration: number
  checked: boolean
  onToggle: (checked: boolean) => void
  onChangeWindow: (next: ClipWindow) => void
  onRemove?: () => void
  onReset?: () => void
  onOpenVod: (atSeconds: number) => void
}

export function MarkerRow(props: MarkerRowProps): ReactNode {
  const { marker, index, window, vodDuration, checked, onToggle, onChangeWindow, onRemove, onReset, onOpenVod } = props
  const max = vodDuration > 0 ? vodDuration : undefined

  const shift = (delta: number): void => {
    const start = Math.max(0, (window.startSec ?? 0) + delta)
    const length = window.endSec - window.startSec
    const end = max ? Math.min(max, start + length) : start + length
    onChangeWindow({ startSec: start, endSec: Math.max(start + 1, end) })
  }

  const setStart = (value: number): void => {
    const start = Math.min(value, Math.max(0, window.endSec - 1))
    onChangeWindow({ ...window, startSec: Math.max(0, start) })
  }

  const setEnd = (value: number): void => {
    const min = window.startSec + 1
    const end = max ? Math.min(max, value) : value
    onChangeWindow({ ...window, endSec: Math.max(min, end) })
  }

  const reset = (): void => onReset?.()

  const clipLength = Math.max(0, window.endSec - window.startSec)
  const nearEnd = max !== undefined && max > 0 && marker.positionSec > max - 5

  return (
    <div className={`marker-row ${checked ? 'is-checked' : ''}`}>
      <label className="marker-check">
        <input type="checkbox" checked={checked} onChange={(e) => onToggle(e.target.checked)} />
      </label>

      <div className="marker-main">
        <div className="marker-title">
          <button type="button" className="marker-time" onClick={() => onOpenVod(marker.positionSec)} title="Open this moment on Twitch">
            {timecode(marker.positionSec)}
          </button>
          <span className="marker-desc">{marker.description || `Marker ${index + 1}`}</span>
          {marker.source === 'manual' ? <span className="tag">manual</span> : null}
          {nearEnd ? <span className="tag tag-warn">near end of VOD</span> : null}
        </div>
        <div className="marker-sub">
          <span className="muted small">
            clip {shortDuration(clipLength)} · {timecode(window.startSec)} → {timecode(window.endSec)}
          </span>
        </div>
      </div>

      <div className="marker-controls">
        <div className="time-fields">
          <label className="time-field">
            <span>in</span>
            <TimeInput value={window.startSec} onChange={setStart} max={max} ariaLabel="Clip start" />
          </label>
          <label className="time-field">
            <span>out</span>
            <TimeInput value={window.endSec} onChange={setEnd} max={max} ariaLabel="Clip end" />
          </label>
        </div>
        <div className="nudge-group">
          <Button size="sm" variant="subtle" onClick={() => shift(-5)} title="Shift clip 5s earlier">
            −5s
          </Button>
          <Button size="sm" variant="subtle" onClick={() => shift(-1)} title="Shift clip 1s earlier">
            −1s
          </Button>
          <Button size="sm" variant="subtle" onClick={() => shift(1)} title="Shift clip 1s later">
            +1s
          </Button>
          <Button size="sm" variant="subtle" onClick={() => shift(5)} title="Shift clip 5s later">
            +5s
          </Button>
        </div>
        <div className="marker-actions">
          <Button size="sm" variant="ghost" onClick={reset} title="Restore the default clip window">
            reset
          </Button>
          {onRemove ? (
            <Button size="sm" variant="ghost" onClick={onRemove} title="Delete this manual marker">
              delete
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

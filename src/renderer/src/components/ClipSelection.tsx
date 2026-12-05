import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { Marker, Settings, Vod } from '@shared/types'
import { shortDuration, timecode } from '../format'
import { customFields, type ClipDraft, type PublishDefaults } from '../publishDrafts'
import { Button, Empty, Field, Spinner, Toggle } from './ui'

interface ClipSelectionProps {
  vods: Vod[]
  vodId: string | null
  onSelectVod: (id: string) => void
  onRefreshVods: () => void
  vodsBusy: boolean
  markers: Marker[]
  markersLoading: boolean
  drafts: ClipDraft[]
  defaults: PublishDefaults
  settings: Settings
  onToggle: (key: string, selected: boolean) => void
  onToggleAll: (selected: boolean) => void
  onExpand: (key: string) => void
  onOverride: (key: string, field: 'title' | 'caption' | 'tags', value: string | undefined) => void
  onAddFile: () => void
}

export function ClipSelection(props: ClipSelectionProps): ReactNode {
  const { vods, vodId, markers, drafts, defaults, settings } = props
  const [search, setSearch] = useState('')

  const selected = drafts.filter((draft) => draft.selected)
  const totalSeconds = selected.reduce((total, draft) => total + draft.durationSec, 0)

  const filteredVods = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return vods
    return vods.filter((vod) => vod.title.toLowerCase().includes(query))
  }, [vods, search])

  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>1 · Clips of a broadcast</h2>
          <p className="muted small">
            Every marker on the chosen broadcast is one clip. Tick the ones to publish; each clip can override the
            default title, caption or tags.
          </p>
        </div>
        <div className="row">
          <Button size="sm" variant="ghost" onClick={props.onRefreshVods} disabled={props.vodsBusy}>
            {props.vodsBusy ? 'Refreshing…' : 'Refresh broadcasts'}
          </Button>
          <Button size="sm" variant="subtle" onClick={props.onAddFile}>
            Choose a file…
          </Button>
        </div>
      </header>

      <div className="clip-source-row">
        <Field label="Broadcast">
          <select
            className="input"
            value={vodId ?? ''}
            onChange={(event) => props.onSelectVod(event.target.value)}
          >
            <option value="">Select a broadcast…</option>
            {filteredVods.map((vod) => (
              <option key={vod.id} value={vod.id}>
                {vod.title} · {new Date(vod.createdAt).toLocaleDateString()} · {vod.durationSec ? shortDuration(vod.durationSec) : '—'}
              </option>
            ))}
          </select>
        </Field>
        {vods.length > 8 ? (
          <Field label="Find a broadcast">
            <input className="input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Filter by title…" />
          </Field>
        ) : null}
      </div>

      <div className="clip-list-head">
        <div className="row">
          <Button size="sm" variant="ghost" onClick={() => props.onToggleAll(true)} disabled={drafts.length === 0}>
            Select all
          </Button>
          <Button size="sm" variant="ghost" onClick={() => props.onToggleAll(false)} disabled={drafts.length === 0}>
            Select none
          </Button>
        </div>
        <span className="muted small">
          {selected.length} of {drafts.length} selected{selected.length > 0 ? ` · ${shortDuration(totalSeconds)} of clips` : ''}
          {markers.length > 0 ? ` · ${markers.length} marker${markers.length === 1 ? '' : 's'} on this broadcast` : ''}
        </span>
      </div>

      {props.markersLoading ? <Spinner label="Loading the broadcast's markers…" /> : null}

      {!props.markersLoading && drafts.length === 0 ? (
        <Empty
          icon="◍"
          title={vodId ? 'No markers on this broadcast' : 'Pick a broadcast'}
          body={
            vodId
              ? 'This VOD has no Twitch markers. Add markers in Broadcasts, or use “Choose a file…”.'
              : 'Choose a past broadcast above — its stream markers become the clips. You can also add a finished file directly.'
          }
        />
      ) : null}

      <div className="clip-rows">
        {drafts.map((draft) => {
          const custom = customFields(draft)
          return (
            <div key={draft.key} className={`clip-row-card ${draft.selected ? 'is-selected' : ''}`}>
              <div className="clip-row-main">
                <input
                  type="checkbox"
                  checked={draft.selected}
                  onChange={(event) => props.onToggle(draft.key, event.target.checked)}
                  aria-label={`Select ${draft.label}`}
                />
                <div className="clip-row-text">
                  <span className="clip-row-title" title={draft.label}>
                    {draft.label}
                  </span>
                  <span className="muted xs">
                    clip {shortDuration(draft.durationSec)} · {timecode(draft.startSec)} → {timecode(draft.endSec)}
                    {draft.filePath ? ' · file' : ' · from marker'}
                  </span>
                </div>
                <div className="clip-row-tags">
                  {custom.length > 0 ? <span className="tag">{custom.join(' + ')} custom</span> : null}
                  <Button size="sm" variant="ghost" onClick={() => props.onExpand(draft.key)}>
                    {draft.expanded ? 'hide' : 'customise'}
                  </Button>
                </div>
              </div>

              {draft.expanded ? (
                <div className="clip-overrides">
                  <OverrideField
                    label="YouTube title"
                    value={draft.overrides.title}
                    defaultValue={defaults.title || '(from the caption)'}
                    onChange={(value) => props.onOverride(draft.key, 'title', value)}
                    placeholder="Title for this clip only"
                    maxLength={100}
                  />
                  <OverrideField
                    label="Caption / description"
                    value={draft.overrides.caption}
                    defaultValue={defaults.caption || '(empty)'}
                    onChange={(value) => props.onOverride(draft.key, 'caption', value)}
                    placeholder="Caption for this clip only"
                    maxLength={5000}
                    multiline
                  />
                  <OverrideField
                    label="YouTube tags"
                    value={draft.overrides.tags}
                    defaultValue={defaults.tags || '(none)'}
                    onChange={(value) => props.onOverride(draft.key, 'tags', value)}
                    placeholder="shorts, clutch"
                    maxLength={300}
                  />
                  <p className="muted xs">
                    Unticked fields use the defaults set in step 2{settings.defaultLeadSec + settings.defaultTailSec > 0 ? '' : ''}.
                  </p>
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function OverrideField(props: {
  label: string
  value: string | undefined
  defaultValue: string
  onChange: (value: string | undefined) => void
  placeholder: string
  maxLength: number
  multiline?: boolean
}): ReactNode {
  const isCustom = props.value !== undefined
  return (
    <div className="override-field">
      <div className="override-head">
        <span className="override-label">{props.label}</span>
        <Toggle
          checked={isCustom}
          onChange={(checked) => props.onChange(checked ? '' : undefined)}
          label={isCustom ? 'custom' : 'uses default'}
        />
      </div>
      {isCustom ? (
        props.multiline ? (
          <textarea
            className="input textarea"
            rows={3}
            value={props.value ?? ''}
            onChange={(event) => props.onChange(event.target.value)}
            placeholder={props.placeholder}
            maxLength={props.maxLength}
          />
        ) : (
          <input
            className="input"
            value={props.value ?? ''}
            onChange={(event) => props.onChange(event.target.value)}
            placeholder={props.placeholder}
            maxLength={props.maxLength}
          />
        )
      ) : (
        <div className="override-default" title={props.defaultValue}>
          {props.defaultValue}
        </div>
      )}
    </div>
  )
}

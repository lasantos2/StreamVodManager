import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { ClipFormatChoice, Marker, Settings, SocialPlatform, Vod } from '@shared/types'
import { deriveTitle } from '@core/publish/plans.mts'
import { shortDuration, timecode } from '../format'
import { customFields, windowChanged, withWindow, type ClipDraft, type PublishDefaults } from '../publishDrafts'
import { BulkNaming, type BulkValues } from './BulkNaming'
import { Button, Empty, Field, Spinner } from './ui'
import { TimeInput } from './TimeInput'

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
  activePlatforms: SocialPlatform[]
  onUpdate: (key: string, patch: Partial<ClipDraft>) => void
  onToggleAll: (selected: boolean) => void
  onAddFile: () => void
  onApplyBulk: (values: BulkValues) => void
}

const FORMAT_LABEL: Record<ClipFormatChoice, string> = {
  shorts: 'Shorts 9:16',
  full: 'Full video',
  both: 'Both'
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

  const defaultTitle = defaults.title.trim() ? defaults.title : deriveTitle(defaults.caption)
  const instagramActive = props.activePlatforms.includes('instagram')

  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>2 · Clips of a broadcast</h2>
          <p className="muted small">
            Every marker on the chosen broadcast is one clip. Tick the ones to publish; expand a clip to set its own
            window, title, description, tags and format — every change is saved for that clip.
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
          <select className="input" value={vodId ?? ''} onChange={(event) => props.onSelectVod(event.target.value)}>
            <option value="">Select a broadcast…</option>
            {filteredVods.map((vod) => (
              <option key={vod.id} value={vod.id}>
                {vod.title} · {new Date(vod.createdAt).toLocaleDateString()} ·{' '}
                {vod.durationSec ? shortDuration(vod.durationSec) : '—'}
              </option>
            ))}
          </select>
        </Field>
        {vods.length > 8 ? (
          <Field label="Find a broadcast">
            <input
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Filter by title…"
            />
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
          {selected.length} of {drafts.length} selected
          {selected.length > 0 ? ` · ${shortDuration(totalSeconds)} of clips` : ''}
          {markers.length > 0 ? ` · ${markers.length} marker${markers.length === 1 ? '' : 's'} on this broadcast` : ''}
        </span>
      </div>

      <BulkNaming selected={selected} onApply={props.onApplyBulk} />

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
          const isFile = Boolean(draft.filePath)
          const update = (patch: Partial<ClipDraft>): void => props.onUpdate(draft.key, patch)
          const setOverride = (field: 'title' | 'caption' | 'tags', value: string): void => {
            const overrides = { ...draft.overrides }
            if (value === '') delete overrides[field]
            else overrides[field] = value
            update({ overrides })
          }
          const shift = (delta: number): void => {
            update(withWindow(draft, draft.startSec + delta, draft.endSec + delta))
          }

          return (
            <div key={draft.key} className={`clip-row-card ${draft.selected ? 'is-selected' : ''}`}>
              <div className="clip-row-main">
                <input
                  type="checkbox"
                  checked={draft.selected}
                  onChange={(event) => update({ selected: event.target.checked })}
                  aria-label={`Select ${draft.label}`}
                />
                <div className="clip-row-text">
                  <span className="clip-row-title" title={draft.label}>
                    {draft.label}
                  </span>
                  <span className="muted xs">
                    {timecode(draft.startSec)} → {timecode(draft.endSec)} · {shortDuration(draft.durationSec)}
                    {' · '}
                    {isFile ? 'file, uploaded as-is' : FORMAT_LABEL[draft.formats]}
                    {draft.saved ? ' · saved' : ''}
                  </span>
                </div>
                <div className="clip-row-tags">
                  {windowChanged(draft) ? <span className="tag">custom timing</span> : null}
                  {isFile ? null : draft.formats !== 'shorts' ? <span className="tag">{draft.formats}</span> : null}
                  {custom.length > 0 ? <span className="tag">{custom.join(' + ')} custom</span> : null}
                  <Button size="sm" variant="ghost" onClick={() => update({ expanded: !draft.expanded })}>
                    {draft.expanded ? 'hide' : 'customise'}
                  </Button>
                </div>
              </div>

              {draft.expanded ? (
                <div className="clip-overrides">
                  <div className="clip-window">
                    <label className="time-field">
                      <span>in</span>
                      <TimeInput
                        value={draft.startSec}
                        onChange={(value) => update(withWindow(draft, value, draft.endSec))}
                        max={draft.vodDurationSec || undefined}
                        ariaLabel="Clip start"
                      />
                    </label>
                    <label className="time-field">
                      <span>out</span>
                      <TimeInput
                        value={draft.endSec}
                        onChange={(value) => update(withWindow(draft, draft.startSec, value))}
                        max={draft.vodDurationSec || undefined}
                        ariaLabel="Clip end"
                      />
                    </label>
                    <div className="nudge-group">
                      <Button size="sm" variant="subtle" onClick={() => shift(-5)} title="Move the clip 5 s earlier">
                        −5s
                      </Button>
                      <Button size="sm" variant="subtle" onClick={() => shift(-1)} title="Move the clip 1 s earlier">
                        −1s
                      </Button>
                      <Button size="sm" variant="subtle" onClick={() => shift(1)} title="Move the clip 1 s later">
                        +1s
                      </Button>
                      <Button size="sm" variant="subtle" onClick={() => shift(5)} title="Move the clip 5 s later">
                        +5s
                      </Button>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => update(withWindow(draft, draft.markerStartSec, draft.markerEndSec))}
                    >
                      reset timing
                    </Button>
                    <span className="muted xs">{shortDuration(draft.durationSec)} clip</span>
                  </div>

                  {isFile ? (
                    <p className="muted xs">A chosen file is uploaded as it is — the window above is informational.</p>
                  ) : (
                    <div className="format-choice">
                      <span className="format-choice-label">Upload as</span>
                      {(['shorts', 'full', 'both'] as ClipFormatChoice[]).map((choice) => (
                        <button
                          key={choice}
                          type="button"
                          className={`format-option ${draft.formats === choice ? 'is-on' : ''}`}
                          onClick={() => update({ formats: choice })}
                        >
                          {FORMAT_LABEL[choice]}
                        </button>
                      ))}
                      <span className="muted xs">
                        {draft.formats === 'shorts'
                          ? 'One 9:16 short per platform.'
                          : draft.formats === 'full'
                            ? 'One landscape video per platform (Instagram cannot).'
                            : 'A short and the full landscape video — two uploads per platform.'}
                      </span>
                    </div>
                  )}

                  {!isFile && instagramActive && draft.formats === 'full' ? (
                    <p className="small text-warn">
                      Instagram only publishes 9:16 shorts — this clip needs Shorts or Both, or Instagram switched off.
                    </p>
                  ) : null}

                  <Field label="Title" hint={`Defaults to “${defaultTitle || 'the caption'}”.`}>
                    <div className="input-row">
                      <input
                        className="input"
                        value={draft.overrides.title ?? ''}
                        placeholder={defaultTitle || 'Uses the caption'}
                        maxLength={100}
                        onChange={(event) => setOverride('title', event.target.value)}
                      />
                      {draft.overrides.title !== undefined ? (
                        <Button size="sm" variant="ghost" onClick={() => setOverride('title', '')}>
                          use default
                        </Button>
                      ) : null}
                    </div>
                  </Field>

                  <Field label="Description / caption" hint="Empty = the batch default caption.">
                    <div className="input-row">
                      <textarea
                        className="input textarea"
                        rows={3}
                        value={draft.overrides.caption ?? ''}
                        placeholder={defaults.caption || 'Uses the batch caption'}
                        maxLength={5000}
                        onChange={(event) => setOverride('caption', event.target.value)}
                      />
                      {draft.overrides.caption !== undefined ? (
                        <Button size="sm" variant="ghost" onClick={() => setOverride('caption', '')}>
                          use default
                        </Button>
                      ) : null}
                    </div>
                  </Field>

                  <Field label="Tags" hint="Empty = the batch default tags.">
                    <div className="input-row">
                      <input
                        className="input"
                        value={draft.overrides.tags ?? ''}
                        placeholder={defaults.tags || 'Uses the batch tags'}
                        maxLength={300}
                        onChange={(event) => setOverride('tags', event.target.value)}
                      />
                      {draft.overrides.tags !== undefined ? (
                        <Button size="sm" variant="ghost" onClick={() => setOverride('tags', '')}>
                          use default
                        </Button>
                      ) : null}
                    </div>
                  </Field>

                  <p className="muted xs">
                    Saved for this clip (broadcast {vodId ?? '—'}
                    {isFile ? '' : `, marker at ${timecode(draft.markerPositionSec)}`}) and remembered the next time you
                    open it.
                    {settings.defaultLeadSec + settings.defaultTailSec > 0 ? '' : ''}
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

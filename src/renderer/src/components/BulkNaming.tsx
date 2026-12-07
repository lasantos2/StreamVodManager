import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { applyNameTemplate, formatTimecode } from '@core/publish/clips.mts'
import type { ClipDraft } from '../publishDrafts'
import { shortDuration } from '../format'
import { Button, Field } from './ui'

export interface BulkValues {
  baseTitle: string
  suffix: string
  caption: string
  tags: string
}

interface BulkNamingProps {
  selected: ClipDraft[]
  onApply: (values: BulkValues) => void
}

const DEFAULT_SUFFIX = '#{n} — {time}'

/** “Name several clips at once”: one base plus a suffix template with tokens. */
export function BulkNaming(props: BulkNamingProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [baseTitle, setBaseTitle] = useState('')
  const [suffix, setSuffix] = useState(DEFAULT_SUFFIX)
  const [caption, setCaption] = useState('')
  const [tags, setTags] = useState('')

  const preview = useMemo(() => {
    const template = `${baseTitle} ${suffix}`.trim()
    return props.selected.slice(0, 12).map((draft, index) => ({
      key: draft.key,
      label: draft.label,
      title: applyNameTemplate(template, {
        n: index + 1,
        time: formatTimecode(draft.markerPositionSec),
        desc: draft.description ?? ''
      })
    }))
  }, [props.selected, baseTitle, suffix])

  const nothingToApply = !baseTitle.trim() && !suffix.trim() && !caption.trim() && !tags.trim()

  if (!open) {
    return (
      <div className="bulk-naming collapsed">
        <Button size="sm" variant="subtle" onClick={() => setOpen(true)}>
          Name several clips at once…
        </Button>
        <span className="muted xs">
          Give the {props.selected.length} selected clip{props.selected.length === 1 ? '' : 's'} a common title plus a
          numbered suffix and shared description/tags.
        </span>
      </div>
    )
  }

  return (
    <div className="bulk-naming">
      <div className="bulk-head">
        <div>
          <strong>Name several clips at once</strong>
          <p className="muted xs">
            Applies to the {props.selected.length} selected clip{props.selected.length === 1 ? '' : 's'}. Tokens:
            <code>{'{n}'}</code> number, <code>{'{time}'}</code> marker time, <code>{'{desc}'}</code> marker
            description. Empty fields leave that value alone.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          close
        </Button>
      </div>

      <div className="grid-2">
        <Field label="Common title">
          <input
            className="input"
            value={baseTitle}
            onChange={(event) => setBaseTitle(event.target.value)}
            placeholder="Ranked grind clutch"
            maxLength={80}
          />
        </Field>
        <Field label="Suffix template">
          <input
            className="input"
            value={suffix}
            onChange={(event) => setSuffix(event.target.value)}
            placeholder={DEFAULT_SUFFIX}
            maxLength={80}
          />
        </Field>
        <Field label="Common description (caption)">
          <input
            className="input"
            value={caption}
            onChange={(event) => setCaption(event.target.value)}
            placeholder="Full highlight from the stream #shorts"
            maxLength={500}
          />
        </Field>
        <Field label="Common tags">
          <input
            className="input"
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            placeholder="shorts, valorant, clutch"
            maxLength={200}
          />
        </Field>
      </div>

      {preview.length > 0 ? (
        <div className="bulk-preview">
          <div className="muted xs">Preview</div>
          <ul>
            {preview.map((entry) => (
              <li key={entry.key}>
                <span className="bulk-preview-title" title={entry.title}>
                  {entry.title || '(empty)'}
                </span>
                <span className="muted xs">{entry.label}</span>
              </li>
            ))}
          </ul>
          {props.selected.length > preview.length ? (
            <div className="muted xs">…and {props.selected.length - preview.length} more</div>
          ) : null}
        </div>
      ) : null}

      <div className="row">
        <Button
          size="sm"
          variant="primary"
          disabled={props.selected.length === 0 || nothingToApply}
          onClick={() => props.onApply({ baseTitle, suffix, caption, tags })}
        >
          Apply to {props.selected.length} clip{props.selected.length === 1 ? '' : 's'}
        </Button>
        <Button
          size="sm"
          variant="subtle"
          onClick={() => {
            props.onApply({ baseTitle, suffix, caption, tags })
            setOpen(false)
          }}
          disabled={props.selected.length === 0 || nothingToApply}
        >
          Apply and close
        </Button>
        <span className="muted xs">
          Longest selected clip: {shortDuration(Math.max(0, ...props.selected.map((draft) => draft.durationSec)))}
        </span>
      </div>
    </div>
  )
}

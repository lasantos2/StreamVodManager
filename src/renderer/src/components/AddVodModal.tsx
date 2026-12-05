import { useState } from 'react'
import type { ReactNode } from 'react'
import type { Vod } from '@shared/types'
import { api, errorMessage } from '../api'
import { Button, Field, Modal } from './ui'

interface AddVodModalProps {
  onClose: () => void
  onAdded: (vod: Vod) => void
}

export function AddVodModal({ onClose, onAdded }: AddVodModalProps): ReactNode {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (): Promise<void> => {
    if (!url.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const vod = await api.vods.addByUrl(url.trim())
      onAdded(vod)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Add a VOD by link"
      subtitle="Any public Twitch past broadcast works, yours or somebody else's. Markers can be added by hand."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!url.trim() || busy}>
            {busy ? 'Reading VOD…' : 'Add VOD'}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Field label="Twitch VOD" hint="Example: https://www.twitch.tv/videos/2100000000 — or just the id.">
          <input
            className="input"
            autoFocus
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://www.twitch.tv/videos/…"
            spellCheck={false}
          />
        </Field>
        {error ? <p className="small text-bad">{error}</p> : null}
      </form>
    </Modal>
  )
}

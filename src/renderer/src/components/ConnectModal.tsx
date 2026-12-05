import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { AuthState, DeviceFlow } from '@shared/types'
import { api, errorMessage } from '../api'
import { Button, Modal, Pill, Spinner } from './ui'

interface ConnectModalProps {
  onClose: () => void
  onConnected: (auth: AuthState) => void
}

export function ConnectModal({ onClose, onConnected }: ConnectModalProps): ReactNode {
  const [flow, setFlow] = useState<DeviceFlow | null>(null)
  const [phase, setPhase] = useState<'starting' | 'waiting' | 'connected' | 'error'>('starting')
  const [message, setMessage] = useState<string>('')
  const [interval, setIntervalSec] = useState(5)
  const [copied, setCopied] = useState(false)
  const polling = useRef(false)

  useEffect(() => {
    let alive = true
    api.auth
      .start()
      .then((next) => {
        if (!alive) return
        setFlow(next)
        setIntervalSec(Math.max(2, next.interval || 5))
        setPhase('waiting')
      })
      .catch((err) => {
        if (!alive) return
        setPhase('error')
        setMessage(errorMessage(err))
      })
    return () => {
      alive = false
    }
  }, [])

  const poll = useCallback(async () => {
    if (!flow || polling.current) return
    polling.current = true
    try {
      const result = await api.auth.poll(flow.deviceCode)
      if (result.status === 'connected') {
        setPhase('connected')
        setMessage(`Signed in as ${result.auth.user?.displayName ?? result.auth.user?.login ?? 'your account'}`)
        onConnected(result.auth)
        setTimeout(onClose, 900)
      } else if (result.status === 'slow_down') {
        setIntervalSec((current) => current + 5)
      } else if (result.status === 'expired' || result.status === 'denied') {
        setPhase('error')
        setMessage(result.message)
      }
    } catch (err) {
      setPhase('error')
      setMessage(errorMessage(err))
    } finally {
      polling.current = false
    }
  }, [flow, onConnected, onClose])

  useEffect(() => {
    if (!flow || phase !== 'waiting') return
    const timer = window.setInterval(() => void poll(), interval * 1000)
    return () => window.clearInterval(timer)
  }, [flow, phase, interval, poll])

  const copyCode = async (): Promise<void> => {
    if (!flow) return
    try {
      await navigator.clipboard.writeText(flow.userCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard can be blocked; the code is visible anyway */
    }
  }

  return (
    <Modal
      title="Connect Twitch"
      subtitle="Approve the code on Twitch, then come back — this window closes itself."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {phase === 'waiting' && flow ? (
            <Button variant="primary" onClick={() => void api.openExternal(flow.verificationUri)}>
              Open twitch.tv/activate
            </Button>
          ) : null}
        </>
      }
    >
      {phase === 'starting' ? <Spinner label="Asking Twitch for a code…" /> : null}

      {flow && phase !== 'error' ? (
        <div className="connect-body">
          <p className="muted small">1. Open the Twitch activation page</p>
          <Button variant="subtle" onClick={() => void api.openExternal(flow.verificationUri)}>
            {flow.verificationUri.replace(/^https?:\/\//, '')}
          </Button>

          <p className="muted small">2. Enter this code</p>
          <button type="button" className="device-code" onClick={() => void copyCode()} title="Click to copy">
            {flow.userCode}
          </button>
          <span className="muted small">{copied ? 'copied!' : 'click the code to copy'}</span>

          <p className="muted small">3. Approve access for “user:read:broadcast” (needed to read your stream markers)</p>

          <div className="connect-status">
            {phase === 'connected' ? (
              <Pill tone="ok">connected</Pill>
            ) : (
              <>
                <Spinner label="waiting for approval…" />
                <Button size="sm" variant="ghost" onClick={() => void poll()}>
                  check now
                </Button>
              </>
            )}
          </div>
          {message ? <p className="small muted">{message}</p> : null}
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className="stack">
          <p className="text-bad">{message}</p>
          <p className="muted small">
            If this keeps happening, check that the Client ID in Settings belongs to an app with the Device Code grant enabled (it is on by default).
          </p>
        </div>
      ) : null}
    </Modal>
  )
}

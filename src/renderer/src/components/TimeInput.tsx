import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { clamp, parseTimecode, timecode } from '../format'

interface TimeInputProps {
  value: number
  onChange: (seconds: number) => void
  max?: number
  ariaLabel?: string
  className?: string
}

/** Text field that accepts "83", "1:23" or "0:01:23" and commits on blur/Enter. */
export function TimeInput({ value, onChange, max, ariaLabel, className = '' }: TimeInputProps): ReactNode {
  const [text, setText] = useState(() => timecode(value, true))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) setText(timecode(value, true))
  }, [value, focused])

  const commit = (raw: string): void => {
    const parsed = parseTimecode(raw)
    if (parsed === null) {
      setText(timecode(value, true))
      return
    }
    const next = clamp(Math.round(parsed), 0, max ?? Number.MAX_SAFE_INTEGER)
    setText(timecode(next, true))
    if (next !== value) onChange(next)
  }

  return (
    <input
      className={`time-input ${className}`.trim()}
      value={text}
      aria-label={ariaLabel}
      spellCheck={false}
      onFocus={(e) => {
        setFocused(true)
        e.currentTarget.select()
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={(e) => {
        setFocused(false)
        commit(e.target.value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setText(timecode(value, true))
          e.currentTarget.blur()
        }
      }}
    />
  )
}

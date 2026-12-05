import type { ReactNode } from 'react'
import type { Toast } from '@shared/api'

export interface ToastItem extends Toast {
  id: number
}

const ICONS: Record<Toast['kind'], string> = {
  info: 'i',
  success: '✓',
  error: '!'
}

export function Toasts(props: { items: ToastItem[]; onDismiss: (id: number) => void }): ReactNode {
  if (props.items.length === 0) return null
  return (
    <div className="toasts" role="status" aria-live="polite">
      {props.items.map((item) => (
        <div key={item.id} className={`toast toast-${item.kind}`}>
          <span className="toast-icon">{ICONS[item.kind]}</span>
          <span className="toast-text">{item.message}</span>
          <button type="button" className="toast-close" onClick={() => props.onDismiss(item.id)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      ))}
    </div>
  )
}

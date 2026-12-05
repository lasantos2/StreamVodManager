import type { ButtonHTMLAttributes, ReactNode } from 'react'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'default' | 'ghost' | 'danger' | 'subtle'
  size?: 'sm' | 'md'
}

export function Button({ variant = 'default', size = 'md', className = '', children, ...rest }: ButtonProps): ReactNode {
  return (
    <button type="button" className={`btn btn-${variant} btn-${size} ${className}`.trim()} {...rest}>
      {children}
    </button>
  )
}

export function Toggle(props: { checked: boolean; onChange: (value: boolean) => void; label: string; hint?: string; disabled?: boolean }): ReactNode {
  const { checked, onChange, label, hint, disabled } = props
  return (
    <label className={`toggle ${disabled ? 'is-disabled' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
      <span className="toggle-text">
        <span className="toggle-label">{label}</span>
        {hint ? <span className="toggle-hint">{hint}</span> : null}
      </span>
    </label>
  )
}

export function Field(props: { label: string; hint?: string; children: ReactNode; htmlFor?: string }): ReactNode {
  return (
    <div className="field">
      <label className="field-label" htmlFor={props.htmlFor}>
        {props.label}
      </label>
      {props.children}
      {props.hint ? <p className="field-hint">{props.hint}</p> : null}
    </div>
  )
}

export function Modal(props: {
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}): ReactNode {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`modal ${props.wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={props.title}>
        <header className="modal-head">
          <div>
            <h2>{props.title}</h2>
            {props.subtitle ? <p className="muted small">{props.subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" onClick={props.onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="modal-body">{props.children}</div>
        {props.footer ? <footer className="modal-foot">{props.footer}</footer> : null}
      </div>
    </div>
  )
}

export function Pill(props: { tone: 'ok' | 'warn' | 'bad' | 'muted' | 'accent'; children: ReactNode }): ReactNode {
  return <span className={`pill pill-${props.tone}`}>{props.children}</span>
}

export function Progress(props: { value: number; indeterminate?: boolean }): ReactNode {
  return (
    <div className={`progress ${props.indeterminate ? 'is-indeterminate' : ''}`}>
      <div className="progress-fill" style={{ width: `${Math.min(100, Math.max(0, props.value))}%` }} />
    </div>
  )
}

export function Empty(props: { icon?: string; title: string; body?: ReactNode; action?: ReactNode }): ReactNode {
  return (
    <div className="empty">
      {props.icon ? <div className="empty-icon">{props.icon}</div> : null}
      <h3>{props.title}</h3>
      {props.body ? <p className="muted">{props.body}</p> : null}
      {props.action ? <div className="empty-action">{props.action}</div> : null}
    </div>
  )
}

export function Spinner(props: { label?: string }): ReactNode {
  return (
    <span className="spinner-row">
      <span className="spinner" aria-hidden="true" />
      {props.label ? <span className="muted small">{props.label}</span> : null}
    </span>
  )
}

export function Section(props: { title: string; description?: string; children: ReactNode; aside?: ReactNode }): ReactNode {
  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>{props.title}</h2>
          {props.description ? <p className="muted small">{props.description}</p> : null}
        </div>
        {props.aside}
      </header>
      <div className="card-body">{props.children}</div>
    </section>
  )
}

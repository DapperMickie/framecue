import * as Dialog from '@radix-ui/react-dialog'
import { CaretDownIcon, SpinnerGapIcon, WarningCircleIcon, XIcon } from './icons'
import type { ReactNode, SelectHTMLAttributes } from 'react'
import { shortcutParts } from '../shared/shortcuts'

export function Modal({
  title,
  subtitle,
  close,
  children,
  wide = false,
  busy = false,
}: {
  title: string
  subtitle?: string
  close: () => void
  children: ReactNode
  wide?: boolean
  busy?: boolean
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className={`modal${wide ? ' wide' : ''}`}
          aria-describedby={subtitle ? 'dialog-description' : undefined}
        >
          <div className="modal-top">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="icon" aria-label="Close dialog" disabled={busy}>
                <XIcon />
              </button>
            </Dialog.Close>
          </div>
          {subtitle && (
            <Dialog.Description id="dialog-description" className="subtitle">
              {subtitle}
            </Dialog.Description>
          )}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function Select({ children, className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={`select ${className}`}>
      <select {...props}>{children}</select>
      <CaretDownIcon size={14} weight="bold" />
    </div>
  )
}

export function Toggle({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: () => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      className="switch"
      disabled={disabled}
      onClick={onChange}
    >
      <span />
    </button>
  )
}

export function Notice({ children, close }: { children: ReactNode; close?: () => void }) {
  return (
    <div role="alert" className="notice">
      <WarningCircleIcon size={18} />
      <span>{children}</span>
      {close && (
        <button className="icon" aria-label="Dismiss" onClick={close}>
          <XIcon size={16} />
        </button>
      )}
    </div>
  )
}

export function Spinner() {
  return <SpinnerGapIcon size={18} className="spinner" />
}

export function Shortcut({ mac, shortcut }: { mac: boolean; shortcut: string }) {
  return (
    <div className="keys" title="Start or stop from any app">
      {shortcutParts(shortcut, mac).map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </div>
  )
}

export function LocalFile({ children }: { children: ReactNode }) {
  return (
    <div className="local-path" title={typeof children === 'string' ? children : undefined}>
      {children}
    </div>
  )
}

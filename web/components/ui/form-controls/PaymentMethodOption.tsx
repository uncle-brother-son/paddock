import type { ReactNode } from 'react'

import { Radio } from './Radio'

type PaymentMethodOptionProps = {
  /** The radio group's name: one group for the ways to pay. */
  name: string
  value: string
  selected: boolean
  onSelect: () => void
  /** Its words, in Copy 14 ("Card"): they are its name, and a press on them chooses it. */
  children: ReactNode
  className?: string
  /**
   * W90a: the payment marks at its right (Figma's "Payment types": PaymentMethodIcons 4px apart in a 20px row, which
   * they overhang, as the checkout's phone options and the saved card draw them). Pictures only: the words name it.
   */
  marks?: ReactNode
}

/**
 * Figma "PaymentMethodOption" (03 UI, 956:16243): one way to pay, the whole width of what holds it. Figma's Radio and,
 * 12px from it, its words in Copy 14 and Text/Primary, with 16px all round, on Surface/Card (State=not selected) or,
 * once chosen, Surface/Card Selected (State=selected). Under a mouse (State=hover, WQ80) one not chosen is Surface/Card
 * Selected too, its Radio still unchosen. Its corners are square, as drawn: the options stand one on another.
 *
 * The whole row is the radio's label, so a press anywhere on it chooses it. W90d2 (WQ175): it has no disabled state
 * (Figma draws none): a way to pay the device hasn't is not drawn at all (the greyed one W90b added is gone).
 */
export function PaymentMethodOption({ name, value, selected, onSelect, children, className, marks = null }: PaymentMethodOptionProps) {
  const fill = selected ? 'bg-surface-card-selected' : 'bg-surface-card hover:bg-surface-card-selected'
  return (
    <label data-payment-method="" className={`flex cursor-pointer items-center gap-12 p-16 transition-colors duration-short ease-smooth ${fill} ${className ?? ''}`}>
      <Radio name={name} value={value} checked={selected} onChange={onSelect} />
      <span className="min-w-0 flex-1 text-copy-14 text-text-primary">{children}</span>
      {marks !== null ? (
        <span aria-hidden="true" className="flex h-20 shrink-0 items-center gap-4">
          {marks}
        </span>
      ) : null}
    </label>
  )
}

'use client'

import type { FormEvent } from 'react'

import { Attribute } from '@/components/ui/tags/Attribute'
import { InputWithSubmit } from '@/components/ui/form-controls/InputWithSubmit'
import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'

/** A code applied, as the chips and the lines under them show it: the code (a gift card's masked), and a gift card's line. */
export type AppliedCode = { code: string; chip: string; line: string | null }

export type DiscountGiftCardFieldProps = {
  value: string
  onValue: (value: string) => void
  /** Apply what is typed. */
  onApply: () => void
  /** State=applying: the code is being checked (the Worker's quote). */
  applying: boolean
  /** State=error: the Worker's words for the code just tried. */
  error: string | null
  /** State=applied: each code in use, in the order typed. */
  applied: readonly AppliedCode[]
  onRemove: (code: string) => void
  /** W92k: the field's own label, where only gift cards are taken (paying for a booking change). Left out, the checkout's. */
  label?: string
  /** W92k: one code at a time (a booking change takes one gift card): with one in use the field isn't drawn, and its chip's × brings it back. */
  single?: boolean
}

/**
 * Figma "DiscountGiftCardField" (05 Modules > Checkout, 1164:11832): one field for discount codes and gift cards (the
 * Worker says which: the checkout quote's `codes`), InputWithSubmit "Discount code or gift card". State=applying: the
 * arrow is the loading ring (WQ109) and "Checking code…" shows beneath, in Copy 12, muted. State=error: the field in
 * its error state and the Worker's words beneath (backend log 17). State=applied: the field empty again, each code as a
 * chip (Attribute) whose × takes it off, and for each gift card "Gift card ••••PKDS: £20 used - £30 left on this card".
 * A gift card's code is never shown whole: its chip is its last four (L12).
 */
export function DiscountGiftCardField({ value, onValue, onApply, applying, error, applied, onRemove, label = COPY.codeField, single = false }: DiscountGiftCardFieldProps) {
  const apply = (event: FormEvent) => {
    event.preventDefault()
    if (!applying && value.trim() !== '') onApply()
  }
  const lines = applied.flatMap((code) => (code.line ? [{ key: code.code, line: code.line }] : []))
  return (
    <div data-checkout-codes="" className="flex flex-col gap-8">
      {single && applied.length > 0 ? null : (
        <form onSubmit={apply} noValidate>
          <InputWithSubmit
            label={label}
            submitLabel={COPY.codeApply}
            value={value}
            onValue={onValue}
            error={applying ? null : error}
            sending={applying}
            sendingWords={COPY.checkingDiscount}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={40}
          />
        </form>
      )}
      {applying ? <p className="text-copy-12 text-text-muted-primary">{COPY.checkingDiscount}</p> : null}
      {applied.length > 0 ? (
        <div className="flex flex-wrap items-start gap-4">
          {applied.map((code) => (
            <Attribute key={code.code} onRemove={() => onRemove(code.code)} removeWord={COPY.removeCode}>
              {code.chip}
            </Attribute>
          ))}
        </div>
      ) : null}
      {lines.map(({ key, line }) => (
        <p key={key} className="text-copy-12 text-text-muted-primary">
          {line}
        </p>
      ))}
    </div>
  )
}

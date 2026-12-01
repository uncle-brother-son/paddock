'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'

import { fieldLook } from '@/lib/checkout/field-look'
import type { CardFieldChange, CardFieldName, MountedField, PaymentSeam } from '@/lib/checkout/payment-seam'

type StripeCardFieldProps = {
  seam: PaymentSeam
  field: CardFieldName
  /** Figma's prompt for the field ("Card number"): Stripe's own placeholder, and what the box shows until Stripe has drawn it. */
  prompt: string
  onChange: (change: CardFieldChange) => void
  onFocus: (focused: boolean) => void
  /** The field once mounted, for the box round it (a press on the box, or a CheckoutNotice link, puts focus in it). */
  handleRef: RefObject<MountedField | null>
}

/**
 * W90b (W89a plan L8): one of Stripe's split card fields, mounted in its box (PaymentMethods' StripeFieldBox, Figma's
 * Input). Stripe draws it in a frame of its own, so its look is read from the tokens here (lib/checkout/field-look.ts)
 * and handed over: Copy 14 in Text/Primary, the prompt in Text/Muted Primary, the site's font. What is typed goes to
 * Stripe and nowhere else: the page hears only whether the field is empty, whole or wrong.
 */
export function StripeCardField({ seam, field, prompt, onChange, onFocus, handleRef }: StripeCardFieldProps) {
  const holder = useRef<HTMLDivElement>(null)
  const [drawn, setDrawn] = useState(false)
  // The newest handlers, without mounting the field again each time the page draws.
  const latest = useRef({ onChange, onFocus })
  useEffect(() => {
    latest.current = { onChange, onFocus }
  })

  useEffect(() => {
    const box = holder.current
    if (!box) return
    // A box drawn afresh holds a new, empty field: whatever the page heard of the last one no longer stands.
    latest.current.onChange({ empty: true, complete: false, error: null })
    const mounted = seam.mountCardField(field, box, {
      placeholder: prompt,
      look: fieldLook(box),
      onReady: () => setDrawn(true),
      onChange: (change) => latest.current.onChange(change),
      onFocus: (focused) => latest.current.onFocus(focused),
    })
    handleRef.current = mounted
    return () => {
      handleRef.current = null
      mounted.unmount()
    }
  }, [seam, field, prompt, handleRef])

  return (
    <div className="relative">
      <div ref={holder} data-stripe-mount={field} className="text-copy-14 text-text-primary [text-box-trim:none]" />
      {drawn ? null : (
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center text-text-muted-primary">
          {prompt}
        </span>
      )}
    </div>
  )
}

'use client'

import { useId } from 'react'

import { Radio } from '@/components/ui/form-controls/Radio'
import { pounds } from '@/lib/shop/money'
import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'

export type ShippingOption = { method: 'standard' | 'express'; amount: string }

export type ShippingMethodProps = {
  /** The Worker's postage options with what each costs this order; none: Context=no. */
  options: readonly ShippingOption[]
  value: 'standard' | 'express'
  onChange: (method: 'standard' | 'express') => void
}

const NAMES = { standard: COPY.standard, express: COPY.express } as const

/**
 * Figma "ShippingMethod" (05 Modules > Checkout, 956:17754). Context=no: "Enter your shipping address to view
 * available shipping methods." on Surface/Card, 16px in. Context=yes: a ShippingOption per way to post it (Radio, the
 * name in Copy 14, its figure in Label 12 at the right, 16px in) stacked 2px apart on Surface/Card, the list's outer
 * corners rounded; a chosen one keeps the same fill (as drawn). Every figure is the Worker's (`delivery.options`):
 * "Free" at nothing, as the bag writes it.
 */
export function ShippingMethod({ options, value, onChange }: ShippingMethodProps) {
  const name = useId()
  const titleId = `${name}-title`
  return (
    <div data-checkout-shipping="" className="flex flex-col gap-16">
      <h3 id={titleId} className="text-label-12 text-text-primary">
        {COPY.shippingMethod}
      </h3>
      {options.length === 0 ? (
        <div className="rounded-s bg-surface-card p-16">
          <p className="text-copy-12 text-text-muted-primary">{COPY.shippingNeedsAddress}</p>
        </div>
      ) : (
        <div role="radiogroup" aria-labelledby={titleId} className="flex flex-col gap-2 overflow-clip rounded-s">
          {options.map((option) => (
            <label key={option.method} className="flex cursor-pointer items-center gap-12 bg-surface-card p-16">
              <Radio name={name} value={option.method} checked={value === option.method} onChange={() => onChange(option.method)} />
              <span className="min-w-0 flex-1 text-copy-14 text-text-primary">{NAMES[option.method]}</span>
              <span className="shrink-0 text-label-12 whitespace-nowrap text-text-primary">{/^0+(\.0+)?$/.test(option.amount) ? COPY.free : pounds(option.amount)}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

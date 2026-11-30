'use client'

import { useId } from 'react'

import { Icon } from '@/components/brand/Icon'
import { SummaryItem } from '@/components/components/cards/SummaryItem'
import type { SummaryItemView, SummaryTotals } from '@/lib/checkout/summary'

import { DiscountGiftCardField, type DiscountGiftCardFieldProps } from './DiscountGiftCardField'

export type OrderSummaryProps = {
  /** Figma's Device: the summary column (desktop, always open) or the bar above the checkout (mobile). */
  device: 'desktop' | 'mobile'
  items: readonly SummaryItemView[]
  totals: SummaryTotals
  codes: DiscountGiftCardFieldProps
  /** Mobile: Open=yes. */
  open?: boolean
  onToggle?: () => void
}

/** Words Figma doesn't draw for a screen reader: the summary's name. The bar's own words are Figma's. */
const ORDER_SUMMARY = 'Order Summary'

function Contents({ items, totals, codes }: Pick<OrderSummaryProps, 'items' | 'totals' | 'codes'>) {
  return (
    <>
      <ul className="flex flex-col gap-16">
        {items.map((item) => (
          <SummaryItem key={item.lineId} item={item} />
        ))}
      </ul>
      <DiscountGiftCardField {...codes} />
      <div className="flex flex-col gap-16">
        <dl className="flex flex-col gap-8">
          {totals.rows.map((row) => (
            <div key={row.key} className="flex items-start justify-between gap-16">
              <dt className="text-copy-12 text-text-primary">{row.label}</dt>
              <dd className="text-label-12 whitespace-nowrap text-text-primary">{row.value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex items-start justify-between gap-16">
          <p className="text-label-12 text-text-primary">Total</p>
          <p data-summary-total="" className="text-label-12 whitespace-nowrap text-text-primary">
            {totals.total}
          </p>
        </div>
      </div>
    </>
  )
}

/**
 * Figma "OrderSummary" (05 Modules > Checkout, 968:11846; the desktop variant as the Stage 1 pages draw it, since the
 * set's own is broken). Device=desktop: a card on Surface/Card, 4px corners, 16px inside, 24px between its SummaryItems
 * (16px apart), the "Discount code or gift card" field, and the price lines (Copy 12 and Label 12, 8px apart) with the
 * TOTAL 16px below. Device=mobile: the full-width bar "ORDER SUMMARY ⌄" with the total at its right, 24px above and
 * below, 16px in; pressed, it opens in place (Open=yes, the chevron turned up) over the same contents, pushing the page
 * down, as Figma's prototype changes it. Every figure is the Worker's (lib/checkout/summary.ts).
 */
export function OrderSummary({ device, items, totals, codes, open = false, onToggle }: OrderSummaryProps) {
  const contentsId = useId()
  if (device === 'desktop') {
    return (
      <aside aria-label={ORDER_SUMMARY} data-order-summary="desktop" className="flex flex-col gap-24 rounded-s bg-surface-card p-16">
        <Contents items={items} totals={totals} codes={codes} />
      </aside>
    )
  }
  return (
    <aside aria-label={ORDER_SUMMARY} data-order-summary="mobile" data-open={open} className="flex flex-col gap-24 bg-surface-card px-16 py-24">
      <button type="button" aria-expanded={open} aria-controls={contentsId} onClick={onToggle} className="relative flex items-start justify-between gap-16 after:absolute after:-inset-x-16 after:-inset-y-24">
        <span className="flex items-center gap-8">
          <span className="text-label-12 whitespace-nowrap text-text-primary">{ORDER_SUMMARY}</span>
          <Icon name="chevron" className={`text-text-primary transition-transform duration-short ease-smooth ${open ? 'rotate-180' : ''}`} />
        </span>
        <span className="text-label-12 whitespace-nowrap text-text-primary">{totals.total}</span>
      </button>
      <div id={contentsId} hidden={!open} className="flex flex-col gap-24">
        {open ? <Contents items={items} totals={totals} codes={codes} /> : null}
      </div>
    </aside>
  )
}

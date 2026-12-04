import type { ReactNode } from 'react'

import { StatusTag } from '@/components/ui/tags/StatusTag'
import type { OrderCardView } from '@/lib/account/orders'

/**
 * Figma "OrderCard" (04 Components, 1175:14716): "An order in the account Orders list: number, date and channel,
 * status, item count, total, items and View order." W92b. On Surface/Card with 4px corners and 16px all round, a column
 * 16px apart:
 * - "Order number: PAD-10482" in Label 12 Text/Primary, its StatusTag at the right, 8px between;
 * - the day it was placed and where ("Tuesday 10 November 2026 - Online"), Copy 12 Text/Muted Primary;
 * - "4 items" and the total paid side by side, 8px between, Copy 12 Text/Primary;
 * - the items, a line each, Copy 12 Text/Primary;
 * - View order (`action`: the page's own button).
 * Figma's four cards on the Orders frames (1061:7629, 1090:18914) carry their words one property late (the status in
 * Item Count, the items in Total, the total in Items); the component shows what each is, and is built as that.
 */
export function OrderCard({ card, action = null }: { card: OrderCardView; action?: ReactNode }) {
  return (
    <article data-order-card="" className="flex flex-col items-start gap-16 rounded-s bg-surface-card p-16">
      <div className="flex w-full items-start gap-8">
        <h2 className="min-w-0 flex-1 text-label-12 text-text-primary">{card.title}</h2>
        <StatusTag className="shrink-0">{card.tag}</StatusTag>
      </div>
      <p className="text-copy-12 text-text-muted-primary">{card.placed}</p>
      <div data-order-count="" className="flex w-full items-start gap-8">
        <p className="min-w-0 flex-1 text-copy-12 text-text-primary">{card.count}</p>
        <p className="shrink-0 text-copy-12 whitespace-nowrap text-text-primary">{card.total}</p>
      </div>
      {card.lines.length > 0 ? (
        <ul data-order-items="" className="w-full text-copy-12 text-text-primary">
          {card.lines.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      ) : null}
      {action}
    </article>
  )
}

import type { Ref } from 'react'

import type { BookAddOn, BookingSummaryView } from '@/lib/book/book'

import { BookingSummary } from '@/components/components/booking/BookingSummary'
import { AddOnCards } from './AddOnCards'
import { FREE_ONE, FREE_TWO, SEVEN_COLUMNS, TWELVE_COLUMNS } from './columns'

type BookAddOnsProps = {
  addOns: readonly BookAddOn[]
  /** How many of each add-on are chosen, by its id: none where none is noted. */
  quantities: Readonly<Record<string, number>>
  onQuantity: (addOn: string, quantity: number) => void
  summary: BookingSummaryView
  onChange: () => void
  onAddToBag: () => void
  onBookNow: () => void
  /** W90a2 (WQ149): Book now is asking the Worker, and what it came to with no answer. */
  bookNowBusy?: boolean
  bookNowProblem?: string | null
  summaryHeading?: Ref<HTMLHeadingElement>
}

/**
 * The booking panel's add-ons step (Figma "BookingPanel", Step=add-ons: 1174:13322, on a phone 1176:18453; drawn for a
 * member only, so the non-member's is this layout with BookingSummary's non-member scenarios). From 768px it is two
 * columns of the panel's own 24: "Add ons" over the add-on cards, three to a row, 4px apart with 40px between rows
 * (12 columns, from the 2nd), which scroll by themselves; and "Your booking" (7 columns, from the 16th), which
 * stays. On a phone they are one column, 32px apart, the cards still three to a row, and the panel scrolls.
 *
 * W78b (WQ78): between those two widths "Your booking" keeps at least its phone's width and the add-ons take what is
 * left (components/modules/booking/columns.ts); and where three cards would each be narrower than a card's own stepper (a 320px
 * phone), they are two to a row.
 *
 * With no add-on on sale the step is "Your booking" alone, in its own place.
 */
export function BookAddOns({ addOns, quantities, onQuantity, summary, onChange, onAddToBag, onBookNow, bookNowBusy = false, bookNowProblem = null, summaryHeading }: BookAddOnsProps) {
  return (
    <>
      <div aria-hidden="true" className={FREE_ONE} />
      {addOns.length > 0 ? (
        <AddOnCards addOns={addOns} quantities={quantities} onQuantity={onQuantity} />
      ) : (
        // With no add-on on sale their columns stay empty, so "Your booking" is where it always is.
        <div aria-hidden="true" className={`hidden md:block ${TWELVE_COLUMNS}`} />
      )}
      <div aria-hidden="true" className={FREE_TWO} />
      <BookingSummary
        summary={summary}
        onChange={onChange}
        onAddToBag={onAddToBag}
        onBookNow={onBookNow}
        bookNowBusy={bookNowBusy}
        bookNowProblem={bookNowProblem}
        {...(summaryHeading ? { headingRef: summaryHeading } : {})}
        className={`col-span-6 ${SEVEN_COLUMNS}`}
      />
    </>
  )
}

import { useId } from 'react'

import { AddOnCard } from '@/components/components/cards/AddOnCard'
import type { BookAddOn } from '@/lib/book/book'

import { TWELVE_COLUMNS } from './columns'

/**
 * The cards, three to a row as drawn, 4px apart, for as long as a card is at least 102px wide: the width of its
 * quantity stepper (two 33px icon buttons and the number's 36), which a card can't go under. Narrower than that
 * (the panel on a 320px phone), they wrap to as many as fit. The half pixel keeps three from rounding down to two.
 */
const CARDS = 'grid-cols-[repeat(auto-fill,minmax(max(102px,calc((100%_-_var(--spacing-8))_/_3_-_0.5px)),1fr))]'

type AddOnCardsProps = {
  addOns: readonly BookAddOn[]
  /** How many of each add-on are chosen, by its id: none where none is noted. */
  quantities: Readonly<Record<string, number>>
  onQuantity: (addOn: string, quantity: number) => void
  /** The most of one that can be chosen, when it isn't the booking panel's. */
  most?: number
}

/**
 * "Add ons" over the add-on cards, three to a row, 4px apart with 40px between rows: the left column of the booking
 * panel's add-ons step (BookAddOns), and of the account's Add add-ons panel, which Figma draws the same (W92l,
 * 1399:34483; components/account/AddOnsPanel.tsx). From 768px it scrolls by itself.
 */
export function AddOnCards({ addOns, quantities, onQuantity, most }: AddOnCardsProps) {
  // Its own for each panel: the two can be in the page at once.
  const headingId = useId()
  return (
    // From 768px it reaches 8px past its columns each side, so a focus ring at its edge is whole (TWELVE_COLUMNS).
    <section data-book="add-ons" data-lenis-prevent="" aria-labelledby={headingId} className={`col-span-6 flex flex-col gap-12 ${TWELVE_COLUMNS}`}>
      {/* From 768px the heading is as tall as the Close button it sits level with: 8px above and below its capitals. */}
      <h2 id={headingId} className="shrink-0 text-label-12 text-text-primary md:py-8">
        Add ons
      </h2>
      <ul className={`grid shrink-0 gap-x-4 gap-y-40 md:pb-32 ${CARDS}`}>
        {addOns.map((addOn) => (
          <AddOnCard key={addOn.id} addOn={addOn} quantity={quantities[addOn.id] ?? 0} onQuantity={(quantity) => onQuantity(addOn.id, quantity)} {...(most === undefined ? {} : { most })} />
        ))}
      </ul>
    </section>
  )
}

'use client'

import { useState } from 'react'

import type { BookingChangeOutput } from '@/contracts/booking-changes'
import { addOnsCallsOf, chosenAddOns, type AddOnsView } from '@/lib/account/booking-changes'
import type { ChangePayClock } from '@/lib/account/change-pay'
import { ACCOUNT_BOOKING_CHANGE_COPY as WORDS } from '@/lib/account/words'
import type { AccountWrites } from '@/lib/account/writes'
import type { BookAddOn } from '@/lib/book/book'
import type { PaymentSeam } from '@/lib/checkout/payment-seam'

import { AddOnsPanel } from './AddOnsPanel'
import { ChangePayPopup } from './ChangePayPopup'
import { loginToken } from './useAccountPress'

/** What a change's own popups are given by the booking's page (Add add-ons and Add Guest the same). */
export type BookingChangeProps = {
  open: boolean
  writes: AccountWrites
  /** The login's token (Supabase's); a story gives its own. */
  token?: (() => Promise<string | null>) | undefined
  /** Stripe, as the checkout loads it, and the time a payment is asked about; a story gives its own. */
  seam?: PaymentSeam | undefined
  clock?: ChangePayClock | undefined
  onClose: () => void
  /** The change is made: the page closes the popup, says so and reads the booking again. */
  onPaid: (answer: BookingChangeOutput) => void
  /** Its payment is still being confirmed: the page closes the popup, says so in these words and reads again. */
  onWaiting: (words: string) => void
  /** The booking may not be as the page shows it: the page reads it again. */
  onStale: () => void
}

/**
 * W92l: Add add-ons, from the booking page's Add Add-on: Figma's panel (AddOnsPanel), then its pay popup over the page
 * once the panel has gone (1399:34496: ChangePayPopup, W92k), "Add add-ons". Back goes to the panel with the choice as it
 * was left; Close, from either, leaves the booking as it is. Opened again, it starts with nothing chosen.
 *
 * The two never stand open together, so the focus goes from one to the other as it should: the panel gives it back to
 * the page's button as it closes, and the popup opening takes it from there (React runs the one before the other).
 */
export function AddOnsChange({ open, view, addOns, writes, token = loginToken, seam, clock, onClose, onPaid, onWaiting, onStale }: BookingChangeProps & { view: AddOnsView; addOns: readonly BookAddOn[] }) {
  const [paying, setPaying] = useState(false)
  const [quantities, setQuantities] = useState<Readonly<Record<string, number>>>({})
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setPaying(false)
      setQuantities({})
    }
  }
  return (
    <>
      <AddOnsPanel
        open={open && !paying}
        view={view}
        addOns={addOns}
        quantities={quantities}
        onQuantities={setQuantities}
        writes={writes}
        token={token}
        onContinue={() => setPaying(true)}
        onClose={onClose}
        onStale={onStale}
      />
      <ChangePayPopup
        open={open && paying}
        title={WORDS.addOnsTitle}
        change={{ note: WORDS.addOnsNote, confirm: WORDS.addOnsConfirm }}
        calls={addOnsCallsOf(writes, view, chosenAddOns(addOns, quantities))}
        seam={seam}
        token={token}
        clock={clock}
        onPaid={onPaid}
        onWaiting={onWaiting}
        onStale={onStale}
        onClose={onClose}
        onBack={() => setPaying(false)}
      />
    </>
  )
}

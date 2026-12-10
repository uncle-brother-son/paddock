'use client'

import { settleCallsOf, type PayBookingView } from '@/lib/account/booking-changes'
import { ACCOUNT_BOOKING_CHANGE_COPY as WORDS } from '@/lib/account/words'

import type { BookingChangeProps } from './AddOnsChange'
import { ChangePayPopup } from './ChangePayPopup'

/**
 * W92n (WQ241, G8): paying for a Payment needed booking, one their membership no longer covers: the add-ons' pay popup
 * (1399:34508: ChangePayPopup, W92k) over the page whose Pay now opens it, the booking's own or the Dashboard. Nothing
 * here is drawn for it: its lines are the booking and their own place, which is all there is to pay for. It is the only
 * step, so Back closes it, as Close does, and leaves the booking waiting for its payment.
 */
export function PayBookingPopup({ view, writes, ...popup }: BookingChangeProps & { view: PayBookingView }) {
  return (
    <ChangePayPopup {...popup} title={WORDS.payTitle} change={{ note: WORDS.payNote, confirm: WORDS.payConfirm, confirming: WORDS.payConfirming }} calls={settleCallsOf(writes, view)} />
  )
}

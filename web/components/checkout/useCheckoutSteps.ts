'use client'

import { useRef } from 'react'

import { useTrackOnce } from '@/components/analytics/useTracked'
import type { AnalyticsItem, Journey, PaymentType } from '@/lib/analytics/events'
import { track } from '@/lib/analytics/ga'
import type { bagItems } from '@/lib/analytics/items'

export type CheckoutSteps = {
  /** What the visitor is buying, known before the Worker has answered. */
  journey: Journey
  /** What is being bought, with the Worker's total; null until the first answer. */
  bag: ReturnType<typeof bagItems> | null
  /** Contact is done: signed in, an account just made here, or a guest whose email can be used. */
  contact: 'signed_in' | 'account_made' | 'guest' | null
  /** Something is posted and its address is complete: how it goes. */
  shipping: 'standard' | 'express' | null
  /** Everyone coming has their details filled in: how many besides the customer. Null: not yet, or nobody is coming. */
  guests: number | null
  offerShown: boolean
  /** The membership or pass chosen in the checkout's own offer. */
  offerTaken: AnalyticsItem | null
  /** How they pay, once there is nothing left to give for it; null until then. */
  payment: PaymentType | null
}

/**
 * W106: the checkout's steps as Google Analytics is told them, each once a visit and none before `begin_checkout`. Only
 * that a step is done: never what was typed. `pressed` is Pay (or the wallet's button) once the page lets it through;
 * `failed` is a press that came to nothing, with a reason code.
 */
export function useCheckoutSteps({ journey, bag, contact, shipping, guests, offerShown, offerTaken, payment }: CheckoutSteps): {
  pressed: (payment: PaymentType | null) => void
  failed: (reason: string) => void
} {
  const sold = bag ?? { currency: 'GBP' as const, value: 0, items: [], journey }
  const step = (name: string, done: boolean): string | null => (bag && done ? name : null)
  const paymentSent = useRef(false)
  const pressSent = useRef(false)
  const paymentInfo = (payment_type: PaymentType): boolean => {
    if (paymentSent.current) return true
    paymentSent.current = track('add_payment_info', { ...sold, payment_type })
    return paymentSent.current
  }

  useTrackOnce(step('begin', true), () => track('begin_checkout', sold))
  useTrackOnce(step('contact', contact !== null), () => track('checkout_contact_done', { contact: contact ?? 'guest', journey }))
  useTrackOnce(step('shipping', shipping !== null), () => track('add_shipping_info', { ...sold, shipping_tier: shipping ?? 'standard' }))
  useTrackOnce(step('guests', guests !== null), () => track('checkout_guests_done', { guests: guests ?? 0, journey }))
  useTrackOnce(step('offer shown', offerShown), () => track('membership_offer_shown', { journey }))
  useTrackOnce(step('offer taken', offerTaken !== null), () => track('membership_offer_taken', { items: offerTaken ? [offerTaken] : [], journey }))
  useTrackOnce(step('payment', payment !== null), () => paymentInfo(payment ?? 'card'))

  return {
    pressed: (payment_type) => {
      if (pressSent.current) return
      if (payment_type) paymentInfo(payment_type)
      pressSent.current = track('pay_pressed', { currency: 'GBP', value: sold.value, payment_type: payment_type ?? 'none', journey })
    },
    failed: (reason) => {
      track('payment_failed', { reason, journey })
    },
  }
}

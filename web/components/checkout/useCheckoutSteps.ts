'use client'

import { useRef } from 'react'

import { useTrackOnce } from '@/components/analytics/useTracked'
import type { AnalyticsItem, Journey, PaymentType } from '@/lib/analytics/events'
import { SERVICES, track, type Service } from '@/lib/analytics/ga'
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
 * `failed` is a press that came to nothing, with a reason code. W109: the Meta Pixel is told of the ones it has an event
 * for, each once to each service (lib/analytics/meta.ts).
 */
export function useCheckoutSteps({ journey, bag, contact, shipping, guests, offerShown, offerTaken, payment }: CheckoutSteps): {
  pressed: (payment: PaymentType | null) => void
  failed: (reason: string) => void
} {
  const sold = bag ?? { currency: 'GBP' as const, value: 0, items: [], journey }
  const step = (name: string, done: boolean): string | null => (bag && done ? name : null)
  const paymentSent = useRef(new Set<Service>())
  const pressSent = useRef(false)
  const paymentInfo = (payment_type: PaymentType, to: Service): boolean => {
    if (paymentSent.current.has(to)) return true
    const sent = track('add_payment_info', { ...sold, payment_type }, to)
    if (sent) paymentSent.current.add(to)
    return sent
  }

  useTrackOnce(step('begin', true), (to) => track('begin_checkout', sold, to))
  useTrackOnce(step('contact', contact !== null), (to) => track('checkout_contact_done', { contact: contact ?? 'guest', journey }, to))
  useTrackOnce(step('shipping', shipping !== null), (to) => track('add_shipping_info', { ...sold, shipping_tier: shipping ?? 'standard' }, to))
  useTrackOnce(step('guests', guests !== null), (to) => track('checkout_guests_done', { guests: guests ?? 0, journey }, to))
  useTrackOnce(step('offer shown', offerShown), (to) => track('membership_offer_shown', { journey }, to))
  useTrackOnce(step('offer taken', offerTaken !== null), (to) => track('membership_offer_taken', { items: offerTaken ? [offerTaken] : [], journey }, to))
  useTrackOnce(step('payment', payment !== null), (to) => paymentInfo(payment ?? 'card', to))

  return {
    pressed: (payment_type) => {
      if (pressSent.current) return
      if (payment_type) for (const to of SERVICES) paymentInfo(payment_type, to)
      pressSent.current = track('pay_pressed', { currency: 'GBP', value: sold.value, payment_type: payment_type ?? 'none', journey })
    },
    failed: (reason) => {
      track('payment_failed', { reason, journey })
    },
  }
}

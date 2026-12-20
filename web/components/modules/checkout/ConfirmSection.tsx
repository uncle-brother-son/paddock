'use client'

import type { ReactNode } from 'react'

import { BusyNote } from '@/components/ui/Spinner'
import { BigButton } from '@/components/ui/buttons/Button'
import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { fieldIdOf } from '@/lib/checkout/check'
import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'

import { CheckoutNotice, type CheckoutNoticeContent } from './CheckoutNotice'
import { InlineLinkButton } from './parts'

/** Figma's Types: which ticks show (All: a session and an event; Booking: a session; Event: an event; None: neither). */
export type ConfirmTicks = { safety: boolean; eventWaiver: boolean }

export type ConfirmSectionProps = {
  ticks: ConfirmTicks
  agreed: { terms: boolean; safety: boolean; eventWaiver: boolean }
  onAgreed: (change: Partial<{ terms: boolean; safety: boolean; eventWaiver: boolean }>) => void
  /** The words under each tick when it is missing (the same as CheckoutNotice's), or none. */
  errors?: { terms?: string | null; safety?: string | null; eventWaiver?: string | null }
  /** WQ94: each tick's link opens its page's words in a popup over the checkout. */
  onOpen: (page: 'safety' | 'eventWaiver' | 'terms') => void
  /** Figma's `showError`: CheckoutNotice between the ticks and the button. */
  notice?: CheckoutNoticeContent | null
  /** NOTHING LEFT TO PAY: the button is Book now (Figma Member (Session)); else Pay Now. */
  nothingToPay: boolean
  /** WQ153: a membership with nothing to pay today (its card is only saved): the button is Join Now. */
  joining?: boolean
  /** WQ109: Pay is working; its ring shows and it can't be pressed again. */
  paying: boolean
  onPay: () => void
  /**
   * WQ128: with Apple Pay or Google Pay chosen, Pay Now's place is Stripe's own wallet button, the same size
   * (W90b: WalletButton). W90d3: the wallets' buttons are here from the moment a card is asked for (`wallets`), each
   * unseen until its wallet is the way to pay (`walletChosen`), when Pay Now gives it its place.
   */
  wallets?: ReactNode
  walletChosen?: boolean
  /** W90a: Turnstile's Pay widget, drawn only when Cloudflare asks the visitor to do something. */
  security?: ReactNode
}

function Tick({ path, checked, onChange, error, children }: { path: string; checked: boolean; onChange: (checked: boolean) => void; error: string | null | undefined; children: ReactNode }) {
  return (
    <Checkbox checked={checked} onChange={onChange} error={error ?? null} inputId={fieldIdOf(path)}>
      {children}
    </Checkbox>
  )
}

/**
 * Figma "ConfirmSection" (05 Modules > Checkout, 950:12518): the ticks (Checkbox, not wrapped, 16px apart), Figma's
 * `showError` CheckoutNotice, and the Pay button (Button Type=primary, Big=Yes: "Pay Now", "Book now" when nothing
 * is left to pay, or (WQ153) "Join Now" for a membership with nothing to pay today), 32px between the three. The ticks:
 * the safety disclaimer (a session or an event the customer attends), the Event Waiver (an event they attend), the
 * Terms & Conditions (always). Each tick's link opens its page in a popup (WQ94); it is a button inside the words, so
 * pressing it never ticks the box. W90d4 (WQ178): which of the first two show is the Worker's to say (`ticks`, the
 * checkout quote's): the disclaimer only for an event that asks for it, the Event Waiver only for an event with a
 * waiver of its own. W90d6: the presses' keyboard ring runs over none of the words round them (`tightRing`, parts.tsx).
 * W132: a full stop sits straight after the two presses that have one, with the ring round both; "Event Waiver", followed
 * by a space, has 2px of room after it.
 */
export function ConfirmSection({ ticks, agreed, onAgreed, errors = {}, onOpen, notice = null, nothingToPay, joining = false, paying, onPay, wallets = null, walletChosen = false, security = null }: ConfirmSectionProps) {
  return (
    <section aria-label="Confirm" data-checkout-section="confirm" className="flex flex-col gap-32">
      <div className="flex flex-col gap-16">
        {ticks.safety ? (
          <Tick path="agreed.safety" checked={agreed.safety} onChange={(safety) => onAgreed({ safety })} error={errors.safety}>
            {COPY.safetyStart}
            <InlineLinkButton onClick={() => onOpen('safety')} tightRing>
              {COPY.safetyLink}
            </InlineLinkButton>
            {COPY.safetyEnd}
          </Tick>
        ) : null}
        {ticks.eventWaiver ? (
          <Tick path="agreed.eventWaiver" checked={agreed.eventWaiver} onChange={(eventWaiver) => onAgreed({ eventWaiver })} error={errors.eventWaiver}>
            {COPY.eventWaiverStart}
            <InlineLinkButton onClick={() => onOpen('eventWaiver')} tightRing before="word">
              {COPY.eventWaiverLink}
            </InlineLinkButton>
            {COPY.eventWaiverEnd}
          </Tick>
        ) : null}
        <Tick path="agreed.terms" checked={agreed.terms} onChange={(terms) => onAgreed({ terms })} error={errors.terms}>
          {COPY.termsStart}
          <InlineLinkButton onClick={() => onOpen('terms')} tightRing>
            {COPY.termsLink}
          </InlineLinkButton>
          {COPY.termsEnd}
        </Tick>
      </div>
      {notice ? <CheckoutNotice notice={notice} /> : null}
      {security}
      {/* Pay's place: Pay Now, or the chosen wallet's own button. A wallet's button not yet chosen is in the page too,
          unseen and out of its flow (WalletButton keeps it at the top of the window), and takes no room here. */}
      <div data-checkout-pay-place="" className="flex flex-col">
        {wallets}
        {walletChosen ? null : (
          <>
            <BigButton type="button" onClick={onPay} loading={paying} ring data-checkout-pay="">
              {nothingToPay ? COPY.bookNow : joining ? COPY.joinNow : COPY.payNow}
            </BigButton>
            <BusyNote busy={paying} words={COPY.paying} />
          </>
        )}
      </div>
    </section>
  )
}

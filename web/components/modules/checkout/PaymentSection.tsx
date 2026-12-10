'use client'

import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'
import { pounds } from '@/lib/shop/money'

import { AlternatePaymentMethods, type AlternatePaymentMethodsProps } from './AlternatePaymentMethods'
import { SectionTitle } from './parts'
import { PaymentMethods, type PaymentMethodsProps } from './PaymentMethods'

export type PaymentSectionProps = {
  credits: AlternatePaymentMethodsProps
  /** What the card pays (the Worker's `toPay`): "£36 remaining to pay" under a ticked store credit. */
  toPay: string
  /** False: NOTHING LEFT TO PAY (the Worker's `cardNeeded`), and no way to pay is asked for. */
  cardNeeded: boolean
  methods: PaymentMethodsProps
}

/**
 * Figma "PaymentSection" (05 Modules > Checkout, 950:12276): "Payment", the credits (AlternatePaymentMethods) when the
 * customer has any, "£36 remaining to pay" under a ticked store credit, then PaymentMethods; or, with nothing left to
 * pay and no membership bought (PaymentMethods Type=nothing), "Nothing left to pay" on Surface/Card with its words, and
 * the button is Book now. 16px between them.
 */
export function PaymentSection({ credits, toPay, cardNeeded, methods }: PaymentSectionProps) {
  const anyCredit = credits.storeCredit !== null || credits.credits.membership !== null || credits.credits.sessionPass !== null || credits.credits.addOns !== null
  return (
    <section aria-labelledby="checkout-payment" data-checkout-section="payment" className="flex flex-col gap-16">
      <SectionTitle id="checkout-payment">{COPY.payment}</SectionTitle>
      {anyCredit ? <AlternatePaymentMethods {...credits} /> : null}
      {credits.storeCredit !== null && credits.storeCreditOn ? <p className="text-copy-12 text-text-primary">{COPY.remainingToPay(pounds(toPay))}</p> : null}
      {cardNeeded ? <PaymentMethods {...methods} /> : <NothingLeftToPay words={COPY.nothingLeft} />}
    </section>
  )
}

/** Figma's PaymentMethods Type=nothing: "Nothing left to pay" on Surface/Card, with its words. W92k: the account's "pay for a change" step draws it too, with its own. */
export function NothingLeftToPay({ words }: { words: string }) {
  return (
    <div data-checkout-nothing-to-pay="" className="flex flex-col gap-8 rounded-s bg-surface-card p-16">
      <p className="text-label-12 text-text-primary">{COPY.nothingLeftTitle}</p>
      <p className="text-copy-12 text-text-muted-primary">{words}</p>
    </div>
  )
}

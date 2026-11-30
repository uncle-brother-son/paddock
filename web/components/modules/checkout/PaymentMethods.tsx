'use client'

import { useId, type ReactNode } from 'react'

import { PaymentMark } from '@/components/brand/PaymentMark'
import { InfoNote } from '@/components/ui/InfoNote'
import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { TextInput } from '@/components/ui/form-controls/Field'
import { PaymentMethodOption } from '@/components/ui/form-controls/PaymentMethodOption'
import { Radio } from '@/components/ui/form-controls/Radio'
import type { BagCheckoutAnswer } from '@/contracts/bag'
import { fieldIdOf } from '@/lib/checkout/check'
import type { PayWith } from '@/lib/checkout/form'
import { CHECKOUT_COPY as COPY, INFO_NOTES } from '@/lib/checkout/words'
import { MONTHS } from '@/lib/dates'
import { pounds } from '@/lib/shop/money'

export type PaymentMethodsProps = {
  /** Figma's Device: the options in a row (desktop, from 768px) or stacked with the chosen one opened (mobile). */
  device: 'desktop' | 'mobile'
  /** The saved card (signed in, W89b's details / the quote's `savedCard`), or none. */
  savedCard: { brand: string | null; last4: string | null } | null
  payWith: PayWith
  onPayWith: (payWith: PayWith) => void
  /** The card's own two fields (Name on card, Postcode: the page's, W89a plan L8); the card's number, expiry and code are Stripe's (W90b). */
  cardName: string
  onCardName: (name: string) => void
  cardPostcode: string
  onCardPostcode: (postcode: string) => void
  /** Figma's `saveOptional`: "Save this card for next time (Optional).", not with a membership (its card is saved anyway). */
  saveOptional: boolean
  saveCard: boolean
  onSaveCard: (save: boolean) => void
  /** Figma's `includesMembership`: the agreement, with the Worker's figures (`membershipTerms`). */
  membershipTerms: BagCheckoutAnswer['membershipTerms']
  agreedMembership: boolean
  onAgreedMembership: (agreed: boolean) => void
  membershipError?: string | null
  /** W90b: Stripe's three card fields, mounted in the boxes (`data-stripe-field`). */
  stripeSlot?: (field: 'cardNumber' | 'cardExpiry' | 'cardCvc') => ReactNode
}

/** "12 December": the agreement's renewal day, the London date the Worker gives ("2026-12-12"), with no year (as drawn). */
export function agreementDay(day: string): string {
  const parts = /^\d{4}-(\d{2})-(\d{2})$/.exec(day)
  const month = parts ? MONTHS[Number.parseInt(parts[1] ?? '', 10) - 1] : undefined
  return parts && month ? `${Number.parseInt(parts[2] ?? '', 10)} ${month}` : day
}

/** The membership agreement's words, from the Worker's figures; the second sentence on a line of its own from 768px (as drawn). */
export function MembershipAgreement({ terms }: { terms: NonNullable<BagCheckoutAnswer['membershipTerms']> }) {
  const minimum = terms.minimumMonths ? ` (${terms.minimumMonths}-month minimum)` : ''
  return (
    <>
      {COPY.membershipAgreement(pounds(terms.today), pounds(terms.recurring), terms.billing, agreementDay(terms.renewsFrom), minimum)}
      <span className="md:block">{COPY.membershipAgreementEnd}</span>
    </>
  )
}

/**
 * A box drawn as Figma's Input where Stripe's own field goes (W90b, W89a plan L8: the split card fields inside Figma's
 * boxes): until then, the field's prompt only. The page never takes a card number itself.
 */
function StripeFieldBox({ field, prompt, info = false, slot, className }: { field: 'cardNumber' | 'cardExpiry' | 'cardCvc'; prompt: string; info?: boolean; slot: ReactNode; className?: string }) {
  return (
    <div data-stripe-field={field} id={fieldIdOf(`card.${field}`)} className={`flex h-[calc(1cap_+_var(--spacing-32))] min-w-0 shrink-0 items-center rounded-s bg-surface-card pr-6 pl-16 text-copy-14 [text-box-trim:none] ${className ?? ''}`}>
      <div className="min-w-0 flex-1 text-text-muted-primary">{slot ?? prompt}</div>
      {/* W90a2: the Security code's ⓘ says what the code is (components/ui/InfoNote.tsx). */}
      {info ? <InfoNote name={INFO_NOTES.securityCode.name} words={INFO_NOTES.securityCode.words} className="relative w-32 shrink-0 self-stretch" /> : null}
    </div>
  )
}

const CARD_MARKS = (
  <>
    <PaymentMark brand="visa" />
    <PaymentMark brand="mastercard" />
    <PaymentMark brand="amex" />
  </>
)

/**
 * Figma "PaymentMethods" (05 Modules > Checkout, 952:14973): "All payments are secure and encrypted.", then the ways
 * to pay. Device=desktop: Card / New Card, Apple Pay and Google Pay in a row (PaymentMethodOption, 2px apart, the row's
 * outer corners rounded), a saved card on its own above them with its mark (Type=saved), and under them what the
 * choice asks for. Device=mobile: the options stacked 2px apart with their marks, the chosen one opened to hold what it
 * asks for (Figma's SelectedOption). What a choice asks for: a card, its fields (CardFields: Card number, Expiry
 * (MM/YY) and Security code with its ⓘ, Name on card, Postcode) and "Save this card for next time (Optional)."; a
 * wallet, "Pay with Apple Pay when you press Pay now" (WQ128: Stripe's own button takes Pay Now's place, W90b); and with
 * a membership, the agreement, wrapped (W89d: `agreed.membership`). Type=nothing is PaymentSection's.
 */
export function PaymentMethods(props: PaymentMethodsProps) {
  const { device, savedCard, payWith, onPayWith, membershipTerms, stripeSlot } = props
  const name = useId()
  const hasSaved = savedCard !== null && savedCard.last4 !== null
  const options: { value: PayWith; words: string; marks: ReactNode }[] = [
    ...(hasSaved ? [{ value: 'saved_card' as const, words: COPY.savedCard(savedCard.last4 ?? ''), marks: <PaymentMark brand={savedCard.brand ?? ''} /> }] : []),
    { value: 'card', words: hasSaved ? COPY.newCard : COPY.card, marks: CARD_MARKS },
    { value: 'apple_pay', words: COPY.applePay, marks: <PaymentMark brand="apple-pay" /> },
    { value: 'google_pay', words: COPY.googlePay, marks: <PaymentMark brand="google-pay" /> },
  ]

  const cardFields = (
    <div data-checkout-card-fields="" className="flex flex-col gap-8">
      <StripeFieldBox field="cardNumber" prompt={COPY.cardNumber} slot={stripeSlot?.('cardNumber')} />
      <div className="flex items-start gap-8">
        <StripeFieldBox field="cardExpiry" prompt={COPY.expiry} slot={stripeSlot?.('cardExpiry')} className="flex-1" />
        <StripeFieldBox field="cardCvc" prompt={COPY.securityCode} info slot={stripeSlot?.('cardCvc')} className="flex-1" />
      </div>
      <TextInput label={COPY.nameOnCard} autoComplete="cc-name" maxLength={100} value={props.cardName} onValue={props.onCardName} id={fieldIdOf('card.name')} />
      <TextInput label={COPY.cardPostcode} autoComplete="postal-code" autoCapitalize="characters" maxLength={12} value={props.cardPostcode} onValue={props.onCardPostcode} id={fieldIdOf('card.postcode')} />
    </div>
  )
  const wallet = payWith === 'apple_pay' ? COPY.applePay : payWith === 'google_pay' ? COPY.googlePay : null
  const extras: ReactNode[] = [
    ...(payWith === 'card' ? [<div key="fields">{cardFields}</div>] : []),
    ...(payWith === 'card' && props.saveOptional
      ? [
          <Checkbox key="save" wrapped checked={props.saveCard} onChange={props.onSaveCard}>
            {COPY.saveCard}
          </Checkbox>,
        ]
      : []),
    ...(membershipTerms
      ? [
          // Figma "New (Errors)" draws the agreement without its card fill while it has an error (and so its words stay readable).
          <Checkbox key="membership" wrapped={!props.membershipError} checked={props.agreedMembership} onChange={props.onAgreedMembership} error={props.membershipError ?? null} inputId={fieldIdOf('agreed.membership')}>
            <MembershipAgreement terms={membershipTerms} />
          </Checkbox>,
        ]
      : []),
    ...(wallet ? [<p key="wallet" className="text-copy-12 text-text-primary">{COPY.walletLine(wallet)}</p>] : []),
  ]

  if (device === 'desktop') {
    const saved = options.filter((option) => option.value === 'saved_card')
    const row = options.filter((option) => option.value !== 'saved_card')
    const optionOf = (option: (typeof options)[number], marks: boolean) => (
      <PaymentMethodOption key={option.value} name={name} value={option.value} selected={payWith === option.value} onSelect={() => onPayWith(option.value)} className="min-w-0 flex-1" marks={marks ? option.marks : null}>
        {option.words}
      </PaymentMethodOption>
    )
    return (
      <div role="radiogroup" aria-label={COPY.payment} data-checkout-methods="desktop" className="flex flex-col gap-16">
        <p className="text-copy-12 text-text-muted-primary">{COPY.secure}</p>
        {saved.length > 0 ? <div className="flex flex-col overflow-clip rounded-s">{saved.map((option) => optionOf(option, true))}</div> : null}
        <div className="flex items-stretch gap-2 overflow-clip rounded-s">{row.map((option) => optionOf(option, false))}</div>
        {extras}
      </div>
    )
  }

  return (
    <div role="radiogroup" aria-label={COPY.payment} data-checkout-methods="mobile" className="flex flex-col gap-16">
      <p className="text-copy-12 text-text-muted-primary">{COPY.secure}</p>
      <div className="flex flex-col gap-2 overflow-clip rounded-s">
        {options.map((option) =>
          option.value === payWith && extras.length > 0 ? (
            // Figma's SelectedOption: the chosen way to pay, opened, holding what it asks for.
            <div key={option.value} data-selected-option="" className="flex flex-col gap-12 bg-surface-card px-12 py-16">
              <label className="flex cursor-pointer items-center gap-12 px-4">
                <Radio name={name} value={option.value} checked onChange={() => onPayWith(option.value)} />
                <span className="min-w-0 flex-1 text-copy-14 text-text-primary">{option.words}</span>
                <span aria-hidden="true" className="flex h-20 shrink-0 items-center gap-4">
                  {option.marks}
                </span>
              </label>
              {extras}
            </div>
          ) : (
            <PaymentMethodOption key={option.value} name={name} value={option.value} selected={payWith === option.value} onSelect={() => onPayWith(option.value)} marks={option.marks}>
              {option.words}
            </PaymentMethodOption>
          ),
        )}
      </div>
    </div>
  )
}

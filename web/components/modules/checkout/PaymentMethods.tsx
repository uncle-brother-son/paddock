'use client'

import { useId, useRef, useState, type ReactNode } from 'react'

import { PaymentMark } from '@/components/brand/PaymentMark'
import { InfoNote } from '@/components/ui/InfoNote'
import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { TextInput } from '@/components/ui/form-controls/Field'
import { PaymentMethodOption } from '@/components/ui/form-controls/PaymentMethodOption'
import { Radio } from '@/components/ui/form-controls/Radio'
import { TYPED_TEXT } from '@/components/ui/form-controls/typed-text'
import type { BagCheckoutAnswer } from '@/contracts/bag'
import { fieldIdOf } from '@/lib/checkout/check'
import type { PayWith } from '@/lib/checkout/form'
import type { CardFieldChange, CardFieldName, MountedField, PaymentSeam, WalletKind } from '@/lib/checkout/payment-seam'
import { CHECKOUT_COPY as COPY, INFO_NOTES } from '@/lib/checkout/words'
import { MONTHS } from '@/lib/dates'
import { pounds } from '@/lib/shop/money'

import { StripeCardField } from './StripeCardField'

/** W90b: Stripe's card fields in the boxes, and the words under each of the card's fields. */
export type CardFieldsProps = {
  seam: PaymentSeam
  /** What Stripe says of a field as it is typed in: empty, whole, or its own words for what is wrong. */
  onChange: (field: CardFieldName, change: CardFieldChange) => void
  /**
   * The words under each field (Stripe's while what is typed is wrong; the page's once Pay is pressed with one left
   * empty), and under the card as a whole (`card`: the bank's own words for a card it refused).
   */
  errors: Partial<Record<CardFieldName | 'name' | 'postcode' | 'card', string | null>>
}

export type PaymentMethodsProps = {
  /** Figma's Device: the options in a row (desktop, from 768px) or stacked with the chosen one opened (mobile). */
  device: 'desktop' | 'mobile'
  /** The saved card (signed in, W89b's details / the quote's `savedCard`), or none. */
  savedCard: { brand: string | null; last4: string | null } | null
  /**
   * The way chosen. W92i3 (WQ229): null, none yet (the account's Update card popup while it asks what there is to
   * pay): the ways are offered with none chosen, and nothing a way asks for (the card's fields, a wallet's line) is
   * drawn. The checkout always gives one.
   */
  payWith: PayWith | null
  onPayWith: (payWith: PayWith) => void
  /** The card's own two fields (Name on card, Postcode: the page's, W89a plan L8); the card's number, expiry and code are Stripe's. */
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
  /** W90b: Stripe's three card fields, mounted in the boxes (`data-stripe-field`). Left out, the boxes show their prompts only. */
  card?: CardFieldsProps | null
  /**
   * W90d2 (WQ175): the wallets this device can pay with (lib/checkout/wallet.ts `walletsOffered`). Only these are
   * offered: a wallet the device hasn't is not drawn at all.
   */
  wallets: readonly WalletKind[]
  /**
   * W92h: the line a chosen wallet shows, where the wallet's own button doesn't pay (the account's Update card and Add
   * card only save the card). Left out, the checkout's ("Pay with Apple Pay using the button below").
   */
  walletLine?: (wallet: string) => string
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
 * A box drawn as Figma's Input, holding one of Stripe's own card fields (W90b, W89a plan L8: the split card fields
 * inside Figma's boxes). Its states are the Input's: Surface/Card, Surface/Card Selected while Stripe's field has
 * focus, Surface/Card Error with the words beneath in Copy 12 and Text/Error. The page never takes a card number
 * itself. A press on the box, or a CheckoutNotice link to it, puts focus in Stripe's field.
 */
function StripeFieldBox({ field, prompt, info = false, card, className }: { field: CardFieldName; prompt: string; info?: boolean; card: CardFieldsProps | null; className?: string }) {
  const [focused, setFocused] = useState(false)
  const mounted = useRef<MountedField | null>(null)
  const id = fieldIdOf(`card.${field}`)
  const error = card?.errors[field] ?? null
  const fill = error ? 'bg-surface-card-error' : focused ? 'bg-surface-card-selected' : 'bg-surface-card'
  return (
    <div data-field="" className={`flex flex-col ${error ? 'pb-4' : ''} ${className ?? 'min-w-0'}`}>
      <div
        data-stripe-field={field}
        id={id}
        tabIndex={-1}
        // Focus on the box itself (a notice's link, a press beside the field) goes on into Stripe's field.
        onFocus={(event) => {
          if (event.target === event.currentTarget) mounted.current?.focus()
        }}
        {...(error ? { 'aria-describedby': `${id}-error` } : {})}
        className={`flex h-[calc(1cap_+_var(--spacing-32))] min-w-0 shrink-0 items-center rounded-s pr-6 pl-16 ${TYPED_TEXT} outline-none transition-colors duration-short ease-smooth ${fill}`}
      >
        <div className="min-w-0 flex-1">
          {card ? (
            <StripeCardField seam={card.seam} field={field} prompt={prompt} onChange={(change) => card.onChange(field, change)} onFocus={setFocused} handleRef={mounted} />
          ) : (
            <span className="text-text-muted-primary">{prompt}</span>
          )}
        </div>
        {/* W90a2: the Security code's ⓘ says what the code is (components/ui/InfoNote.tsx). */}
        {info ? <InfoNote name={INFO_NOTES.securityCode.name} words={INFO_NOTES.securityCode.words} className="relative w-32 shrink-0 self-stretch" /> : null}
      </div>
      <div aria-live="polite">
        {error ? (
          <p id={`${id}-error`} data-field-error="" className="mt-8 px-16 text-copy-12 text-text-error">
            {error}
          </p>
        ) : null}
      </div>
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
 * wallet, the line that says its own button pays (WQ128: Stripe's own button takes Pay Now's place); and with a
 * membership, the agreement, wrapped (W89d: `agreed.membership`). Type=nothing is PaymentSection's.
 *
 * W90b: the card's number, expiry and security code are Stripe's own fields, mounted in the boxes.
 *
 * W90d2 (WQ175; Wayne, 2 Dec): a wallet this device can't pay with is not drawn (it was greyed, with a line saying
 * so). Figma draws every arrangement with both wallets, so the three WQ175 makes are the component's own layout with
 * the missing options left out, as Figma's auto layout would leave them (the W90d2 report lists them as not drawn):
 *  - one wallet: the row holds two, sharing it equally (each fills, as the three do); the phone's stack holds two;
 *  - neither wallet, no saved card: there is nothing to choose, so no choice is drawn: the note, then what the card
 *    asks for, 16px below (the column's own gap), on a phone too;
 *  - neither wallet, a saved card: two choices, Saved Card and New Card: from 768px the saved card on its own row and
 *    New Card alone in the row beneath, the row's whole width; on a phone the stack of two.
 */
export function PaymentMethods(props: PaymentMethodsProps) {
  const { device, savedCard, payWith, onPayWith, membershipTerms, card = null, wallets } = props
  const name = useId()
  const hasSaved = savedCard !== null && savedCard.last4 !== null
  const options: { value: PayWith; words: string; marks: ReactNode }[] = [
    ...(hasSaved ? [{ value: 'saved_card' as const, words: COPY.savedCard(savedCard.last4 ?? ''), marks: <PaymentMark brand={savedCard.brand ?? ''} /> }] : []),
    { value: 'card', words: hasSaved ? COPY.newCard : COPY.card, marks: CARD_MARKS },
    ...(wallets.includes('apple_pay') ? [{ value: 'apple_pay' as const, words: COPY.applePay, marks: <PaymentMark brand="apple-pay" /> }] : []),
    ...(wallets.includes('google_pay') ? [{ value: 'google_pay' as const, words: COPY.googlePay, marks: <PaymentMark brand="google-pay" /> }] : []),
  ]
  /** WQ175: with a card as the only way to pay there is no choice to draw. */
  const choice = options.length > 1

  const cardFields = (
    <div data-checkout-card-fields="" className="flex flex-col gap-8">
      <StripeFieldBox field="cardNumber" prompt={COPY.cardNumber} card={card} />
      {/* Expiry and Security code share the row equally, as drawn, each never narrower than its own prompt needs
          (WQ252: at a phone's 16px, "Security code" is 100px wide beside its ⓘ, "Expiry (MM/YY)" 114; 54 and 22px of
          each box are not the words'). So where half the row is too little for Security code (the account's card popup
          on a 390px phone, 147 of the 154 it needs) Expiry gives it the difference; and where the two no longer fit
          (that popup under 386px, the checkout under 354px) Expiry stands above it, each the whole width (W92i: the
          W92h report's noticed 6, which a container query did for the popup alone). */}
      <div data-checkout-card-row="" className="flex flex-wrap items-start gap-8">
        <StripeFieldBox field="cardExpiry" prompt={COPY.expiry} card={card} className="min-w-[8.5rem] flex-1" />
        <StripeFieldBox field="cardCvc" prompt={COPY.securityCode} info card={card} className="min-w-[9.625rem] flex-1" />
      </div>
      <TextInput label={COPY.nameOnCard} autoComplete="cc-name" maxLength={100} value={props.cardName} onValue={props.onCardName} id={fieldIdOf('card.name')} error={card?.errors.name ?? null} />
      {/* The last field and, under it, the bank's own words for a card it refused (W89a plan 3.1 step 7). They share a
          place in the column, so the words' empty place takes no gap of its own. */}
      <div className="flex flex-col">
        <TextInput label={COPY.cardPostcode} autoComplete="postal-code" autoCapitalize="characters" maxLength={12} value={props.cardPostcode} onValue={props.onCardPostcode} id={fieldIdOf('card.postcode')} error={card?.errors.postcode ?? null} />
        <div aria-live="polite">
          {card?.errors.card ? (
            <p data-card-words="" className="mt-8 px-16 pb-4 text-copy-12 text-text-error">
              {card.errors.card}
            </p>
          ) : null}
        </div>
      </div>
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
    ...(wallet ? [<p key="wallet" className="text-copy-12 text-text-primary">{(props.walletLine ?? COPY.walletLine)(wallet)}</p>] : []),
  ]
  // A choice of ways to pay is a radio group; with one way there are no radios, so it is not called one. Either way a
  // CheckoutNotice link can still go to it.
  const group = { ...(choice ? ({ role: 'radiogroup', 'aria-label': COPY.payment } as const) : {}), id: fieldIdOf('payWith'), tabIndex: -1 } as const
  const note = <p className="text-copy-12 text-text-muted-primary">{COPY.secure}</p>

  // WQ175: nothing to choose (a card, on a device with neither wallet): the note, then what the card asks for, each
  // 16px below the last, at any width.
  if (!choice) {
    return (
      <div {...group} data-checkout-methods={device} data-checkout-choice="none" className="flex flex-col gap-16 outline-none">
        {note}
        {extras}
      </div>
    )
  }

  if (device === 'desktop') {
    const saved = options.filter((option) => option.value === 'saved_card')
    const row = options.filter((option) => option.value !== 'saved_card')
    const optionOf = (option: (typeof options)[number], marks: boolean) => (
      <PaymentMethodOption key={option.value} name={name} value={option.value} selected={payWith === option.value} onSelect={() => onPayWith(option.value)} className="min-w-0 flex-1" marks={marks ? option.marks : null}>
        {option.words}
      </PaymentMethodOption>
    )
    return (
      <div {...group} data-checkout-methods="desktop" className="flex flex-col gap-16 outline-none">
        {note}
        {saved.length > 0 ? <div className="flex flex-col overflow-clip rounded-s">{saved.map((option) => optionOf(option, true))}</div> : null}
        <div data-checkout-methods-row="" className="flex items-stretch gap-2 overflow-clip rounded-s">
          {row.map((option) => optionOf(option, false))}
        </div>
        {extras}
      </div>
    )
  }

  return (
    <div {...group} data-checkout-methods="mobile" className="flex flex-col gap-16 outline-none">
      {note}
      <div className="flex flex-col gap-2 overflow-clip rounded-s">
        {options.map((option) =>
          option.value === payWith && extras.length > 0 ? (
            // Figma's SelectedOption: the chosen way to pay, opened, holding what it asks for. W90d3 (Figma 975:5692,
            // 975:5712, read fresh): a wallet's box has 16px at its sides and its radio row none of its own; a card's
            // has 12, and its row 4 (975:5447). The radio stands 16px in either way.
            <div key={option.value} data-selected-option="" className={`flex flex-col gap-12 bg-surface-card py-16 ${wallet ? 'px-16' : 'px-12'}`}>
              <label className={`flex cursor-pointer items-center gap-12 ${wallet ? '' : 'px-4'}`}>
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

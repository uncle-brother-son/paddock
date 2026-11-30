'use client'

import { useId } from 'react'

import { Radio } from '@/components/ui/form-controls/Radio'
import { Select } from '@/components/ui/form-controls/Select'
import { TextInput } from '@/components/ui/form-controls/Field'
import { fieldIdOf } from '@/lib/checkout/check'
import { DATE_LENGTH } from '@/lib/checkout/dates'
import type { PersonFields } from '@/lib/checkout/form'
import { CHECKOUT_COPY as COPY, INFO_NOTES } from '@/lib/checkout/words'

import { Note, SectionTitle } from './parts'

/** One thing the offer's Select can add: a plan (with its two prices) or a pass. Every figure is the Worker's (W80a). */
export type OfferChoice =
  | { kind: 'membership'; value: string; label: string; note: string | null; monthly: string | null; yearly: string | null }
  | { kind: 'pass'; value: string; label: string; note: string }

/** The "No Selection" choice's value. */
export const NO_OFFER = 'none'

export type MembershipOfferSectionProps = {
  choices: readonly OfferChoice[]
  /** The choice in the bag, or NO_OFFER. */
  value: string
  onChoose: (value: string) => void
  billing: 'monthly' | 'yearly'
  onBilling: (billing: 'monthly' | 'yearly') => void
  /**
   * The buyer's fields (Figma's AttendeeFields, `showGuest`): their name and date of birth (backend log 10: 18 or over).
   * Null: none asked (signed in with a date of birth held). A name the account holds is shown disabled.
   */
  buyer: { person: PersonFields; onPerson: (change: Partial<PersonFields>) => void; held: { firstName: string | null; lastName: string | null } } | null
  errorAt: (path: string) => string | null
}

/**
 * Figma "MembershipOfferSection" (05 Modules > Checkout, 1157:18617): "Add a Membership or pass" and a Select of the
 * plans and passes on sale. State=start: "No Selection". State=membership: the plan's note (Core's), then Monthly and
 * Yearly as two wrapped choices with their prices at the right (Figma draws Checkboxes with the Radio in the box's
 * place: one of the two), then the buyer's First name, Last name and Date of birth. State=pass: its line "This pass
 * is valid for 6 months" (and the buyer's fields, which Figma doesn't draw there but the Worker asks for). Choosing adds it to the bag in place of any other, and the checkout is quoted again (Figma's
 * own description); WQ130: shown only when the Worker's quote says so.
 */
export function MembershipOfferSection({ choices, value, onChoose, billing, onBilling, buyer, errorAt }: MembershipOfferSectionProps) {
  const name = useId()
  const chosen = choices.find((choice) => choice.value === value) ?? null
  const options = [{ value: NO_OFFER, label: COPY.noSelection }, ...choices.map((choice) => ({ value: choice.value, label: choice.label }))]
  return (
    <section aria-labelledby="checkout-offer" data-checkout-section="offer" className="flex flex-col gap-16">
      <SectionTitle id="checkout-offer">{COPY.offer}</SectionTitle>
      <Select label={COPY.offer} value={chosen ? chosen.value : NO_OFFER} options={options} onValue={onChoose} />
      {chosen?.note ? <Note>{chosen.note}</Note> : null}
      {chosen?.kind === 'membership' ? (
        <div role="radiogroup" aria-label={COPY.billing} className="flex flex-col gap-8">
          {(
            [
              { billing: 'monthly', words: COPY.monthly, price: chosen.monthly },
              { billing: 'yearly', words: COPY.yearly, price: chosen.yearly },
            ] as const
          ).flatMap((row) =>
            row.price === null
              ? []
              : [
                  <label key={row.billing} className="flex cursor-pointer items-start gap-8 rounded-s bg-surface-card px-16 py-[calc((var(--spacing-6)_+_var(--spacing-16))_/_2)]">
                    <Radio name={name} value={row.billing} checked={billing === row.billing} onChange={() => onBilling(row.billing)} />
                    <span className="min-w-0 flex-1 pt-[calc((var(--spacing-20)_-_1cap)_/_2)] text-copy-12 text-text-primary">{row.words}</span>
                    <span className="shrink-0 pt-[calc((var(--spacing-20)_-_1cap)_/_2)] text-copy-12 whitespace-nowrap text-text-primary">{row.price}</span>
                  </label>,
                ],
          )}
        </div>
      ) : null}
      {/* A pass needs them too (the Worker asks a date of birth for either: 18 or over), though State=pass draws none. */}
      {chosen && buyer ? (
        <div className="flex flex-col gap-8">
          <div className="flex items-start gap-8">
            <TextInput
              className="min-w-0 flex-1"
              label={COPY.firstName}
              autoComplete="given-name"
              maxLength={100}
              value={buyer.held.firstName ?? buyer.person.firstName}
              onValue={(firstName) => buyer.onPerson({ firstName })}
              disabled={buyer.held.firstName !== null}
              id={fieldIdOf('buyer.firstName')}
              error={errorAt('buyer.firstName')}
            />
            <TextInput
              className="min-w-0 flex-1"
              label={COPY.lastName}
              autoComplete="family-name"
              maxLength={100}
              value={buyer.held.lastName ?? buyer.person.lastName}
              onValue={(lastName) => buyer.onPerson({ lastName })}
              disabled={buyer.held.lastName !== null}
              id={fieldIdOf('buyer.lastName')}
              error={errorAt('buyer.lastName')}
            />
          </div>
          <TextInput
            label={COPY.dateOfBirth}
            inputMode="numeric"
            autoComplete="bday"
            maxLength={DATE_LENGTH}
            icon="info"
            iconNote={INFO_NOTES.dateOfBirth}
            value={buyer.person.dateOfBirth}
            onValue={(dateOfBirth) => buyer.onPerson({ dateOfBirth })}
            id={fieldIdOf('buyer.dateOfBirth')}
            error={errorAt('buyer.dateOfBirth')}
          />
        </div>
      ) : null}
    </section>
  )
}

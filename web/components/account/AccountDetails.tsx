'use client'

import { useRef, useState, type FormEvent } from 'react'

import { SavedCard } from '@/components/components/cards/SavedCard'
import { ToastHost, useToast, type ToastMessage } from '@/components/components/feedback/Toast'
import { Button, SecondaryButton } from '@/components/ui/buttons/Button'
import { TextInput } from '@/components/ui/form-controls/Field'
import type { CustomerDetailsOutput } from '@/contracts/checkout'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import {
  addressFormOf,
  addressInputOf,
  dateOfBirthWords,
  detailsFormOf,
  detailsInputOf,
  formFieldOf,
  NO_ADDRESS,
  savedCardView,
  type AddressForm,
  type DetailsForm,
} from '@/lib/account/details'
import { DETAILS_PRESSES, type DetailsPresses } from '@/lib/account/presses'
import { ACCOUNT_DETAILS_COPY as COPY } from '@/lib/account/words'
import { ACCOUNT_WRITES, type AccountWrites } from '@/lib/account/writes'

import { Fault, HeadingKeepsFocus, Loading } from './account-parts'
import { failedToast, useAccountPress } from './useAccountPress'
import { useAccountRead } from './useAccountRead'

type Errors<Form> = Partial<Record<keyof Form, string>>

type SectionProps = {
  details: CustomerDetailsOutput
  /** The Worker's answer to a save: the details as they now stand. */
  onSaved: (details: CustomerDetailsOutput) => void
  show: (message: ToastMessage) => void
  press: ReturnType<typeof useAccountPress>
  writes: AccountWrites
}

/**
 * Figma "PersonalDetailsForm" (05 Modules, 1080:11245; on Personal info 1062:7950, on a phone 1081:12729): the page's
 * heading "Personal info" in Label 12; 16px under it the fields, 8px apart: First name and Last name side by side, the
 * email, Mobile number, the date of birth; 16px under them Save details (Button Type=primary). The email and the date of
 * birth can't be changed here: the date of birth as drawn (Input, State=disabled, with "Date of birth can’t be changed
 * online…" under it); the email the same until Change email is built (W92j, DETAILS_PRESSES.changeEmail; drawn as a
 * field with its note about the 6-digit code, which waits with it). Not drawn: no date of birth held (an empty field,
 * its own note).
 */
function PersonalDetailsSection({ details, onSaved, show, press, writes, presses }: SectionProps & { presses: DetailsPresses }) {
  const [form, setForm] = useState<DetailsForm>(() => detailsFormOf(details))
  // W92e4: the fields as this form last had them from the Worker (its read, or its own save's answer; never the address
  // save's, which it doesn't show): Save details sends them as `seen`, so only what the customer changed is written.
  const [shown, setShown] = useState<DetailsForm>(() => detailsFormOf(details))
  const [errors, setErrors] = useState<Errors<DetailsForm>>({})
  const change = (part: Partial<DetailsForm>) => {
    setForm((now) => ({ ...now, ...part }))
    setErrors((now) => {
      const next = { ...now }
      for (const key of Object.keys(part) as (keyof DetailsForm)[]) delete next[key]
      return next
    })
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    const input = detailsInputOf(form, shown)
    const result = await press.send('details', input, (login, key) => writes.details(login, key, input))
    if (result === null) return
    if (result.kind === 'done') {
      onSaved(result.answer)
      setShown(detailsFormOf(result.answer))
      setForm(detailsFormOf(result.answer))
      setErrors({})
      show({ tone: 'success', words: COPY.detailsSaved })
      return
    }
    const field = result.kind === 'refused' ? formFieldOf(result.field, form) : null
    if (result.kind === 'refused' && field !== null) setErrors({ [field]: result.message })
    else show(failedToast(result, COPY.couldNotSave))
  }

  return (
    <form data-account-form="details" noValidate onSubmit={(event) => void save(event)} className="flex w-full flex-col items-start gap-16">
      <h1 className="text-label-12 text-text-primary">{COPY.personalInfo}</h1>
      <div className="flex w-full flex-col gap-8">
        <div className="flex items-start gap-8">
          <TextInput className="min-w-0 flex-1" label={COPY.firstName} autoComplete="given-name" maxLength={100} value={form.firstName} onValue={(firstName) => change({ firstName })} error={errors.firstName ?? null} />
          <TextInput className="min-w-0 flex-1" label={COPY.lastName} autoComplete="family-name" maxLength={100} value={form.lastName} onValue={(lastName) => change({ lastName })} error={errors.lastName ?? null} />
        </div>
        <TextInput label={COPY.email} type="email" value={details.email} onValue={() => {}} disabled={!presses.changeEmail} note={presses.changeEmail ? COPY.emailNote : null} />
        <TextInput label={COPY.mobile} type="tel" autoComplete="tel" maxLength={30} value={form.phone} onValue={(phone) => change({ phone })} error={errors.phone ?? null} />
        <TextInput label={COPY.dateOfBirth} value={dateOfBirthWords(details.dateOfBirth)} onValue={() => {}} disabled note={details.dateOfBirth ? COPY.dateOfBirthNote : COPY.noDateOfBirthNote} />
      </div>
      <Button type="submit" loading={press.busy === 'details'} disabled={press.othersBusy('details')} ring>
        {COPY.saveDetails}
      </Button>
    </form>
  )
}

/**
 * Figma "AddressForm" (05 Modules, 1080:11265): "Delivery address" in Label 12; 16px under it the fields, 8px apart:
 * the address, "Apartment, suite, etc. (optional)", Town or city and Postcode side by side, "United Kingdom" (Input,
 * State=disabled, with its ⓘ: "We deliver in the UK only.", WQ205); 16px under them Save address (Type=primary) and
 * Remove (Type=secondary), 8px apart. Left out (W92e report): the First name and Last name Figma draws over the
 * address (a saved address has no name of its own: an order's goes to the customer's) and the address field's search
 * icon (WQ95: typed, no lookup, as the checkout's AddressFields). Not drawn: no address saved (the fields empty, no
 * Remove).
 */
function AddressSection({ details, onSaved, show, press, writes }: SectionProps) {
  const [form, setForm] = useState<AddressForm>(() => addressFormOf(details))
  const [errors, setErrors] = useState<Errors<AddressForm>>({})
  const change = (part: Partial<AddressForm>) => {
    setForm((now) => ({ ...now, ...part }))
    setErrors((now) => {
      const next = { ...now }
      for (const key of Object.keys(part) as (keyof AddressForm)[]) delete next[key]
      return next
    })
  }

  const send = async (remove: boolean) => {
    const input = remove ? { address: null } : addressInputOf(form)
    const result = await press.send(remove ? 'remove-address' : 'address', input, (login, key) => writes.address(login, key, input))
    if (result === null) return
    if (result.kind === 'done') {
      onSaved(result.answer)
      setForm(remove ? NO_ADDRESS : addressFormOf(result.answer))
      setErrors({})
      show({ tone: 'success', words: remove ? COPY.addressRemoved : COPY.addressSaved })
      return
    }
    const field = result.kind === 'refused' ? formFieldOf(result.field, form) : null
    if (result.kind === 'refused' && field !== null) setErrors({ [field]: result.message })
    else show(failedToast(result, COPY.couldNotSave))
  }

  return (
    <form
      data-account-form="address"
      aria-labelledby="account-address"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void send(false)
      }}
      className="flex w-full flex-col items-start gap-16"
    >
      <h2 id="account-address" className="text-label-12 text-text-primary">
        {COPY.deliveryAddress}
      </h2>
      <div className="flex w-full flex-col gap-8">
        <TextInput label={COPY.addressLine1} autoComplete="shipping address-line1" maxLength={200} value={form.line1} onValue={(line1) => change({ line1 })} error={errors.line1 ?? null} />
        <TextInput label={COPY.addressLine2} autoComplete="shipping address-line2" maxLength={200} value={form.line2} onValue={(line2) => change({ line2 })} error={errors.line2 ?? null} />
        <div className="flex items-start gap-8">
          <TextInput className="min-w-0 flex-1" label={COPY.city} autoComplete="shipping address-level2" maxLength={100} value={form.city} onValue={(city) => change({ city })} error={errors.city ?? null} />
          <TextInput
            className="min-w-0 flex-1"
            label={COPY.postcode}
            autoComplete="shipping postal-code"
            autoCapitalize="characters"
            maxLength={12}
            value={form.postcode}
            onValue={(postcode) => change({ postcode })}
            error={errors.postcode ?? null}
          />
        </div>
        <TextInput label={COPY.countryLabel} value={COPY.country} onValue={() => {}} disabled icon="info" iconNote={COPY.countryNote} />
      </div>
      <div className="flex flex-wrap items-start gap-8">
        <Button type="submit" loading={press.busy === 'address'} disabled={press.othersBusy('address')} ring>
          {COPY.saveAddress}
        </Button>
        {details.address ? (
          <SecondaryButton loading={press.busy === 'remove-address'} disabled={press.othersBusy('remove-address')} ring onClick={() => void send(true)}>
            {COPY.remove}
          </SecondaryButton>
        ) : null}
      </div>
    </form>
  )
}

/**
 * Figma's SavedCardsSection (Personal info 1062:7950; No saved cards 1180:23182): "Saved card" in Label 12; 16px under
 * it the card (SavedCard) in a list of three columns 8px apart from a width of 560px (one under it, as the phone draws
 * it); 16px under that its note in Copy 12 Text/Muted Primary. G14: one card a customer, so Add card only when there is
 * none (1180:23182's tile); both presses are W92h's (DETAILS_PRESSES), with the note's "Replace it at any time.".
 */
function SavedCardSection({ details, presses }: { details: CustomerDetailsOutput; presses: DetailsPresses }) {
  const card = savedCardView(details.savedCard)
  return (
    <section data-account-section="card" aria-labelledby="account-card" className="@container flex w-full flex-col items-start gap-16">
      <h2 id="account-card" className="text-label-12 text-text-primary">
        {COPY.savedCard}
      </h2>
      {card ? (
        <ul className="grid w-full grid-cols-1 gap-8 @min-[560px]:grid-cols-3">
          <li>
            <SavedCard card={card} />
          </li>
        </ul>
      ) : null}
      <p className="text-copy-12 text-text-muted-primary">{card ? (presses.replaceCard ? `${COPY.cardNote} ${COPY.replaceAnyTime}` : COPY.cardNote) : COPY.noCard}</p>
    </section>
  )
}

/**
 * The account's Personal info (W92e; Figma 1062:7950, on a phone 1081:12729), inside AccountShell, a column 64px
 * apart: PersonalDetailsForm, AddressForm and the saved card. Each form saves on its own (a press key each), its
 * refusals in the Worker's words under the field they name, or else in a toast; "Details saved" and the rest in a toast
 * under the header (G22). One press at a time: while one is on its way, the page's other buttons are shown unavailable
 * (W92e2: State=disabled), so none is lost unseen. While `customer_details` is off, every press is refused in the
 * Worker's words (L-A2). W92e4: once read, the form's heading takes the focus from the one shown while it was read, if
 * that had it (HeadingKeepsFocus).
 */
export function AccountDetails({
  token,
  ask = ACCOUNT_ASKS.details,
  writes = ACCOUNT_WRITES,
  presses = DETAILS_PRESSES,
}: {
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
  ask?: AccountAsks['details']
  writes?: AccountWrites
  presses?: DetailsPresses
}) {
  const { state, retry } = useAccountRead(ask, 'details', token)
  const [saved, setSaved] = useState<CustomerDetailsOutput | null>(null)
  const details = saved ?? (state.status === 'answer' ? state.answer : null)
  const { toast, show, close } = useToast()
  const press = useAccountPress(token)
  const page = useRef<HTMLDivElement>(null)

  return (
    <div ref={page} data-account-details={details ? 'answer' : state.status} className="flex flex-col items-start gap-64">
      <HeadingKeepsFocus page={page} />
      {details ? (
        <>
          <PersonalDetailsSection details={details} onSaved={setSaved} show={show} press={press} writes={writes} presses={presses} />
          <AddressSection details={details} onSaved={setSaved} show={show} press={press} writes={writes} />
          <SavedCardSection details={details} presses={presses} />
        </>
      ) : (
        <div className="flex flex-col items-start gap-16">
          <h1 className="text-label-12 text-text-primary">{COPY.personalInfo}</h1>
          {state.status === 'loading' ? <Loading words={COPY.loadingDetails} /> : <Fault onRetry={retry} />}
        </div>
      )}
      <ToastHost toast={toast} onClose={close} />
    </div>
  )
}

'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'

import { AddCardTile } from '@/components/components/cards/AddCardTile'
import { SavedCard } from '@/components/components/cards/SavedCard'
import { ToastHost, useToast, type ToastMessage } from '@/components/components/feedback/Toast'
import { useAccount } from '@/components/frame/useAccount'
import { Button, SecondaryButton } from '@/components/ui/buttons/Button'
import { TextInput } from '@/components/ui/form-controls/Field'
import type { CustomerDetailsOutput } from '@/contracts/checkout'
import type { CustomerCardSaveOutput } from '@/contracts/customer-account'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { cardRecurringOf, cardSavedToast, type CardPopupMode } from '@/lib/account/card'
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
import { ACCOUNT_CARD_COPY as CARD, ACCOUNT_DETAILS_COPY as COPY } from '@/lib/account/words'
import { ACCOUNT_WRITES, type AccountWrites } from '@/lib/account/writes'
import type { PaymentSeam, RecurringRequest } from '@/lib/checkout/payment-seam'

import { Fault, focusHeading, HeadingKeepsFocus, Loading, PressLink } from './account-parts'
import { CardPopup } from './CardPopup'
import { failedToast, loginToken, useAccountPress } from './useAccountPress'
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
 * none (1180:23182's tile, AddCardTile, where the card would be, its note still under it as drawn).
 *
 * W92h: both presses are built (DETAILS_PRESSES.replaceCard), with the note's "Replace it at any time.": Replace card
 * (on the SavedCard) and Add card (in the tile) open the page's card popup (`onCard`). W92e2: neither can be pressed
 * while another of the page's presses is on its way (`unavailable`).
 */
function SavedCardSection({ details, presses, onCard, unavailable }: { details: CustomerDetailsOutput; presses: DetailsPresses; onCard: () => void; unavailable: boolean }) {
  const card = savedCardView(details.savedCard)
  // A press that only opens the popup is never on its way itself.
  const press = (words: string) => (
    <PressLink onPress={onCard} busy={false} unavailable={unavailable} busyWords="">
      {words}
    </PressLink>
  )
  return (
    <section data-account-section="card" aria-labelledby="account-card" className="@container flex w-full flex-col items-start gap-16">
      <h2 id="account-card" className="text-label-12 text-text-primary">
        {COPY.savedCard}
      </h2>
      {card || presses.replaceCard ? (
        <ul className="grid w-full grid-cols-1 gap-8 @min-[560px]:grid-cols-3">
          <li>{card ? <SavedCard card={card} actions={presses.replaceCard ? press(CARD.replaceCard) : null} /> : <AddCardTile>{press(CARD.addCard)}</AddCardTile>}</li>
        </ul>
      ) : null}
      <p className="text-copy-12 text-text-muted-primary">{card ? (presses.replaceCard ? `${COPY.cardNote} ${COPY.replaceAnyTime}` : COPY.cardNote) : COPY.noCard}</p>
    </section>
  )
}

/**
 * W92h: what Apple Pay is told of a member's renewals (lib/account/card.ts, `cardRecurringOf`), for the card popup.
 * Personal info doesn't hold the memberships, so they are read when the popup is first opened (`wanted`), and again at
 * a later opening if that read gave no answer. A customer whose menu has no Membership has none (null, nothing is
 * read). Undefined until it is known: the popup offers no wallet until then (a typed card needs nothing of it).
 */
function useCardRecurring(wanted: boolean, member: boolean, ask: AccountAsks['memberships'], token: () => Promise<string | null>): RecurringRequest | null | undefined {
  const [read, setRead] = useState<RecurringRequest | null | undefined>(undefined)
  const known = read !== undefined
  useEffect(() => {
    if (!wanted || !member || known) return
    let stopped = false
    void (async () => {
      const login = await token().catch(() => null)
      const answer = login ? await ask(login) : null
      if (stopped || answer?.kind !== 'answer') return
      setRead(cardRecurringOf(answer.answer.memberships, window.location.origin))
    })()
    return () => {
      stopped = true
    }
    // The read and the token are the page's own for its whole life (a story's are made once).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, member, known])
  return member ? read : null
}

/**
 * The account's Personal info (W92e; Figma 1062:7950, on a phone 1081:12729), inside AccountShell, a column 64px
 * apart: PersonalDetailsForm, AddressForm and the saved card. Each form saves on its own (a press key each), its
 * refusals in the Worker's words under the field they name, or else in a toast; "Details saved" and the rest in a toast
 * under the header (G22). One press at a time: while one is on its way, the page's other buttons are shown unavailable
 * (W92e2: State=disabled), so none is lost unseen. While `customer_details` is off, every press is refused in the
 * Worker's words (L-A2). W92e4: once read, the form's heading takes the focus from the one shown while it was read, if
 * that had it (HeadingKeepsFocus).
 *
 * W92h: Replace card (a card saved) and Add card (none, G14) open the card popup (CardPopup: Update card, Add card).
 * Once the card is saved the popup closes, the new card shows at once (its brand, last four and expiry, from the
 * Worker's answer) and the toast says so ("Card replaced", "Card added"; with the Worker's words after it while a
 * membership's renewals are still being moved to the card). A save with no answer may have gone through: the saved card
 * is read again behind the popup. While `customer_cards` is off, Save card is refused in the Worker's words. Once a card
 * is added its tile (and Add card) is gone, so the Saved card heading takes the focus as the popup closes.
 */
export function AccountDetails({
  token,
  ask = ACCOUNT_ASKS.details,
  askMemberships = ACCOUNT_ASKS.memberships,
  writes = ACCOUNT_WRITES,
  presses = DETAILS_PRESSES,
  cardSeam,
}: {
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
  ask?: AccountAsks['details']
  /** W92h: the memberships, for what Apple Pay is told of a member's renewals when the card popup opens. */
  askMemberships?: AccountAsks['memberships']
  writes?: AccountWrites
  presses?: DetailsPresses
  /** W92h: Stripe for the card popup (the checkout's, lib/checkout/stripe.ts); a story gives a fake. */
  cardSeam?: PaymentSeam
}) {
  const account = useAccount()
  const { state, retry } = useAccountRead(ask, 'details', token)
  const [saved, setSaved] = useState<CustomerDetailsOutput | null>(null)
  const details = saved ?? (state.status === 'answer' ? state.answer : null)
  const { toast, show, close } = useToast()
  const press = useAccountPress(token)
  const page = useRef<HTMLDivElement>(null)

  // --- W92h: the card popup.
  const [cardOpen, setCardOpen] = useState(false)
  const member = account.state.status === 'signed_in' && account.state.me.sections.includes('membership')
  const recurring = useCardRecurring(cardOpen, member, askMemberships, token ?? loginToken)
  const cardMode: CardPopupMode = details?.savedCard ? 'update' : 'add'
  // `mode`: the popup the customer opened (a save with no answer, read again behind the popup, may already show the card
  // they added: the toast still says "Card added").
  const onCardSaved = (answer: CustomerCardSaveOutput, mode: CardPopupMode) => {
    setCardOpen(false)
    if (details) setSaved({ ...details, savedCard: answer.card })
    show({ tone: 'success', words: cardSavedToast(mode, answer) })
  }
  // When the popup closes it gives the focus back to the press that opened it (an effect of the popup's, run before the
  // page's). Add card goes with its tile once a card is saved (and when the card read again behind the popup shows
  // one): with no press to go back to, the Saved card heading takes the focus (by script only), rather than the page
  // losing it as the popup slides away.
  const wasCardOpen = useRef(false)
  useEffect(() => {
    const was = wasCardOpen.current
    wasCardOpen.current = cardOpen
    if (!was || cardOpen) return
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body && !active.closest('[data-card-popup]')) return
    const heading = page.current?.querySelector('#account-card')
    if (heading instanceof HTMLElement) focusHeading(heading)
  }, [cardOpen])
  /** The saved card as the Worker has it now, and nothing else of the read (the forms keep what is typed in them). */
  const readCardAgain = async () => {
    const login = await (token ?? loginToken)().catch(() => null)
    const read = login ? await ask(login) : null
    if (read?.kind !== 'answer') return
    const { savedCard } = read.answer
    setSaved((now) => {
      const shown = now ?? details
      return shown ? { ...shown, savedCard } : now
    })
  }

  return (
    <div ref={page} data-account-details={details ? 'answer' : state.status} className="flex flex-col items-start gap-64">
      <HeadingKeepsFocus page={page} />
      {details ? (
        <>
          <PersonalDetailsSection details={details} onSaved={setSaved} show={show} press={press} writes={writes} presses={presses} />
          <AddressSection details={details} onSaved={setSaved} show={show} press={press} writes={writes} />
          <SavedCardSection details={details} presses={presses} onCard={() => setCardOpen(true)} unavailable={press.busy !== null} />
        </>
      ) : (
        <div className="flex flex-col items-start gap-16">
          <h1 className="text-label-12 text-text-primary">{COPY.personalInfo}</h1>
          {state.status === 'loading' ? <Loading words={COPY.loadingDetails} /> : <Fault onRetry={retry} />}
        </div>
      )}
      <ToastHost toast={toast} onClose={close} />
      {/* Drawn, shut, while its presses are offered, so it rises when one is pressed (nothing of Stripe's until then). */}
      {details && presses.replaceCard ? (
        <CardPopup
          open={cardOpen}
          mode={cardMode}
          recurring={recurring}
          calls={writes}
          seam={cardSeam}
          token={token}
          onClose={() => setCardOpen(false)}
          onSaved={onCardSaved}
          onStale={() => void readCardAgain()}
        />
      ) : null}
    </div>
  )
}

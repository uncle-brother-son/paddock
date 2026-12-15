'use client'

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'

import { DetailRow } from '@/components/components/cards/DetailRow'
import { useAccount } from '@/components/frame/useAccount'
import { BigButton, BigSecondaryButton } from '@/components/ui/buttons/Button'
import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { TextInput } from '@/components/ui/form-controls/Field'
import { THERE_WHEN_EMPTY } from '@/components/ui/said'
import { BusyNote } from '@/components/ui/Spinner'
import type { BookingGuestQuote } from '@/contracts/booking-changes'
import { guestCallsOf, guestPriceLine, guestProblems, guestSessionLine, NO_GUEST, type AddGuestView, type GuestFields } from '@/lib/account/booking-changes'
import { someMoney } from '@/lib/account/bookings'
import { NOTHING_CHOSEN } from '@/lib/account/change-pay'
import { ACCOUNT_BOOKING_CHANGE_COPY as WORDS } from '@/lib/account/words'
import { CHECKOUT_COPY, INFO_NOTES } from '@/lib/checkout/words'

import type { BookingChangeProps } from './AddOnsChange'
import { ChangePayStep } from './ChangePayPopup'
import { ChangePopup, type ChangePopupParts } from './ChangePopup'
import { loginToken } from './useAccountPress'

type AddGuestProps = BookingChangeProps & { view: AddGuestView }

/** What asking what a guest costs came to: being asked; answered; refused, in the Worker's words; or not answered. */
type Asked = { kind: 'asking' } | { kind: 'answered' } | { kind: 'refused'; words: string } | { kind: 'fault' }

/** The popup's two steps: who the guest is, with what a place costs; then the pay step every change shares. */
function GuestSteps({ open, view, writes, token = loginToken, seam, clock, onClose, onPaid, onWaiting, onStale, ...parts }: AddGuestProps & ChangePopupParts) {
  const { popup, closeButton } = parts
  const account = useAccount()
  const id = useId()
  const [guest, setGuest] = useState(NO_GUEST)
  /** Continue has been pressed: a field missing or wrong says so from then on, until it is right. */
  const [checked, setChecked] = useState(false)
  const [paying, setPaying] = useState(false)

  // --- What one more person costs: the Worker's figure, asked as the popup opens and again on coming back to this step.
  const [quote, setQuote] = useState<BookingGuestQuote | null>(null)
  const [asked, setAsked] = useState<Asked>({ kind: 'asking' })
  /** Only the newest ask's answer is gone by (and none once the popup has gone). */
  const asks = useRef(0)
  const askNow = async () => {
    const login = await token().catch(() => null)
    return login ? writes.bookingGuestQuote(login, view.bookingId, { pay: NOTHING_CHOSEN }) : ({ kind: 'signed_out' } as const)
  }
  const onPrice = (result: Awaited<ReturnType<typeof askNow>>, mine: number) => {
    if (asks.current !== mine) return
    if (result.kind === 'signed_out') {
      // The frame asks again who is signed in, as a read does.
      void account.check()
      return onClose()
    }
    if (result.kind === 'done') {
      setQuote(result.answer)
      return setAsked({ kind: 'answered' })
    }
    if (result.kind === 'refused') {
      setAsked({ kind: 'refused', words: result.message })
      return onStale()
    }
    setAsked({ kind: 'fault' })
  }
  const askAgain = () => {
    const mine = (asks.current += 1)
    setAsked({ kind: 'asking' })
    void askNow().then((result) => onPrice(result, mine))
  }
  useEffect(() => {
    const mine = (asks.current += 1)
    void askNow().then((result) => onPrice(result, mine))
    return () => {
      asks.current += 1
    }
    // Made afresh at each opening, with the page's calls and token for its life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // What had the focus goes with each step, and with the form when the Worker refuses: it goes to Close. Not as the popup
  // opens, when usePopup moves it there.
  const drawn = `${paying}:${asked.kind === 'refused'}`
  const was = useRef(drawn)
  useEffect(() => {
    if (was.current === drawn) return
    was.current = drawn
    if (open && popup.current && !popup.current.contains(document.activeElement)) closeButton.current?.focus({ preventScroll: true })
  }, [open, drawn, popup, closeButton])

  if (paying) {
    return (
      <ChangePayStep
        {...parts}
        open={open}
        change={{ note: WORDS.guestNote, confirm: WORDS.guestConfirm }}
        calls={guestCallsOf(writes, view, guest)}
        seam={seam}
        token={token}
        clock={clock}
        onPaid={onPaid}
        onWaiting={onWaiting}
        onStale={onStale}
        onBack={() => {
          setPaying(false)
          askAgain()
        }}
        onGone={onClose}
      />
    )
  }

  // W92z2 (the W92z audit's M-a11y 1): the element a refusal's words are put into. It is there from the popup's opening
  // (the same element under the form and in its place: its key), so a screen reader reads the words out as they
  // arrive; made together with its words, as it was, it was often skipped. Empty, it takes no room (THERE_WHEN_EMPTY).
  const refusal = (
    <p key="refusal" role="status" {...(asked.kind === 'refused' ? { 'data-add-guest': 'refused' } : {})} className={`${THERE_WHEN_EMPTY} text-copy-14 text-text-primary`}>
      {asked.kind === 'refused' ? asked.words : null}
    </p>
  )

  if (asked.kind === 'refused') {
    return (
      <>
        {refusal}
        <BigSecondaryButton onClick={onClose}>{WORDS.close}</BigSecondaryButton>
      </>
    )
  }

  const problems = guestProblems(guest)
  const field = (name: keyof GuestFields) => ({ id: `${id}-${name}`, error: checked ? (problems.find((problem) => problem.field === name)?.message ?? null) : null })
  const set = (change: Partial<GuestFields>) => setGuest((now) => ({ ...now, ...change }))
  const onContinue = (event: FormEvent) => {
    event.preventDefault()
    if (asked.kind === 'fault') return askAgain()
    // The price is shown before anything is agreed to.
    if (asked.kind !== 'answered') return
    const first = problems[0]
    if (!first) return setPaying(true)
    setChecked(true)
    document.getElementById(`${id}-${first.field}`)?.focus()
  }
  const asking = asked.kind === 'asking'
  const over18 = field('over18')

  return (
    <>
      {refusal}
      <ul data-add-guest="summary" className="flex flex-col gap-4 rounded-s bg-surface-card p-16">
        {[guestSessionLine(view), guestPriceLine(quote)].map((row) => (
          <DetailRow key={row.key} label={row.label} status={null} value={row.value} />
        ))}
      </ul>
      <form data-add-guest="form" noValidate onSubmit={onContinue} className="flex flex-col gap-32">
        <div className="flex flex-col gap-16">
          {/* The checkout's fields for a guest (components/modules/checkout/PartySection.tsx), as it draws them. */}
          <div className="flex flex-col gap-8">
            <div className="flex items-start gap-8">
              <TextInput className="min-w-0 flex-1" label={CHECKOUT_COPY.firstName} autoComplete="off" maxLength={100} value={guest.firstName} onValue={(firstName) => set({ firstName })} {...field('firstName')} />
              <TextInput className="min-w-0 flex-1" label={CHECKOUT_COPY.lastName} autoComplete="off" maxLength={100} value={guest.lastName} onValue={(lastName) => set({ lastName })} {...field('lastName')} />
            </div>
            <TextInput label={CHECKOUT_COPY.email} type="email" autoComplete="off" maxLength={320} icon="info" iconNote={INFO_NOTES.guestEmail} value={guest.email} onValue={(email) => set({ email })} {...field('email')} />
          </div>
          <Checkbox wrapped checked={guest.over18} onChange={(confirmed) => set({ over18: confirmed })} error={over18.error} inputId={over18.id}>
            {CHECKOUT_COPY.over18Booking}
          </Checkbox>
        </div>
        {asked.kind === 'fault' ? (
          <p role="alert" data-add-guest="fault" className="text-copy-12 text-text-error">
            {WORDS.noPrice}
          </p>
        ) : null}
        <div className="flex flex-col">
          <BigButton type="submit" loading={asking} ring>
            {asked.kind === 'fault' ? WORDS.tryAgain : quote !== null && !someMoney(quote.price) ? WORDS.carryOn : WORDS.continueToPayment}
          </BigButton>
          <BusyNote busy={asking} words={WORDS.checking} />
        </div>
        <BigSecondaryButton onClick={onClose}>{WORDS.cancel}</BigSecondaryButton>
      </form>
    </>
  )
}

/**
 * W92lmn (WQ195, WQ245): Add Guest, from the booking page's button. Figma draws the button alone (1175:14282, under Who's
 * coming), so the popup is built from the nearest drawn patterns: the pay popup every change stands in (ChangePopup), with
 * the checkout's own fields for a guest on it, then the pay step itself (ChangePayStep, W92k). From the top: the booking
 * and what one more person costs, on Surface/Card; First name and Last name side by side, Email with its ⓘ, the 18 or over
 * tick; Continue to payment and Cancel, 32px apart as Pay and Back are.
 *
 * The price is the Worker's, asked as the popup opens, so a full session (or any other refusal) says so before anything is
 * typed. Continue checks the fields in the checkout's words and goes to the first that is wrong; the Worker checks them
 * again with the press. Back comes back to the fields as they were typed, and asks the price again.
 */
export function AddGuestPopup(props: AddGuestProps) {
  return (
    <ChangePopup open={props.open} title={WORDS.guestTitle} onClose={props.onClose}>
      {(parts) => <GuestSteps {...props} {...parts} />}
    </ChangePopup>
  )
}

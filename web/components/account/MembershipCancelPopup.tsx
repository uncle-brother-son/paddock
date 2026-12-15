'use client'

import { useEffect, useId, useRef, useState } from 'react'

import { Icon } from '@/components/brand/Icon'
import { DetailRow } from '@/components/components/cards/DetailRow'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { useAccount } from '@/components/frame/useAccount'
import { BigButton, BigSecondaryButton } from '@/components/ui/buttons/Button'
import { Overlay } from '@/components/ui/media/Overlay'
import { THERE_WHEN_EMPTY } from '@/components/ui/said'
import { BusyNote } from '@/components/ui/Spinner'
import { usePopup } from '@/components/ui/usePopup'
import type { CustomerMembershipCancelOutput } from '@/contracts/customer-account'
import { changedQuoteOf, MEMBERSHIP_FIGURES_CHANGED, MEMBERSHIP_TRY_AGAIN, type MembershipCancelCalls, type MembershipQuoteView } from '@/lib/account/membership-cancel'
import { ACCOUNT_MEMBERSHIP_CANCEL_COPY as WORDS } from '@/lib/account/words'

import { loginToken, useAccountPress } from './useAccountPress'

type Cancellable = Extract<MembershipQuoteView, { kind: 'cancellable' }>

/**
 * What the popup shows under its title:
 * - `asking`: the quote being read (Cancel membership shows the loading ring);
 * - `quote`: when it would end and the payments still to make, to confirm;
 * - `refused`: why it can't be cancelled, in the Worker's words (the quote's `blocked`, or the cancel's refusal), in the
 *   question's place, with Keep membership alone (not drawn);
 * - `fault`: the quote couldn't be read, with Try again (not drawn).
 */
type Step = { kind: 'asking' } | { kind: 'quote'; quote: Cancellable } | { kind: 'refused'; words: string } | { kind: 'fault' }

type MembershipCancelPopupProps = {
  open: boolean
  /** The membership the page's Cancel membership was pressed on. */
  membershipId: string
  calls: MembershipCancelCalls
  /** The login's token; a story gives its own. */
  token: (() => Promise<string | null>) | undefined
  onClose: () => void
  /** The cancel went through, with what came back: the page closes the popup, says so and reads the membership again. */
  onCancelled: (done: CustomerMembershipCancelOutput) => void
  /** The membership isn't as the page shows it (a refusal; a press the Worker gave up on): the page reads it again. */
  onStale: () => void
}

/**
 * W92g: Figma's "Cancel membership" popup (02 Designs - Stage 1: over its page 1170:12340, on a phone 1177:20580), drawn
 * for a membership with no more payments; G20 (payments still to make inside the minimum term) in the same layout with
 * the lead's draft words. Dark, on Surface/Primary with 4px corners, 16px inside and 32px between its parts: ModalHeader
 * (its title in Label 12, Close at the right); the question in Copy 14; the summary on Surface/Card (16px inside, its
 * DetailRows 4px apart on a phone and 8px on a wider page, as the two frames draw them); the note in Copy 12
 * Text/Muted Primary; Cancel membership (Button primary, Big) and Keep membership (secondary, Big), the whole width, 8px
 * apart (the frames' ButtonGroup).
 *
 * Opening asks the Worker when a cancel would end it now (its quote: a read), Cancel membership showing the loading ring
 * meanwhile. Cancel membership sends the cancel with its press key and the day and payments shown (R7): if they have
 * changed, the Worker refuses, its words say so over the new figures, to confirm again. Any other refusal is shown in
 * the Worker's words, with Keep membership alone, and the page reads the membership again. No answer keeps the press's
 * key, so pressing again gets what the Worker did (never a second cancel).
 *
 * The popup is the Cancel booking popup's (CancelPopup, W92f) and SignInPopup's: a layer of its own with its shade, 16px
 * in from a phone's sides and 80 down, 576 wide in the middle of a wider window (as drawn), scrolling when taller than
 * the window; it rises from below over the long duration with the smooth curve while the shade fades in (at once with
 * reduced motion). The page draws it, shut, while it offers Cancel membership, so it can rise when pressed. By the build
 * standards (usePopup): focus moves to Close, and back to Close when the button that had it goes; the page behind is
 * inert; Esc, Close, Keep membership and the shade close it, but not while the cancel is on its way (its answer must be
 * seen).
 */
export function MembershipCancelPopup({ open, membershipId, calls, token = loginToken, onClose, onCancelled, onStale }: MembershipCancelPopupProps) {
  const titleId = useId()
  const popup = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const account = useAccount()
  const press = useAccountPress(token)
  const pressing = press.busy !== null
  const [step, setStep] = useState<Step>({ kind: 'asking' })
  /** The Worker's words when the day or the payments changed since they were shown (R7), over the new ones. */
  const [changed, setChanged] = useState<string | null>(null)
  /** The cancel got no answer, or (W92fg-fixes, S1) was rolled back with nothing changed: pressing again is safe. */
  const [pressError, setPressError] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)

  // Opened again, it starts afresh (state adjusted as the popup is drawn: React's way for a change of what it is given).
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setStep({ kind: 'asking' })
      setChanged(null)
      setPressError(null)
    }
  }

  const close = () => {
    if (!pressing) onClose()
  }
  usePopup({ open, onClose: close, popup, firstFocus: closeButton })

  useEffect(() => {
    if (!open) return
    let stopped = false
    void (async () => {
      const login = await token().catch(() => null)
      const read = login ? await calls.quote(login) : ({ kind: 'signed_out' } as const)
      if (stopped) return
      if (read.kind === 'done') return setStep(read.answer.kind === 'cancellable' ? { kind: 'quote', quote: read.answer } : { kind: 'refused', words: read.answer.words })
      if (read.kind === 'refused') return setStep({ kind: 'refused', words: read.message })
      // A login the Worker won't take: the frame asks again who is signed in, as a read does.
      if (read.kind === 'signed_out') void account.check()
      setStep({ kind: 'fault' })
    })()
    return () => {
      stopped = true
    }
    // The calls and the token are the page's for the popup's life (a story's are made once); `asked` asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, asked])

  // A refusal means the membership isn't as the page shows it (already set to end, a payment date being changed...).
  const refused = step.kind === 'refused'
  useEffect(() => {
    if (refused) onStale()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refused])

  // The button that had the focus may go with a step (Cancel membership with a refusal, for Try again): it stays in the popup.
  useEffect(() => {
    if (open && popup.current && !popup.current.contains(document.activeElement)) closeButton.current?.focus({ preventScroll: true })
  }, [open, step.kind])

  const askAgain = () => {
    setStep({ kind: 'asking' })
    setAsked((now) => now + 1)
  }

  // The press is the membership's own (the page draws a popup for each): its key is never another membership's.
  const pressName = `cancel:membership:${membershipId}`
  const confirm = async (quote: Cancellable) => {
    setChanged(null)
    setPressError(null)
    const result = await press.send(pressName, quote.confirmed, (login, key) => calls.cancel(login, key, quote.confirmed))
    if (result === null) return
    if (result.kind === 'done') return onCancelled(result.answer)
    if (result.kind === 'refused' && result.reason === MEMBERSHIP_FIGURES_CHANGED) {
      // W92fg-fixes (the W92g report's noticed 10): the new figures the refusal gives, at once; asked again only when it gives none.
      const fresh = changedQuoteOf(result)
      if (fresh?.kind === 'blocked') return setStep({ kind: 'refused', words: fresh.words })
      setChanged(result.message)
      return fresh ? setStep({ kind: 'quote', quote: fresh }) : askAgain()
    }
    // W92fg-fixes (S1): rolled back, nothing changed: the same figures, to press again (its key already let go).
    if (result.kind === 'refused' && result.reason === MEMBERSHIP_TRY_AGAIN) return setPressError(result.message)
    if (result.kind === 'refused') return setStep({ kind: 'refused', words: result.message })
    setPressError(WORDS.noAnswer)
    // A key the Worker gave up on: whatever became of that press, the page shows the membership as it now is.
    if (result.kind === 'stuck') onStale()
  }

  /** What the popup's status says: why it can't be cancelled, or that the quote couldn't be read; nothing otherwise. */
  const said = step.kind === 'refused' ? step.words : step.kind === 'fault' ? WORDS.noQuote : null

  return (
    // A layer of its own above the page (z-30), holding its own shade, as the sign-in popup's.
    <div data-frame-popup="" data-membership-cancel="host" className="pointer-events-none fixed inset-0 z-30">
      {/* The shade is drawn here; a press on it lands on the layer above it, which closes the popup as the shade would. */}
      <Overlay open={open} opening="duration-long" />
      {/* It scrolls (a popup taller than the window) only while open: shut, the popup waiting below the window would make
          it a region to scroll with nothing in it to reach by keyboard (the page keeps the popup drawn, shut). */}
      <div
        data-lenis-prevent=""
        data-membership-cancel="layer"
        className={`absolute inset-0 z-30 flex flex-col ${open ? 'pointer-events-auto overflow-y-auto' : 'overflow-hidden'}`}
        onClick={(event) => event.target === event.currentTarget && close()}
      >
        <div
          ref={popup}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-membership-cancel="popup"
          // Shut, it waits below the window; shown at once on opening, so focus can move in, and hidden once it has slid away.
          className={`mx-16 mt-80 mb-16 duration-long ease-smooth md:m-auto md:w-[576px] ${open ? 'visible translate-y-0 transition-[translate]' : 'invisible translate-y-[100dvh] transition-[translate,visibility]'}`}
        >
          <div data-theme="dark" data-membership-cancel="modal" data-step={step.kind} className="flex flex-col gap-32 rounded-s bg-surface-primary p-16">
            <div className="flex items-center justify-between gap-16">
              <h2 id={titleId} className="text-label-12 text-text-primary">
                {WORDS.title}
              </h2>
              {/* Figma's CloseButton, as the toast's: 12px tall, the MenuButton centred in it (its padding reaching above and below). */}
              <div className="flex h-12 shrink-0 items-center">
                <button ref={closeButton} type="button" onClick={close} {...(pressing ? { 'aria-disabled': true } : {})} className={FRAME_BUTTON}>
                  <Icon name="close" />
                  <FrameButtonLabel>{WORDS.close}</FrameButtonLabel>
                </button>
              </div>
            </div>
            {/* W92z2 (M-a11y 1): the one element a refusal's words, or a fault's, are put into: there from the opening,
                so a screen reader reads them out as they arrive. Empty, it takes no room (THERE_WHEN_EMPTY). In either
                step nothing else is drawn between the title and the buttons, so the words are where they were. */}
            <p role="status" {...(said ? { 'data-membership-cancel': step.kind } : {})} className={`${THERE_WHEN_EMPTY} text-copy-14 text-text-primary`}>
              {said}
            </p>
            {step.kind === 'quote' ? (
              <p data-membership-cancel="question" className="text-copy-14 text-text-primary">
                {step.quote.question}
              </p>
            ) : null}
            {changed && step.kind !== 'refused' ? (
              <p role="alert" data-membership-cancel="changed" className="text-copy-12 text-text-error">
                {changed}
              </p>
            ) : null}
            {step.kind === 'quote' ? (
              <ul data-membership-cancel="summary" className="flex flex-col gap-4 rounded-s bg-surface-card p-16 md:gap-8">
                {step.quote.rows.map((row) => (
                  <DetailRow key={row.key} label={row.label} status={null} value={row.value} />
                ))}
              </ul>
            ) : null}
            {step.kind === 'quote' ? (
              <p data-membership-cancel="note" className="text-copy-12 text-text-muted-primary">
                {step.quote.note}
              </p>
            ) : null}
            {pressError ? (
              <p role="alert" data-membership-cancel="no-answer" className="text-copy-12 text-text-error">
                {pressError}
              </p>
            ) : null}
            <div data-membership-cancel="buttons" className="flex flex-col gap-8">
              {step.kind === 'asking' || step.kind === 'quote' ? (
                <BigButton
                  onClick={() => {
                    if (step.kind === 'quote') void confirm(step.quote)
                  }}
                  loading={pressing || step.kind === 'asking'}
                  ring
                >
                  {WORDS.confirm}
                </BigButton>
              ) : null}
              {step.kind === 'fault' ? <BigButton onClick={askAgain}>{WORDS.tryAgain}</BigButton> : null}
              <BigSecondaryButton onClick={close} disabled={pressing}>
                {WORDS.keep}
              </BigSecondaryButton>
            </div>
            <BusyNote busy={step.kind === 'asking'} words={WORDS.checking} />
            <BusyNote busy={pressing} words={WORDS.cancelling} />
          </div>
        </div>
      </div>
    </div>
  )
}

'use client'

import { useEffect, useRef, useState } from 'react'

import { DetailRow } from '@/components/components/cards/DetailRow'
import { useAccount } from '@/components/frame/useAccount'
import { BigButton, BigSecondaryButton } from '@/components/ui/buttons/Button'
import { THERE_WHEN_EMPTY } from '@/components/ui/said'
import { BusyNote } from '@/components/ui/Spinner'
import type { BookingMoveQuote } from '@/contracts/booking-changes'
import { MOVE_FIGURES_CHANGED, moveAgreed, moveButtonWords, moveCallsOf, moveCosts, moveNote, moveRows, type MoveTo, type MoveView } from '@/lib/account/booking-changes'
import { toldOf } from '@/lib/account/cancel'
import { CHANGE_PRESS, changePaySentOf, NOTHING_CHOSEN } from '@/lib/account/change-pay'
import { ACCOUNT_BOOKING_CHANGE_COPY as WORDS, ACCOUNT_CHANGE_PAY_COPY } from '@/lib/account/words'
import type { AccountWrites } from '@/lib/account/writes'

import { ChangePopup, type ChangePopupParts } from './ChangePopup'
import { useAccountPress } from './useAccountPress'

type MoveConfirmProps = {
  open: boolean
  view: MoveView
  /** The session chosen. */
  to: MoveTo
  /** The page still offers the move: a refusal then goes back to the panel, to choose another session. */
  canChoose: boolean
  writes: AccountWrites
  token: () => Promise<string | null>
  /** It costs something: on to the pay step (WQ240). */
  onPay: () => void
  /** It cost nothing, and is made: when the booking is now. */
  onMoved: (startsAt: string) => void
  /** Back to the panel. */
  onBack: () => void
  onClose: () => void
  /** The booking may not be as the page shows it (a refusal; a press with no answer): the page reads it again. */
  onStale: () => void
}

/** What the popup knows of the move: being asked; what it comes to; why it can't be made, in the Worker's words; or not answered. */
type Asked = { kind: 'asking' } | { kind: 'quoted'; quote: BookingMoveQuote } | { kind: 'refused'; words: string } | { kind: 'fault' }

/** A row whose value is words: a session, which wraps on a narrow phone. */
const WORDY: readonly string[] = ['from', 'to']

function MoveSteps({ open, view, to, canChoose, writes, token, onPay, onMoved, onBack, onClose, onStale, working, onWorking, popup, closeButton }: MoveConfirmProps & ChangePopupParts) {
  const account = useAccount()
  const me = account.state.status === 'signed_in' ? account.state.me : null
  const press = useAccountPress(token)
  const [asked, setAsked] = useState<Asked>({ kind: 'asking' })
  /** What the last press came to, in the Worker's words or the popup's own. */
  const [notice, setNotice] = useState<string | null>(null)
  /** The last press got no answer: the booking may have been moved. */
  const [unanswered, setUnanswered] = useState(false)

  // --- What the move comes to: the Worker's quote, asked as the popup opens, and again when a press finds it changed.
  /** Only the newest ask's answer is gone by (and none once the popup has gone). */
  const asks = useRef(0)
  const askNow = async () => {
    const login = await token().catch(() => null)
    return login ? writes.bookingMoveQuote(login, view.bookingId, { session: to.id, pay: NOTHING_CHOSEN }) : ({ kind: 'signed_out' } as const)
  }
  const onQuote = (result: Awaited<ReturnType<typeof askNow>>, mine: number) => {
    if (asks.current !== mine) return
    if (result.kind === 'signed_out') {
      // The frame asks again who is signed in, as a read does.
      void account.check()
      return onClose()
    }
    if (result.kind === 'done') return setAsked({ kind: 'quoted', quote: result.answer })
    setNotice(null)
    if (result.kind !== 'refused') return setAsked({ kind: 'fault' })
    setAsked({ kind: 'refused', words: result.message })
    onStale()
  }
  const askAgain = () => {
    const mine = (asks.current += 1)
    setAsked({ kind: 'asking' })
    void askNow().then((result) => onQuote(result, mine))
  }
  useEffect(() => {
    const mine = (asks.current += 1)
    void askNow().then((result) => onQuote(result, mine))
    return () => {
      asks.current += 1
    }
    // Made afresh at each opening, with the page's calls and token for its life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // What had the focus goes when the Worker refuses: it goes to Close. Not as the popup opens, when usePopup moves it there.
  const refused = asked.kind === 'refused'
  const was = useRef(refused)
  useEffect(() => {
    if (was.current === refused) return
    was.current = refused
    if (open && popup.current && !popup.current.contains(document.activeElement)) closeButton.current?.focus({ preventScroll: true })
  }, [open, refused, popup, closeButton])

  // --- Confirm. A move that costs something goes on to the pay step, which makes it; any other is made by this press.
  const confirm = async () => {
    if (asked.kind !== 'quoted' || working) return
    const { quote } = asked
    if (moveCosts(quote)) return onPay()
    setNotice(null)
    onWorking(true)
    // What was shown, sent back as it came (R7): with nothing to pay, no way to pay goes with it.
    const sent = { session: to.id, pay: changePaySentOf(quote.pay, 'card'), agreed: moveAgreed(quote) }
    const result = await press.send(CHANGE_PRESS, sent, (login, key) => moveCallsOf(writes, view, to.id).pay(login, key, sent.pay, sent.agreed)).finally(() => onWorking(false))
    if (result === null) return
    setUnanswered(result.kind === 'no_answer' || result.kind === 'stuck')
    if (result.kind === 'done') return onMoved(quote.to.startsAt)
    // The press has already asked the frame who is signed in (useAccountPress).
    if (result.kind === 'signed_out') return onClose()
    if (result.kind !== 'refused') {
      // It may have gone through, so nothing is asked or changed here: the same press again is answered with what the Worker did.
      setNotice(ACCOUNT_CHANGE_PAY_COPY.noAnswer)
      return onStale()
    }
    if (result.reason !== null && MOVE_FIGURES_CHANGED.has(result.reason)) {
      setNotice(result.message)
      return askAgain()
    }
    setAsked({ kind: 'refused', words: result.message })
    onStale()
  }

  const quote = asked.kind === 'quoted' ? asked.quote : null
  const busy = working || asked.kind === 'asking'
  // After a press with no answer only that press can be sent again (W92lmn, as the pay step): Back leaves the popup, never
  // for another session, which would be a second move. Refused, there is only another session to choose, if one can be.
  const back = unanswered || (refused && !canChoose) ? onClose : onBack

  return (
    <>
      {/* W92z2 (the W92z audit's M-a11y 1): the element a refusal's words are put into, in the summary's place. It is
          there from the popup's opening, so a screen reader reads the words out as they arrive; made together with its
          words, as it was, it was often skipped. Empty, it takes no room (THERE_WHEN_EMPTY). */}
      <p role="status" {...(asked.kind === 'refused' ? { 'data-move': 'refused' } : {})} className={`${THERE_WHEN_EMPTY} text-copy-14 text-text-primary`}>
        {asked.kind === 'refused' ? asked.words : null}
      </p>
      {asked.kind === 'refused' ? null : (
        <ul data-move="summary" className="flex flex-col gap-4 rounded-s bg-surface-card p-16">
          {moveRows(view, to, quote).map((row) => (
            <DetailRow key={row.key} label={row.label} status={null} value={row.value} wraps={WORDY.includes(row.key)} />
          ))}
        </ul>
      )}
      {quote ? (
        <p data-move="note" className="text-copy-12 text-text-muted-primary">
          {moveNote(quote, toldOf(view.guests, me?.email ?? null))}
        </p>
      ) : null}
      {notice || asked.kind === 'fault' ? (
        <p role="alert" data-move="notice" className="text-copy-12 text-text-error">
          {notice ?? WORDS.noPrice}
        </p>
      ) : null}
      <div data-move="buttons" className="flex flex-col gap-8">
        {asked.kind === 'refused' ? null : (
          <div className="flex flex-col">
            <BigButton onClick={() => (asked.kind === 'fault' ? askAgain() : void confirm())} loading={busy} ring>
              {asked.kind === 'fault' ? WORDS.tryAgain : moveButtonWords(quote)}
            </BigButton>
            <BusyNote busy={busy} words={working ? WORDS.movingNow : WORDS.checking} />
          </div>
        )}
        <BigSecondaryButton onClick={back} disabled={working}>
          {refused && !canChoose ? WORDS.close : WORDS.back}
        </BigSecondaryButton>
      </div>
    </>
  )
}

/**
 * W92m: Figma's Move booking popup over the booking's own page (02 Designs - Stage 1: 1135:10620, on a phone 1177:20372),
 * once a session has been chosen in the panel: on the popup every change stands in (ChangePopup), at the width it is drawn
 * (462, the Cancel popup's). From the top: From, To, People and Price difference on Surface/Card; what becomes of their
 * session credit, whom the new time is sent to and where a difference goes; then "Confirm and pay £5" and Back, 8px apart
 * (as drawn; the pay popup's are 32).
 *
 * Every figure, the credit's outcome and every refusal is the Worker's (`bookingMoveQuote`), asked as the popup opens: the
 * panel's rows know nothing of this customer's own booking. Figma draws a move that costs more (WQ240: its Confirm goes on
 * to the pay step, ChangePayPopup, with store credit, a gift card and the ways to pay). Not drawn (G10), from the same
 * popup: the same price and a cheaper session, with nothing to pay, whose Confirm makes the move; and a refusal, its words
 * alone, with Back to choose another session, or Close once the booking can't be moved at all.
 *
 * A press that finds what it was shown changed says so in the Worker's words over the new figures. One with no answer keeps
 * its key and is the only one that can be sent, so the booking is never moved twice.
 */
export function MoveConfirmPopup(props: MoveConfirmProps) {
  return (
    <ChangePopup open={props.open} narrow title={WORDS.moveTitle} onClose={props.onClose}>
      {(parts) => <MoveSteps {...props} {...parts} />}
    </ChangePopup>
  )
}

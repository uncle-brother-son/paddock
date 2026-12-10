'use client'

import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react'

import { Icon } from '@/components/brand/Icon'
import { DetailRow } from '@/components/components/cards/DetailRow'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { useAccount } from '@/components/frame/useAccount'
import { useGridColumns } from '@/components/layout/useGridColumns'
import { AlternatePaymentMethods } from '@/components/modules/checkout/AlternatePaymentMethods'
import { DiscountGiftCardField } from '@/components/modules/checkout/DiscountGiftCardField'
import { PaymentMethods } from '@/components/modules/checkout/PaymentMethods'
import { NothingLeftToPay } from '@/components/modules/checkout/PaymentSection'
import { WalletButton } from '@/components/modules/checkout/WalletButton'
import { BigButton, BigSecondaryButton } from '@/components/ui/buttons/Button'
import { Overlay } from '@/components/ui/media/Overlay'
import { BusyNote } from '@/components/ui/Spinner'
import { usePopup } from '@/components/ui/usePopup'
import type { BookingChangePayAsk, BookingChangePayInput } from '@/contracts/booking-payments'
import {
  CHANGE_PRESS,
  CHANGE_QUOTE_PAUSE_MS,
  changePayChoice,
  changePayRows,
  changePaySentOf,
  changeSheetFor,
  giftCardApplied,
  giftCardWords,
  payForChange,
  type ChangePayAnswer,
  type ChangePayCalls,
  type ChangePayClock,
  type ChangePayShown,
} from '@/lib/account/change-pay'
import { ACCOUNT_CHANGE_PAY_COPY as WORDS } from '@/lib/account/words'
import { cardFieldProblems, EMPTY_CARD } from '@/lib/checkout/card-fields'
import { fieldIdOf } from '@/lib/checkout/check'
import type { PayWith } from '@/lib/checkout/form'
import type { CardFieldChange, CardFieldName, PaymentSeam, StripeOutcome, WalletKind, WalletSheet } from '@/lib/checkout/payment-seam'
import type { PaymentAsked } from '@/lib/checkout/place-order'
import { STRIPE_SEAM } from '@/lib/checkout/stripe'
import { isNothing } from '@/lib/checkout/summary'
import { WALLETS, walletsOffered, wayToPay, type WalletsSaid } from '@/lib/checkout/wallet'
import { CHECKOUT_COPY, PAYMENT_WORDS } from '@/lib/checkout/words'
import { pounds } from '@/lib/shop/money'

import { loginToken, useAccountPress } from './useAccountPress'

/** What the change being paid for says of itself, beside its lines (which come with its quote). */
export type ChangeToPayFor = {
  /** The line over the buttons ("Add-ons are paid as a separate order..."); null, none. */
  note: string | null
  /** What the button says, and does, when nothing is left for a card ("Add add-ons"). */
  confirm: string
}

type ChangePayCommon<Answer extends ChangePayAnswer> = {
  open: boolean
  change: ChangeToPayFor
  calls: ChangePayCalls<Answer>
  /** Stripe, as the checkout loads it (lib/checkout/stripe.ts); a story gives a fake. */
  seam?: PaymentSeam | undefined
  /** The login's token; a story gives its own. */
  token?: (() => Promise<string | null>) | undefined
  /** The time, for how long a payment is asked about; a story gives its own. */
  clock?: ChangePayClock | undefined
  /** The change is made, with what its press answered: the page closes the popup, says so and reads the booking again. */
  onPaid: (answer: Answer) => void
  /** The payment is still being confirmed: the page closes the popup, says so in these words and reads again. */
  onWaiting: (words: string) => void
  /** The booking may not be as the page shows it (a refusal; a press with no answer, which may have gone through): the page reads it again. */
  onStale: () => void
}

type ChangePayPopupProps<Answer extends ChangePayAnswer> = ChangePayCommon<Answer> & {
  /** The popup's title, the change's own ("Add add-ons"). */
  title: string
  onClose: () => void
  /** Back: the change's step before this one; left out, there is none and it closes the popup. */
  onBack?: (() => void) | undefined
}

/**
 * W92k (WQ240, WQ241, WQ245): Figma's "Add add-ons" pay popup (02 Designs - Stage 1: AddOnsPayModal 1399:34508, over its
 * page 1399:34496), for every change to a booking paid in the browser: add-ons, a dearer move, and a booking still waiting
 * for its payment (W92l to W92n). Dark, on Surface/Primary with 4px corners, 16px inside and 32px between its parts, Pay
 * and Back included (as drawn; the Cancel and card popups have 8 there): ModalHeader (its title in Label 12, Close at the
 * right), then the step (`ChangePayStep`). Not opened from any page yet: its stories only.
 *
 * The popup is the card popup's (CardPopup, W92h): a layer of its own with its shade, 16px in from a phone's sides and 80
 * down, 576 wide in the middle of a wider window (as drawn), scrolling when taller than the window, rising from below
 * while the shade fades in. Each opening starts afresh, and what it held (Stripe's fields, the wallets' buttons) goes once
 * it has slid shut. By the build standards (usePopup): focus moves to Close, and back to whatever opened it; the page
 * behind is inert; Esc, Close, Back and the shade close it, but not while a press is on its way (its answer must be seen).
 */
export function ChangePayPopup<Answer extends ChangePayAnswer>({ open, title, onClose, onBack, ...step }: ChangePayPopupProps<Answer>) {
  const titleId = useId()
  const popup = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [working, setWorking] = useState(false)
  /** The popup's latest opening (0: never opened), so each is made afresh (state adjusted as the popup is drawn, as CardPopup's). */
  const [turn, setTurn] = useState(open ? 1 : 0)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setTurn(turn + 1)
  }
  /** The last opening that has slid shut: what it held is gone (kept apart from `turn`: CardPopup's W93a note). */
  const [slidShut, setSlidShut] = useState(0)

  const close = () => {
    if (!working) onClose()
  }
  usePopup({ open, onClose: close, popup, firstFocus: closeButton })

  return (
    // A layer of its own above the page (z-30), holding its own shade, as the sign-in popup's.
    <div data-frame-popup="" data-change-pay="host" className="pointer-events-none fixed inset-0 z-30">
      {/* The shade is drawn here; a press on it lands on the layer above it, which closes the popup as the shade would. */}
      <Overlay open={open} opening="duration-long" />
      {/* It scrolls (a popup taller than the window) only while open: shut, the popup waiting below the window would make
          it a region to scroll with nothing in it to reach by keyboard (the page keeps the popup drawn, shut). */}
      <div
        data-lenis-prevent=""
        data-change-pay="layer"
        className={`absolute inset-0 z-30 flex flex-col ${open ? 'pointer-events-auto overflow-y-auto' : 'overflow-hidden'}`}
        onClick={(event) => event.target === event.currentTarget && close()}
      >
        <div
          ref={popup}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-change-pay="popup"
          // Shut, it waits below the window; shown at once on opening, so focus can move in, and hidden once it has slid away.
          className={`mx-16 mt-80 mb-16 duration-long ease-smooth md:m-auto md:w-[576px] ${open ? 'visible translate-y-0 transition-[translate]' : 'invisible translate-y-[100dvh] transition-[translate,visibility]'}`}
          // Slid shut, what it held goes (Stripe's fields with whatever was typed in them, the wallets' buttons).
          onTransitionEnd={(event) => {
            if (!open && event.target === event.currentTarget) setSlidShut(turn)
          }}
        >
          <div data-theme="dark" data-change-pay="modal" className="flex flex-col gap-32 rounded-s bg-surface-primary p-16">
            <div className="flex items-center justify-between gap-16">
              <h2 id={titleId} className="text-label-12 text-text-primary">
                {title}
              </h2>
              {/* Figma's CloseButton, as the toast's: 12px tall, the MenuButton centred in it (its padding reaching above and below). */}
              <div className="flex h-12 shrink-0 items-center">
                <button ref={closeButton} type="button" onClick={close} {...(working ? { 'aria-disabled': true } : {})} className={FRAME_BUTTON}>
                  <Icon name="close" />
                  <FrameButtonLabel>{WORDS.close}</FrameButtonLabel>
                </button>
              </div>
            </div>
            {turn > slidShut ? (
              <ChangePayStep key={turn} {...step} open={open} working={working} onWorking={setWorking} popup={popup} closeButton={closeButton} onBack={onBack ?? onClose} onGone={onClose} />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}

export type ChangePayStepProps<Answer extends ChangePayAnswer> = ChangePayCommon<Answer> & {
  /** A press is on its way: the popup that holds the step can't be closed meanwhile. */
  working: boolean
  onWorking: (working: boolean) => void
  /** The popup that holds the step and its Close: where the focus goes when what had it goes. */
  popup: RefObject<HTMLElement | null>
  closeButton: RefObject<HTMLButtonElement | null>
  onBack: () => void
  /** Closes the popup whatever it is doing: for a login the Worker won't take. */
  onGone: () => void
}

/** What the step shows of the Worker's quote: being read; what there is to pay; why the change can't be made; or that it couldn't be read. */
type Quote = { kind: 'asking' } | { kind: 'shown'; shown: ChangePayShown } | { kind: 'refused'; words: string } | { kind: 'fault' }

const NOTHING_CHOSEN: BookingChangePayAsk = { storeCredit: null, giftCard: null }
/** A change uses no session credit here (a booking's credits are its own quote's to say): only the store credit row of the checkout's credits is drawn. */
const NO_CREDITS = { membership: null, sessionPass: null, addOns: null }
const ALL_ALLOWED = { membership: true, sessionPass: true, addOns: true }

/**
 * The step itself, everything under the popup's header, for a change's own popup to hold as one of its steps (the
 * add-ons chooser, then this; made afresh with a `key` each time it is shown). From the top: the summary on Surface/Card
 * (the change's own lines, what store credit and a gift card take off, "To pay"); the ways to pay; the change's note; Pay
 * and Back.
 *
 * Figma draws the summary, the checkout's PaymentMethods, the note and the two buttons. WQ240 and WQ245 add store credit
 * and a gift card, which no frame draws here, and nothing left to pay: they are the checkout's own rows
 * (AlternatePaymentMethods' Store Credit with its stepper, DiscountGiftCardField with its chip, PaymentMethods
 * Type=nothing), above the ways to pay and 16px apart as its PaymentSection has them. Store credit starts unticked
 * (WQ129) and the saved card is the way chosen at first (WQ227). A typed card isn't saved and no tick offers to (L-A7).
 *
 * Every figure is the Worker's (`calls.quote`), asked for as the step opens and again at each change of store credit or
 * gift card; nothing is summed here (WQ123). Meanwhile the last figures stay, with Pay showing the loading ring. One
 * that can't be read, or is refused, puts the choice back to the one the figures are for, so what is shown and what a
 * press sends are always the same quote.
 *
 * A press (lib/account/change-pay.ts, `payForChange`) is the change's own press with the figures shown (R7), then
 * Stripe's confirm in the browser (typed card, saved card or wallet's sheet, with 3D Secure as the bank asks), then the
 * Worker asked how it ended. Nothing is sent until Stripe is there to take a card, so no change is held that couldn't be
 * paid for. Not paid: the change was undone, the bank's own line stands under the card's fields (WQ174), and Pay is a new
 * press. Refused: the Worker's words, and what there is to pay is asked for again. No answer: the press keeps its key, so
 * the same press again gets what the Worker did and never a second change or a second payment. A login the Worker won't
 * take closes the popup, and the frame asks them to sign in.
 */
export function ChangePayStep<Answer extends ChangePayAnswer>({ open, change, calls, seam = STRIPE_SEAM, token = loginToken, clock, working, onWorking, popup, closeButton, onBack, onGone, onPaid, onWaiting, onStale }: ChangePayStepProps<Answer>) {
  const account = useAccount()
  const press = useAccountPress(token)
  const device = useGridColumns() >= 24 ? 'desktop' : 'mobile'
  const here = usePathname()
  /** One press at a time: the change, Stripe's confirm and the Worker's answer are one piece of work. */
  const running = useRef(false)
  /** What the last press or ask came to, in the Worker's words or the step's own. */
  const [notice, setNotice] = useState<string | null>(null)

  // --- What there is to pay: the Worker's quote, for what the customer has chosen to use.
  const [quote, setQuote] = useState<Quote>({ kind: 'asking' })
  const [asking, setAsking] = useState(true)
  const [ask, setAsk] = useState(NOTHING_CHOSEN)
  /** The choice the figures on show answer. */
  const answered = useRef(NOTHING_CHOSEN)
  /** Only the newest ask's answer is gone by (and none once the step has gone). */
  const asks = useRef(0)
  const pause = useRef<number | undefined>(undefined)
  const [codeTyped, setCodeTyped] = useState('')
  const [codeWords, setCodeWords] = useState<string | null>(null)

  /** The quote for a choice, asked with the login's token (a read: no key). */
  const askNow = async (next: BookingChangePayAsk) => {
    const login = await token().catch(() => null)
    return login ? calls.quote(login, next) : ({ kind: 'signed_out' } as const)
  }
  /**
   * What the Worker answered to ask number `mine`. `quiet`: the step's own ask after a press; if it can't be answered,
   * what was shown stands (the Worker holds the next press to it).
   */
  const onQuote = (result: Awaited<ReturnType<typeof askNow>>, mine: number, quiet: boolean) => {
    if (asks.current !== mine) return
    setAsking(false)
    if (result.kind === 'signed_out') {
      // The frame asks again who is signed in, as a read does.
      void account.check()
      return onGone()
    }
    if (result.kind === 'done') {
      // A gift card that can't be used is let go, with the Worker's words under its field; one now on empties the field.
      const kept = changePayChoice(result.answer.pay)
      const why = giftCardWords(result.answer.pay)
      answered.current = kept
      setAsk(kept)
      setQuote({ kind: 'shown', shown: result.answer })
      if (why !== null) setCodeWords(why)
      else if (kept.giftCard !== null) setCodeTyped('')
      return
    }
    if (quiet) return
    if (result.kind === 'refused') onStale()
    const words = result.kind === 'refused' ? result.message : WORDS.noQuote
    if (quote.kind !== 'shown') return setQuote(result.kind === 'refused' ? { kind: 'refused', words } : { kind: 'fault' })
    setAsk(answered.current)
    setNotice(words)
  }
  const askFor = (next: BookingChangePayAsk, how: { pauseMs?: number; quiet?: boolean } = {}) => {
    const mine = (asks.current += 1)
    if (!how.quiet) setNotice(null)
    setAsk(next)
    setAsking(true)
    window.clearTimeout(pause.current)
    pause.current = window.setTimeout(() => void askNow(next).then((result) => onQuote(result, mine, how.quiet === true)), how.pauseMs ?? 0)
  }
  useEffect(() => {
    const mine = (asks.current += 1)
    void askNow(NOTHING_CHOSEN).then((result) => onQuote(result, mine, false))
    return () => {
      asks.current += 1
      window.clearTimeout(pause.current)
    }
    // Each showing is made afresh, and the calls and the token are the page's for its life (a story's are made once).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const shown = quote.kind === 'shown' ? quote.shown : null
  const pay = shown?.pay ?? null
  const cardAsked = pay?.cardNeeded === true
  /** The change costs something: with nothing to pay at all there is nothing for store credit or a gift card to pay. */
  const due = pay !== null && !isNothing(pay.amountDue)
  const applied = pay ? giftCardApplied(pay) : null

  // --- How the card is given, as the checkout (WQ175, W90d3): each wallet's own button says whether it is here.
  const [stripeReady, setStripeReady] = useState<boolean | null>(null)
  useEffect(() => {
    if (!cardAsked) return
    let gone = false
    void seam.ready().then((ready) => {
      if (!gone) setStripeReady(ready)
    })
    return () => {
      gone = true
    }
  }, [cardAsked, seam])
  const [walletsSaid, setWalletsSaid] = useState<WalletsSaid>({})
  const wallets = walletsOffered(walletsSaid)
  /** What a wallet's sheet is for: the Worker's figure a card pays. Null: no card is asked for. */
  const sheet = pay ? changeSheetFor(pay) : null
  const [chosen, setChosen] = useState<PayWith | null>(null)
  /** WQ227: the saved card, when there is one. */
  const usual: PayWith = pay?.savedCard?.last4 ? 'saved_card' : 'card'
  const payWith = wayToPay(chosen === null || (chosen === 'saved_card' && usual !== 'saved_card') ? usual : chosen, usual, { wallets, cardAsked, sheet })
  const walletInPlace: WalletKind | null = cardAsked && (payWith === 'apple_pay' || payWith === 'google_pay') ? payWith : null
  const inPlace = useRef(walletInPlace)
  useEffect(() => {
    inPlace.current = walletInPlace
  }, [walletInPlace])
  /** The wallet they had chosen, whose own button says it isn't here after all: their usual way again, and the step says so. */
  const [walletGone, setWalletGone] = useState<WalletKind | null>(null)
  const onWalletShown = (wallet: WalletKind, present: boolean) => {
    setWalletsSaid((now) => (now[wallet] === present ? now : { ...now, [wallet]: present }))
    if (present || inPlace.current !== wallet) return
    // Their choice is let go, so the wallet coming back later is offered again, not chosen behind their back.
    setChosen(null)
    setWalletGone(wallet)
  }

  // The typed card: its fields as Stripe says they stand (never what is in them), and the bank's own words.
  const [name, setName] = useState('')
  const [postcode, setPostcode] = useState('')
  const [cardState, setCardState] = useState(EMPTY_CARD)
  const [cardWords, setCardWords] = useState<string | null>(null)
  /** Pay has been pressed: a field left empty says so from then on. */
  const [checked, setChecked] = useState(false)
  const onCardChange = useCallback((field: CardFieldName, next: CardFieldChange) => {
    setCardState((now) => ({ ...now, [field]: next }))
    setCardWords(null)
  }, [])
  const problems = cardAsked && payWith === 'card' ? cardFieldProblems({ ready: stripeReady, state: cardState, name, postcode }) : []
  const errorAt = (path: string): string | null => (checked ? (problems.find((problem) => problem.path === path)?.message ?? null) : null)

  // What had the focus may go with what is drawn (a gift card's field when its card is on, a wallet's button, Try again):
  // it stays in the popup, in the gift card's own part when that is what changed, else on Close. Only when one of these
  // has changed, never as the popup opens (CardPopup's note: usePopup moves the focus in itself).
  const giftCardBox = useRef<HTMLDivElement>(null)
  const giftCardOn = applied?.code ?? null
  const drawn = JSON.stringify([quote.kind, working, walletInPlace, cardAsked])
  const settled = useRef({ drawn, giftCardOn })
  useEffect(() => {
    const before = settled.current
    settled.current = { drawn, giftCardOn }
    if (before.drawn === drawn && before.giftCardOn === giftCardOn) return
    if (!open || !popup.current || popup.current.contains(document.activeElement)) return
    const to = before.giftCardOn !== giftCardOn && giftCardBox.current ? giftCardBox.current : closeButton.current
    to?.focus({ preventScroll: true })
  }, [open, drawn, giftCardOn, popup, closeButton])

  const run = async (work: () => Promise<void>) => {
    if (running.current) return
    running.current = true
    onWorking(true)
    try {
      await work()
    } finally {
      running.current = false
      onWorking(false)
    }
  }

  /** The press, with the figures the customer agreed to, to its end. */
  const sendPay = async (sent: BookingChangePayInput, confirm: (payment: PaymentAsked) => Promise<StripeOutcome>) => {
    const end = await payForChange({
      press: () => press.send(CHANGE_PRESS, sent, (login, key) => calls.pay(login, key, sent)),
      confirm,
      // The login is read before each ask (it is renewed while they are with their bank).
      finish: async (pendingId) => {
        const login = await token().catch(() => null)
        return login ? calls.finish(login, pendingId) : ({ kind: 'signed_out' } as const)
      },
      clock,
    })
    if (end === null) return
    if (end.kind === 'paid') return onPaid(end.answer)
    if (end.kind === 'waiting') return onWaiting(end.message)
    // The press has already asked the frame who is signed in (useAccountPress).
    if (end.kind === 'signed_out') return onGone()
    if (end.kind === 'no_answer') {
      // It may have gone through, so nothing is asked or changed here: the same press again is answered with what the Worker did.
      setNotice(WORDS.noAnswer)
      return onStale()
    }
    setNotice(end.message)
    if (end.kind === 'not_paid') setCardWords(end.cardWords)
    else onStale()
    askFor(ask, { quiet: true })
  }

  /** What the last press showed is let go as the next one starts. */
  const start = () => {
    setNotice(null)
    setWalletGone(null)
    setCardWords(null)
  }

  const onPay = () => {
    // With a wallet chosen, the wallet's own button is the only way to pay (WQ128).
    if (running.current || asking || !pay || walletInPlace !== null) return
    start()
    if (problems.length > 0) {
      setChecked(true)
      return document.getElementById(fieldIdOf(problems[0]?.path ?? ''))?.focus()
    }
    const sent = changePaySentOf(pay, payWith)
    void run(async () => {
      // No change is held that couldn't then be paid for: Stripe must be there before a card is asked of it.
      if (pay.cardNeeded && !(await seam.ready())) return setNotice(PAYMENT_WORDS.cardUnavailable)
      await sendPay(sent, (payment) => (payment.savedCard ? seam.confirmSavedCard(payment) : seam.confirmCard(payment, { name: name.trim(), postcode: postcode.trim() })))
    })
  }

  // --- The wallet's own button. Its press is answered at once (Stripe allows a second); the change is made once the
  // customer has agreed in the sheet, with the figures the sheet was opened with.
  const walletSent = useRef<BookingChangePayInput | null>(null)
  const onWalletPress = (): boolean => {
    if (running.current || asking || !pay) return false
    start()
    walletSent.current = changePaySentOf(pay, payWith)
    return true
  }
  const onWalletConfirm = async (agreed: WalletSheet) => {
    const sent = walletSent.current
    if (running.current || sent === null) return agreed.failed()
    let reached = false
    await run(async () => {
      try {
        const submitted = await agreed.submit()
        if (!submitted.ok) return setNotice(submitted.message ?? PAYMENT_WORDS.walletFailed)
        await sendPay(sent, (payment) => {
          reached = true
          return agreed.confirm(payment)
        })
      } finally {
        // Nothing was given to Stripe to confirm: the sheet closes as not paid.
        if (!reached) agreed.failed()
      }
    })
  }

  const busy = working || asking
  const busyWords = working ? (cardAsked ? WORDS.paying : WORDS.confirming) : WORDS.checking
  const shownNotice = notice ?? (walletGone ? PAYMENT_WORDS.walletGone(walletGone === 'apple_pay' ? CHECKOUT_COPY.applePay : CHECKOUT_COPY.googlePay) : null)

  return (
    <>
      {quote.kind === 'asking' ? (
        // For the eye only: a screen reader is told by the button (`aria-busy`) and its BusyNote, below.
        <p aria-hidden="true" data-change-pay="checking" className="text-copy-12 text-text-muted-primary">
          {WORDS.checkingLine}
        </p>
      ) : null}
      {quote.kind === 'refused' || quote.kind === 'fault' ? (
        <p role="status" data-change-pay={quote.kind} className="text-copy-14 text-text-primary">
          {quote.kind === 'refused' ? quote.words : WORDS.noQuote}
        </p>
      ) : null}
      {shown && pay ? (
        <>
          <ul data-change-pay="summary" className="flex flex-col gap-4 rounded-s bg-surface-card p-16">
            {[...shown.lines, ...changePayRows(pay)].map((row) => (
              <DetailRow key={row.key} label={row.label} status={null} value={row.value} />
            ))}
          </ul>
          {/* While a press is on its way nothing in it can be changed. A container by the card popup's name, which the
              card's Expiry and Security code go by to stand one above the other where the popup is too narrow for them. */}
          <div data-change-pay="methods" inert={working} className="@container/card-popup flex flex-col gap-16">
            {pay.storeCredit && due ? (
              <AlternatePaymentMethods
                credits={NO_CREDITS}
                allowed={ALL_ALLOWED}
                onAllowed={() => {}}
                storeCredit={pay.storeCredit}
                storeCreditOn={ask.storeCredit !== null}
                storeCreditAmount={ask.storeCredit ?? pay.storeCredit.most}
                // A tick is asked about at once; the stepper's presses once they have stopped.
                onStoreCredit={(on, amount) => askFor({ ...ask, storeCredit: on ? amount : null }, { pauseMs: on && ask.storeCredit !== null ? CHANGE_QUOTE_PAUSE_MS : 0 })}
              />
            ) : null}
            {due ? (
              <div ref={giftCardBox} tabIndex={-1} data-change-pay="gift-card" className="outline-none">
                <DiscountGiftCardField
                  label={WORDS.giftCardField}
                  single
                  value={codeTyped}
                  onValue={(typed) => {
                    setCodeTyped(typed)
                    setCodeWords(null)
                  }}
                  onApply={() => {
                    setCodeWords(null)
                    askFor({ ...ask, giftCard: codeTyped.trim() })
                  }}
                  applying={asking && ask.giftCard !== null && applied === null}
                  error={codeWords}
                  applied={applied ? [applied] : []}
                  onRemove={() => askFor({ ...ask, giftCard: null })}
                />
              </div>
            ) : null}
            {pay.cardNeeded ? (
              <PaymentMethods
                device={device}
                savedCard={pay.savedCard}
                payWith={payWith}
                onPayWith={(next) => {
                  setChosen(next)
                  setWalletGone(null)
                }}
                cardName={name}
                onCardName={setName}
                cardPostcode={postcode}
                onCardPostcode={setPostcode}
                // The card isn't saved (L-A7), and no membership is bought.
                saveOptional={false}
                saveCard={false}
                onSaveCard={() => {}}
                membershipTerms={null}
                agreedMembership={false}
                onAgreedMembership={() => {}}
                // Stripe's words show as soon as what is typed is wrong; a field left empty says so once Pay is pressed.
                card={{
                  seam,
                  onChange: onCardChange,
                  errors: {
                    cardNumber: cardState.cardNumber.error ?? errorAt('card.cardNumber'),
                    cardExpiry: cardState.cardExpiry.error ?? errorAt('card.cardExpiry'),
                    cardCvc: cardState.cardCvc.error ?? errorAt('card.cardCvc'),
                    name: errorAt('card.name'),
                    postcode: errorAt('card.postcode'),
                    card: cardWords,
                  },
                }}
                wallets={wallets}
              />
            ) : (
              <NothingLeftToPay words={WORDS.nothingLeft(change.confirm)} />
            )}
          </div>
          {change.note ? (
            <p data-change-pay="note" className="text-copy-12 text-text-muted-primary">
              {change.note}
            </p>
          ) : null}
        </>
      ) : null}
      {shownNotice ? (
        <p role="alert" data-change-pay="notice" className="text-copy-12 text-text-error">
          {shownNotice}
        </p>
      ) : null}
      {/* Pay's place: with a wallet chosen, Stripe's own Apple Pay or Google Pay button (WQ128). Both wallets' buttons are
          made once a card is asked for, each unseen until it is the way to pay. A change that can't be made has none. */}
      {quote.kind === 'refused' ? null : (
        <div data-change-pay="pay-place" className="flex flex-col">
          {sheet
            ? WALLETS.map((wallet) => (
                <WalletButton
                  key={wallet}
                  seam={seam}
                  wallet={wallet}
                  chosen={walletInPlace === wallet}
                  sheet={sheet}
                  keepCard={false}
                  recurring={null}
                  onPress={onWalletPress}
                  onConfirm={(agreed) => void onWalletConfirm(agreed)}
                  onCancel={() => {}}
                  onShown={(present) => onWalletShown(wallet, present)}
                  busy={busy}
                  busyWords={busyWords}
                  {...(here ? { returnTo: here } : {})}
                />
              ))
            : null}
          {quote.kind === 'fault' ? (
            <BigButton
              onClick={() => {
                setQuote({ kind: 'asking' })
                askFor(ask)
              }}
            >
              {WORDS.tryAgain}
            </BigButton>
          ) : walletInPlace ? null : (
            <>
              <BigButton onClick={onPay} loading={busy} ring>
                {pay ? (pay.cardNeeded ? WORDS.pay(pounds(pay.toPay)) : change.confirm) : WORDS.payOnly}
              </BigButton>
              <BusyNote busy={busy} words={busyWords} />
            </>
          )}
        </div>
      )}
      <BigSecondaryButton onClick={onBack} disabled={working}>
        {WORDS.back}
      </BigSecondaryButton>
    </>
  )
}

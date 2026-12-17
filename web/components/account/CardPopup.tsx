'use client'

import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { useAccount } from '@/components/frame/useAccount'
import { useGridColumns } from '@/components/layout/useGridColumns'
import { PaymentMethods } from '@/components/modules/checkout/PaymentMethods'
import { WalletButton } from '@/components/modules/checkout/WalletButton'
import { BigButton, BigSecondaryButton } from '@/components/ui/buttons/Button'
import { Overlay } from '@/components/ui/media/Overlay'
import { BusyNote } from '@/components/ui/Spinner'
import { usePopup } from '@/components/ui/usePopup'
import type { CustomerCardSaveOutput, CustomerPaymentRetryOutput } from '@/contracts/customer-account'
import { CARD_PRESS, CARD_SHEET, cardPopupWords, FIRST_SETUP_TRY, keepsCardSave, setupAnswered, setupTryAt, type CardCalls, type CardPopupMode, type CardPopupTurn } from '@/lib/account/card'
import { cardPayWords, cardStillSettingUp, NOTHING_TO_PAY, opensOnSavedCard, payFiguresOf, payNotice, payOfferOf, quoteOfRefusal, savedCardOf, wayChosen, type PayCard, type PayOffer } from '@/lib/account/card-pay'
import { ACCOUNT_CARD_PAY_COPY as PAY_WORDS, ACCOUNT_CARD_COPY as WORDS } from '@/lib/account/words'
import { letsKeyGo } from '@/lib/account/writes'
import { cardFieldProblems, EMPTY_CARD } from '@/lib/checkout/card-fields'
import { fieldIdOf } from '@/lib/checkout/check'
import type { PayWith } from '@/lib/checkout/form'
import type { CardFieldChange, CardFieldName, PaymentSeam, RecurringRequest, StripeOutcome, WalletKind, WalletSheet } from '@/lib/checkout/payment-seam'
import { STRIPE_SEAM } from '@/lib/checkout/stripe'
import { WALLETS, walletsOffered, wayToPay, type WalletsSaid } from '@/lib/checkout/wallet'
import { CHECKOUT_COPY } from '@/lib/checkout/words'

import { loginToken, useAccountPress } from './useAccountPress'

type CardPopupProps = {
  open: boolean
  /** Add card (no card is saved: G14) or Update card (one is). */
  mode: CardPopupMode
  /**
   * Apple Pay's recurring request for a member (lib/account/card.ts, `cardRecurringOf`): null for a customer with no
   * renewal to come; undefined while the page doesn't know which (no wallet is offered until it does; a typed card
   * needs nothing of it).
   */
  recurring: RecurringRequest | null | undefined
  /** The popup's presses (lib/account/writes.ts): the card's two and, W92i, the failed renewal's quote and payment; a story gives its own. */
  calls: CardCalls
  /** W110: what saving a card takes at once (a membership from Wix whose payment day came with no card); none, it only saves one. */
  takes?: string | undefined
  /** Stripe, as the checkout loads it (lib/checkout/stripe.ts); a story gives a fake. */
  seam?: PaymentSeam | undefined
  /** The login's token; a story gives its own. */
  token: (() => Promise<string | null>) | undefined
  onClose: () => void
  /**
   * The card was saved, with what came back: the page closes the popup, says so and shows the new card. `mode`: the
   * popup it was opened as (the page's own may have moved on: a save with no answer, read again behind the popup, shows
   * the card Add card added before the popup hears of it).
   */
  onSaved: (saved: CustomerCardSaveOutput, mode: CardPopupMode) => void
  /**
   * The page behind may not be as it shows: a save or a payment with no answer may have gone through, a payment refused
   * after its card was saved left a new card, a failed renewal the popup was opened for can't be paid after all. The
   * page reads again.
   */
  onStale: () => void
} & (
  | {
      /** No failed renewal to pay: the popup only saves a card (W92h's own). */
      pay?: null
      onPaid?: never
    }
  | {
      /**
       * W92i (WQ224): the membership whose failed renewal the popup offers to pay (lib/account/card.ts, `cardTurnOf`),
       * with the card it saves or with the saved card; null, it only saves a card.
       */
      pay: CardPopupTurn['pay']
      /**
       * The failed renewal's payment was answered (paid, or taken and still being confirmed), with what came back: the
       * page closes the popup, says so (lib/account/card-pay.ts, `cardPaidToast`) and reads again.
       */
      onPaid: (paid: CustomerPaymentRetryOutput) => void
    }
)

/**
 * W92h: Figma's "Update card" and "Add card" popups (02 Designs - Stage 1: Update card 1399:38281, on a phone
 * 1177:20641; Add card 1399:38309, on a phone 1180:24257), one component for both. Dark, on Surface/Primary with 4px
 * corners, 16px inside and 32px between its parts: ModalHeader (its title in Label 12, Close at the right); Update
 * card's line in Copy 14 (Add card has none); the checkout's own PaymentMethods (its note, the ways to give a card, the
 * card's fields: one component, not a copy); Save card (Button primary, Big) and Cancel (secondary, Big), the whole
 * width, 8px apart (the frames' ButtonGroup). The frames' hidden, unlabelled checkbox is left out (G15).
 *
 * Saving a card takes no payment (Q45). Save card is three steps, one after the other, and nothing closes the popup meanwhile:
 *  1. the Worker is asked for a card-save (its press key kept after no answer) and answers its client secret;
 *  2. Stripe confirms the card with it: the typed card from Stripe's own fields, or the card a wallet's sheet gave (the
 *     page never holds a card number). A card the bank refuses is said in the bank's words, and nothing is sent;
 *  3. the Worker is given the card-save's id, reads it from Stripe itself, and saves the card (its own press key).
 * A refusal is shown in the Worker's words. A save with no answer may have gone through: the popup says so, the page
 * behind reads the card again, and Save card pressed again sends only step 3 with the same key, so the Worker answers
 * what it did (the card is never given to Stripe twice for one press).
 *
 * Wallets as the checkout's (WQ175, W90d3): each wallet's own button is made with the popup, unseen, and its wallet is
 * offered only while that button says it can be used here; chosen, it stands in Save card's place (a wallet's sheet
 * opens only from the wallet's own button), and one that goes gives way to a card with a line saying so. For a member,
 * Apple Pay is asked for a recurring payment (`recurring`), so the card it gives stays good for the renewals. An unseen
 * button is the checkout's (WalletButton: fixed, a pixel high, see-through, out of reach); here it is fixed to the
 * popup's top edge, not the window's (the popup's `translate` makes it the place its fixed parts are fixed to), which
 * is in the window once the popup has risen, so Stripe's frame is drawn there before its wallet is chosen, as on the
 * checkout.
 *
 * Nothing of Stripe's is asked for until the popup is first opened, and each opening starts afresh (its fields, its
 * wallets' buttons, what was typed); what it held is taken away once it has slid shut. The popup itself is the Cancel
 * membership popup's (MembershipCancelPopup, W92g): a layer of its own with its shade, 16px in from a phone's sides and
 * 80 down, 576 wide in the middle of a wider window (as drawn), scrolling when taller than the window, rising from
 * below while the shade fades in. By the build standards (usePopup): focus moves to Close, and back to Close when what
 * had it goes; the page behind is inert; Esc, Close, Cancel and the shade close it, but not while the card is being
 * saved (its answer must be seen).
 *
 * A login the Worker won't take (the W92h report's noticed 9): the popup closes, and the frame asks them to sign in.
 *
 * W92i (WQ224): opened for a membership whose renewal failed (`pay`), the popup also offers to pay it. Figma draws none
 * of this; it is drafted from the nearest drawn pay popup (Add add-ons' pay step, AddOnsPayModal 1399:34508: the saved
 * card as a way to pay, a note in Copy 12 Text/Muted Primary above "Pay £15.00"), in this popup's own layout:
 *  - opening asks the Worker what there is to pay now and from which card (its quote: a read), the button showing the
 *    loading ring meanwhile, and no wallet's button in its place until it is known what a press will do. WQ229 (W92i3):
 *    a quiet "Checking your payment…" stands meanwhile where the confirm line will, and on Update card (a card is
 *    saved, which the quote may say can pay) no way to pay is chosen for the customer until the quote is read, so the
 *    card's fields aren't opened only to be taken away (the popup then took its shape twice): the ways to give a card
 *    are offered with none chosen. The popup takes its shape once, from the answer: the saved card chosen (WQ227,
 *    below), or New Card with its fields. A way the customer picks meanwhile is chosen at once and kept (a card picked
 *    opens its fields then). Add card (no card saved: none for the quote to choose) opens on a card's fields, as it
 *    always did, and doesn't change shape at all;
 *  - with something to pay, the button reads "Save card and pay £45" (the amount is the quote's own text, written by
 *    `pounds`; nothing is summed here), with a line above it saying what the press takes and from which card. A press
 *    saves the card as above and then, at the one place a card is saved, sends the payment: its own press, with its own
 *    key and the amount and card shown (R7), which the Worker takes only if both still stand;
 *  - when the saved card can be charged as things stand (the quote's `canPay`), it is offered beside the others, as
 *    the checkout's saved card is ("Saved Card (•••• 1234)"): chosen, the button reads "Pay £45" and a press sends only
 *    the payment. WQ227 (W92i2): it is the one chosen as the popup opens, New Card second, beside it to choose
 *    instead. The quote is read after the popup has opened, so the choice is made for the customer only if they have
 *    done nothing with the ways to pay meanwhile (picked one, begun a card, pressed among them, or gone into them):
 *    what they are doing is never changed under them, and the saved card is then on offer, not chosen;
 *  - a wallet's sheet still only saves the card (Stripe's sheet for a card-save shows no amount), so the line over the
 *    wallet's own button names the amount;
 *  - paid: the page closes the popup, says so and reads again (`onPaid`). Not taken: the Worker's words, after "Your
 *    card is saved, but we couldn’t take your payment." when this press saved the card; that card is then the saved
 *    card on offer, so it is never given to Stripe a second time. No answer: the press keeps its key, and the popup
 *    never says that nothing was taken. After a refusal the popup asks again what there is to pay (or takes the figures
 *    the refusal gives), so it offers what the Worker now would;
 *  - W92i2 (the batch 3 review's S1): a card saved here whose move of the membership Stripe hasn't confirmed yet can't
 *    be charged (R4), so its payment is refused before anything is sent, and the Worker's quote then names no amount (a
 *    save is in hand: it offers no second one). That card stays on offer all the same, chosen, with "Pay £45" and the
 *    Worker's "try again in a few minutes" words: the popup never asks again for a card it has just saved
 *    (lib/account/card-pay.ts, `cardStillSettingUp`);
 *  - nothing to pay from here (the quote gives no amount, is refused, or can't be read): the popup is W92h's own, only
 *    saving a card, with the Worker's words for why when it gave some.
 */
export function CardPopup({ open, mode, pay = null, takes, recurring, calls, seam = STRIPE_SEAM, token = loginToken, onClose, onSaved, onPaid, onStale }: CardPopupProps) {
  const titleId = useId()
  const popup = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  /** The card is being saved, or the payment taken. */
  const [working, setWorking] = useState(false)
  /**
   * The popup's latest opening (null: never opened): which one (so each is made afresh), and the popup it was opened
   * as (a card saved from Add card makes the page's popup Update card as this one slides away; W92i: a renewal paid is
   * no longer one to pay), so what it is for never changes under an opening.
   */
  const [turn, setTurn] = useState<({ count: number } & CardPopupTurn) | null>(open ? { count: 1, mode, pay, ...(takes ? { takes } : {}) } : null)
  // Opened again, it starts afresh (state adjusted as the popup is drawn: React's way for a change of what it is given).
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setTurn((last) => ({ count: (last?.count ?? 0) + 1, mode, pay, ...(takes ? { takes } : {}) }))
  }
  /**
   * The last opening that has slid shut: what it held is gone. W93a item 0: kept apart from `turn`, which is set only
   * as the popup is drawn. The end of a slide used to empty `turn` itself, and a slide also ends while the popup is
   * shut and empty (shut, it waits the window's height down, so a window resized or a phone's toolbar hiding moves
   * it): that left a change of nothing waiting on `turn`, and React, drawing the next press ahead of it, then dropped
   * the opening that drawing had just set, so the popup opened with only its title and Close, every time.
   */
  const [slidShut, setSlidShut] = useState(0)
  const held = turn && turn.count > slidShut ? turn : null

  const close = () => {
    if (!working) onClose()
  }
  usePopup({ open, onClose: close, popup, firstFocus: closeButton })

  return (
    // A layer of its own above the page (z-30), holding its own shade, as the sign-in popup's.
    <div data-frame-popup="" data-card-popup="host" className="pointer-events-none fixed inset-0 z-30">
      {/* The shade is drawn here; a press on it lands on the layer above it, which closes the popup as the shade would. */}
      <Overlay open={open} opening="duration-long" />
      {/* It scrolls (a popup taller than the window) only while open: shut, the popup waiting below the window would make
          it a region to scroll with nothing in it to reach by keyboard (the page keeps the popup drawn, shut). */}
      <div
        data-lenis-prevent=""
        data-card-popup="layer"
        className={`absolute inset-0 z-30 flex flex-col ${open ? 'pointer-events-auto overflow-y-auto' : 'overflow-hidden'}`}
        onClick={(event) => event.target === event.currentTarget && close()}
      >
        <div
          ref={popup}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-card-popup="popup"
          // Shut, it waits below the window; shown at once on opening, so focus can move in, and hidden once it has slid away.
          className={`mx-16 mt-80 mb-16 duration-long ease-smooth md:m-auto md:w-[576px] ${open ? 'visible translate-y-0 transition-[translate]' : 'invisible translate-y-[100dvh] transition-[translate,visibility]'}`}
          // Slid shut, what it held goes (Stripe's fields with whatever was typed in them, the wallets' buttons).
          onTransitionEnd={(event) => {
            if (!open && turn && event.target === event.currentTarget) setSlidShut(turn.count)
          }}
        >
          <div data-theme="dark" data-card-popup="modal" data-mode={held?.mode ?? mode} className="flex flex-col gap-32 rounded-s bg-surface-primary p-16">
            <div className="flex items-center justify-between gap-16">
              <h2 id={titleId} className="text-label-12 text-text-primary">
                {cardPopupWords(held?.mode ?? mode).title}
              </h2>
              {/* Figma's CloseButton, as the toast's: 12px tall, the MenuButton centred in it (its padding reaching above and below). */}
              <div className="flex h-12 shrink-0 items-center">
                <button ref={closeButton} type="button" onClick={close} {...(working ? { 'aria-disabled': true } : {})} className={FRAME_BUTTON}>
                  <Icon name="close" />
                  <FrameButtonLabel>{WORDS.close}</FrameButtonLabel>
                </button>
              </div>
            </div>
            {held ? (
              <CardPopupBody
                key={held.count}
                open={open}
                mode={held.mode}
                // Only with somewhere to say it was paid (the props give the two together).
                pay={onPaid ? held.pay : null}
                takes={held.takes}
                recurring={recurring}
                calls={calls}
                seam={seam}
                token={token}
                working={working}
                onWorking={setWorking}
                popup={popup}
                closeButton={closeButton}
                onClose={close}
                onGone={onClose}
                onSaved={onSaved}
                onPaid={onPaid}
                onStale={onStale}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}

type CardPopupBodyProps = Pick<CardPopupProps, 'open' | 'mode' | 'takes' | 'recurring' | 'calls' | 'onClose' | 'onSaved' | 'onStale'> & {
  /** W92i: the membership whose failed renewal this opening offers to pay; null, it only saves a card. */
  pay: CardPopupTurn['pay']
  onPaid: ((paid: CustomerPaymentRetryOutput) => void) | undefined
  /** Closes the popup whatever it is doing: for a login the Worker won't take (`onClose` doesn't while a press is on its way). */
  onGone: () => void
  seam: PaymentSeam
  token: () => Promise<string | null>
  working: boolean
  onWorking: (working: boolean) => void
  popup: RefObject<HTMLDivElement | null>
  closeButton: RefObject<HTMLButtonElement | null>
}

/** W92i: what a press pays once its card is saved, or with the saved card: the membership, and the amount as the popup showed it when the press began (R7). */
type Paying = { membershipId: string; amount: string }

/** One opening of the popup: everything under its header. Made afresh each time the popup opens. */
function CardPopupBody({ open, mode, pay, takes, recurring, calls, seam, token, working, onWorking, popup, closeButton, onClose, onGone, onSaved, onPaid, onStale }: CardPopupBodyProps) {
  const words = cardPopupWords(mode)
  const account = useAccount()
  const press = useAccountPress(token)
  const device = useGridColumns() >= 24 ? 'desktop' : 'mobile'
  const here = usePathname()
  /** One press at a time: the Worker's card-save, Stripe's confirm, the save and (W92i) the payment are one piece of work. */
  const running = useRef(false)

  // --- W92i: the failed renewal. What the popup offers of it is the Worker's to say (its quote, asked as the popup
  // opens): nothing here works out whether, what or from which card.
  const [offer, setOffer] = useState<PayOffer>(pay ? { kind: 'asking' } : NOTHING_TO_PAY)
  const payable = offer.kind === 'pay' ? offer : null
  /** The quote, asked with the login's token (a read: no key). */
  const askQuote = async (membershipId: string) => {
    const login = await token().catch(() => null)
    return login ? calls.paymentRetryQuote(login, membershipId) : ({ kind: 'signed_out' } as const)
  }
  /** A login the Worker won't take: the frame asks again who is signed in (as a read does), and the popup closes. */
  const signedOut = () => {
    void account.check()
    onGone()
  }

  // --- How the card is given. Stripe is asked for with the popup: whether it can be used at all, and each wallet's own
  // button, which says for itself whether it is here (WQ175, W90d3).
  const [stripeReady, setStripeReady] = useState<boolean | null>(null)
  useEffect(() => {
    let gone = false
    void seam.ready().then((ready) => {
      if (!gone) setStripeReady(ready)
    })
    return () => {
      gone = true
    }
  }, [seam])
  const [walletsSaid, setWalletsSaid] = useState<WalletsSaid>({})
  // No wallet until the page knows what Apple Pay must be told of the member's renewals.
  const wallets = recurring === undefined ? [] : walletsOffered(walletsSaid)
  /** The way the customer picked, or the popup chose for them as its opening quote arrived (WQ227); null, neither yet. */
  const [chosen, setChosen] = useState<PayWith | null>(null)
  /**
   * WQ227: the customer has picked a way to pay, begun a card, or pressed among the ways, in this opening: their choice
   * is never changed for them. W92i3 (the W92i2 report's noticed 9): any press in the box counts, whatever it lands on:
   * Safari gives a tapped choice no focus, and a tap on the way already chosen changes nothing, so neither would
   * otherwise be seen. (A card can be begun with no way picked only on Add card, which opens on its fields: WQ229.)
   */
  const picked = useRef(false)
  /** The box the ways to pay are in (WQ227: a customer whose focus is in it is choosing, or in the card's fields). */
  const methods = useRef<HTMLDivElement>(null)
  /**
   * WQ229: none (null) only while Update card's opening quote is read and the customer has picked none: no card's
   * fields yet. (Add card is opened when no card is saved: there is no saved card to choose, so it opens on a card.)
   */
  const way = wayChosen(offer, chosen, mode === 'update')
  // W92i: the saved card is a way to pay only while the Worker's quote says it can be charged. A wallet is the way the
  // card is given only while its own button says it is here. Otherwise a typed card.
  const payWith = way === null ? null : wayToPay(way === 'saved_card' && !payable?.savedCard ? 'card' : way, 'card', { wallets, cardAsked: true, sheet: CARD_SHEET })
  /** W92i: the saved card, when it is how this press pays ("Pay £45": no card is given to Stripe). */
  const savedCard: PayCard | null = payWith === 'saved_card' ? (payable?.savedCard ?? null) : null
  /** W92i: the popup's words while there is something to pay: the button, the line above it, the line over a wallet's own button. */
  // W110: and while saving the card itself takes a payment.
  const payWords = payable ? cardPayWords(payable.amount, savedCard) : takes ? cardPayWords(takes, null) : null
  const walletKind: WalletKind | null = payWith === 'apple_pay' || payWith === 'google_pay' ? payWith : null
  const payWithRef = useRef(payWith)
  useEffect(() => {
    payWithRef.current = payWith
  }, [payWith])
  /** The wallet they had chosen, whose own button says it isn't here after all: a card again, and the popup says so. */
  const [walletGone, setWalletGone] = useState<WalletKind | null>(null)
  const onWalletShown = (wallet: WalletKind, shown: boolean) => {
    setWalletsSaid((now) => (now[wallet] === shown ? now : { ...now, [wallet]: shown }))
    if (shown || payWithRef.current !== wallet) return
    // Their choice is let go, so the wallet coming back later is offered again, not chosen behind their back.
    setChosen('card')
    setWalletGone(wallet)
  }

  // --- The typed card: its fields as Stripe says they stand (never what is in them), and the bank's own words.
  const [name, setName] = useState('')
  const [postcode, setPostcode] = useState('')
  const [cardState, setCardState] = useState(EMPTY_CARD)
  const [cardWords, setCardWords] = useState<string | null>(null)
  /** Save card has been pressed: a field left empty says so from then on (as the checkout's fields do once Pay is). */
  const [checked, setChecked] = useState(false)
  /** W92i: which card the fields are for: a card saved on the way to a payment is done with, and its fields are made again, empty. */
  const [fieldsTurn, setFieldsTurn] = useState(0)
  /**
   * What the last press came to, when it wasn't a saved card (or, W92i, a payment made): the Worker's words for a
   * refusal, or the popup's own. W92i: and, until the first press, why the failed renewal can't be paid here.
   */
  const [notice, setNotice] = useState<string | null>(null)

  // W92i: the quote, asked once as this opening is made.
  useEffect(() => {
    if (!pay) return
    let gone = false
    void askQuote(pay.membershipId).then((read) => {
      if (gone) return
      const next = payOfferOf(read)
      if (next.kind === 'signed_out') return signedOut()
      setOffer(next.offer)
      // WQ227: a saved card that can pay is the way chosen as the popup opens ("Pay £45"), New Card second. Only for a
      // customer who has done nothing with the ways to pay while the quote was read (lib/account/card-pay.ts). WQ229:
      // otherwise the way they picked stands, and with none picked it is a card from here on (`wayChosen`).
      const untouched = !picked.current && !methods.current?.contains(document.activeElement)
      if (opensOnSavedCard(next.offer, untouched)) setChosen('saved_card')
      // Why it can't be paid here, or only with a new card: said where a press's refusal is, until the next press.
      if (next.note !== null) setNotice(next.note)
      if (next.stale) onStale()
    })
    return () => {
      gone = true
    }
    // Each opening is made afresh, and the calls and the token are the page's for the popup's life (a story's are made once).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  /**
   * A card-save Stripe has confirmed whose save is still to be answered (lib/account/card.ts, `keepsCardSave`): the
   * next press sends only the save again. Any change to the card, or to how it is given, lets it go.
   */
  const [confirmed, setConfirmed] = useState<string | null>(null)
  const onCardChange = useCallback((field: CardFieldName, change: CardFieldChange) => {
    // WQ227: something typed in one of Stripe's fields (a field drawn afresh says it is empty: that is no one's doing).
    if (!change.empty) picked.current = true
    setCardState((now) => ({ ...now, [field]: change }))
    setCardWords(null)
    setConfirmed(null)
  }, [])
  const problems = payWith === 'card' ? cardFieldProblems({ ready: stripeReady, state: cardState, name, postcode, unavailable: WORDS.cardUnavailable }) : []
  const errorAt = (path: string): string | null => (checked ? (problems.find((problem) => problem.path === path)?.message ?? null) : null)

  // What had the focus may go (a wallet's button giving its place back to Save card, a field while the card is saved):
  // it stays in the popup. Only when one of those has changed: never as the popup opens, when the focus is still on
  // the press that opened it (the popup's own rules note that press, to give the focus back on closing, and then move
  // the focus to Close: usePopup, whose effect runs after this one).
  // W92i: no wallet's button stands in until the quote has been read (its line must say what its press will do).
  const walletInPlace = confirmed === null && offer.kind !== 'asking' ? walletKind : null
  const settled = useRef({ working, walletInPlace })
  useEffect(() => {
    const before = settled.current
    settled.current = { working, walletInPlace }
    if (before.working === working && before.walletInPlace === walletInPlace) return
    if (open && popup.current && !popup.current.contains(document.activeElement)) closeButton.current?.focus({ preventScroll: true })
  }, [open, working, walletInPlace, popup, closeButton])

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

  /** The first press's try (lib/account/card.ts): its key is kept after no answer, for as long as its answer could still be read. */
  const setupTry = useRef(FIRST_SETUP_TRY)
  /** Step 1: a card-save's client secret from the Worker; null when it gave none (said in the popup). */
  const askSetup = async (): Promise<string | null> => {
    const mine = setupTryAt(setupTry.current)
    setupTry.current = mine
    const result = await press.send(CARD_PRESS.setup, mine.attempt, (login, key) => calls.cardSetup(login, key))
    if (result === null) return null
    if (letsKeyGo(result)) setupTry.current = setupAnswered(mine)
    if (result.kind === 'done') return result.answer.clientSecret
    // The W92h report's noticed 9: a login the Worker won't take closes the popup (the frame asks them to sign in).
    if (result.kind === 'signed_out') onGone()
    else setNotice(result.kind === 'refused' ? result.message : WORDS.setupNoAnswer)
    return null
  }

  /** W92i: the quote asked for after a payment refused: only the newest ask's answer is gone by, and none once another press has begun. */
  const asks = useRef(0)
  /**
   * W92i: what the popup offers after a payment refused, from the quote as it now stands. W92i2 (the batch 3 review's
   * S1): but when that quote says only that the card the payment was to be taken from (`paidWith`) is still being set
   * up, what was offered stands: that card, chosen, with "Pay £45" to press again in a few minutes (the refusal's
   * words say so). The popup never goes back to asking for a card it has just saved.
   */
  const offerFrom = (read: Awaited<ReturnType<typeof askQuote>>, paidWith: PayCard) => {
    if (read.kind === 'signed_out') return signedOut()
    if (read.kind !== 'done' && read.kind !== 'refused') return
    if (cardStillSettingUp(read, paidWith)) return
    const next = payOfferOf(read)
    if (next.kind === 'read') setOffer(next.offer)
  }

  /**
   * W92i: the payment, its own press. It sends back the amount this press began with and the card it is taken from, as
   * the popup showed them (R7: the Worker takes it only if both still stand). `savedNow`: this press saved that card
   * first. Paid: the page's to say. Not taken: said here, and the page behind reads again (it shows a card that may
   * have changed, or a payment that may have gone through).
   */
  const sendPay = async (paying: Paying, card: PayCard, savedNow: boolean) => {
    const figures = payFiguresOf(paying.amount, card)
    const result = await press.send(CARD_PRESS.pay, figures, (login, key) => calls.paymentRetry(login, key, paying.membershipId, figures))
    if (result === null) return
    if (result.kind === 'done') return onPaid?.(result.answer)
    if (result.kind === 'signed_out') return onGone()
    setNotice(payNotice(result, savedNow))
    onStale()
    // No answer: the press keeps its key and what it sent, so the same press again is answered with what the Worker did.
    if (result.kind !== 'refused') return
    // Refused: what the popup offers next is what the Worker now would. The figures the refusal gives, at once; else
    // asked for, with the press over (if that gets no answer, what was offered stands: the Worker holds a press to it).
    const fresh = quoteOfRefusal(result)
    if (fresh) return offerFrom({ kind: 'done', answer: fresh }, card)
    const mine = (asks.current += 1)
    void askQuote(paying.membershipId).then((read) => {
      // A press begun since has its own answer to go by.
      if (asks.current === mine) offerFrom(read, card)
    })
  }

  /**
   * Step 3: the Worker saves the card that card-save left. The one place a card is saved. W92i: with a failed renewal
   * to pay (`paying`), the payment follows it here, from the card just saved.
   */
  const sendSave = async (setupIntentId: string, paying: Paying | null) => {
    const result = await press.send(CARD_PRESS.save, setupIntentId, (login, key) => calls.cardSave(login, key, setupIntentId))
    if (result === null) return
    if (result.kind === 'signed_out') return onGone()
    if (result.kind !== 'done') {
      setConfirmed(keepsCardSave(result) ? setupIntentId : null)
      setNotice(result.kind === 'refused' ? result.message : WORDS.saveNoAnswer)
      // No answer: it may have gone through, so the page behind shows the card as it now is.
      if (result.kind !== 'refused') onStale()
      return
    }
    if (!paying) return onSaved(result.answer, mode)
    // The card is saved, whatever becomes of the payment: from here it is the saved card, the way this popup pays, so
    // it is never given to Stripe again. Its fields go with what was typed in them (Stripe's are made again, empty,
    // whatever the popup shows next: New Card, chosen again, is another card).
    const card = savedCardOf(result.answer)
    setConfirmed(null)
    setChecked(false)
    setName('')
    setPostcode('')
    setCardState(EMPTY_CARD)
    setFieldsTurn((turn) => turn + 1)
    setChosen('saved_card')
    setOffer({ kind: 'pay', amount: paying.amount, savedCard: card })
    await sendPay(paying, card, true)
  }

  /** After step 2: the bank's own words for a card it refused (nothing is sent); else on to the save. */
  const afterStripe = async (outcome: StripeOutcome, typed: boolean, paying: Paying | null) => {
    if (outcome.cardWords !== null) return typed ? setCardWords(outcome.cardWords) : setNotice(outcome.cardWords)
    // Stripe was never given the card (its field wasn't there to read).
    if (!outcome.setupIntentId) return setNotice(WORDS.notConfirmed)
    await sendSave(outcome.setupIntentId, paying)
  }

  /** What the last press showed is let go as the next one starts. */
  const start = () => {
    setNotice(null)
    setWalletGone(null)
    setCardWords(null)
    asks.current += 1
  }

  /** W92i: what a press beginning now pays: the amount as the popup shows it. Null: it only saves a card. */
  const payingNow: Paying | null = pay && payable ? { membershipId: pay.membershipId, amount: payable.amount } : null

  const save = () => {
    // W92i: nothing is sent until the quote says what a press will do (the button shows the loading ring meanwhile).
    if (running.current || offer.kind === 'asking') return
    start()
    // W92i: the saved card pays ("Pay £45"): no card is given to Stripe, and only the payment is sent.
    if (payingNow && savedCard) return void run(() => sendPay(payingNow, savedCard, false))
    // A card-save already confirmed: only its save is sent again (and, W92i, the payment after it).
    if (confirmed !== null) return void run(() => sendSave(confirmed, payingNow))
    // With a wallet chosen, the wallet's own button is the only way to give the card.
    if (walletKind !== null) return
    setChecked(true)
    const first = problems[0]
    if (first) return document.getElementById(fieldIdOf(first.path))?.focus()
    void run(async () => {
      const clientSecret = await askSetup()
      if (clientSecret === null) return
      await afterStripe(await seam.confirmCard({ kind: 'setup', clientSecret }, { name: name.trim(), postcode: postcode.trim() }), true, payingNow)
    })
  }

  // --- The wallet's own button. Its press is answered at once (Stripe allows a second); the Worker is asked for the
  // card-save once the customer has agreed in the sheet.
  /** W92i: what the wallet's press pays, as its line showed when the button was pressed (the sheet is agreed to later). */
  const walletPaying = useRef<Paying | null>(null)
  const onWalletPress = (): boolean => {
    if (running.current || recurring === undefined || offer.kind === 'asking') return false
    start()
    walletPaying.current = payingNow
    return true
  }
  const onWalletConfirm = async (sheet: WalletSheet) => {
    if (running.current) return sheet.failed()
    let reached = false
    await run(async () => {
      try {
        const submitted = await sheet.submit()
        if (!submitted.ok) return setNotice(submitted.message ?? WORDS.walletFailed)
        const clientSecret = await askSetup()
        if (clientSecret === null) return
        reached = true
        await afterStripe(await sheet.confirm({ kind: 'setup', clientSecret }), false, walletPaying.current)
      } finally {
        // Nothing was given to Stripe to confirm: the sheet closes as not saved.
        if (!reached) sheet.failed()
      }
    })
  }

  const shownNotice = notice ?? (walletGone ? WORDS.walletGone(walletGone === 'apple_pay' ? CHECKOUT_COPY.applePay : CHECKOUT_COPY.googlePay) : null)

  return (
    <>
      {words.line ? (
        <p data-card-popup="line" className="text-copy-14 text-text-primary">
          {words.line}
        </p>
      ) : null}
      {/* While the card is being saved nothing in it can be changed (the card Stripe was given is the card saved). */}
      <div
        ref={methods}
        data-card-popup="methods"
        inert={working}
        // W92i3 (the W92i2 report's noticed 9): a press anywhere among the ways to pay is the customer's doing.
        onPointerDown={() => {
          picked.current = true
        }}
      >
        <PaymentMethods
          key={fieldsTurn}
          device={device}
          // W92i: the saved card, offered only while the Worker's quote says it can be charged for the failed renewal.
          savedCard={payable?.savedCard ?? null}
          payWith={payWith}
          onPayWith={(next) => {
            picked.current = true
            setChosen(next)
            setWalletGone(null)
            setConfirmed(null)
          }}
          cardName={name}
          onCardName={(next) => {
            picked.current = true
            setName(next)
            setConfirmed(null)
          }}
          cardPostcode={postcode}
          onCardPostcode={(next) => {
            picked.current = true
            setPostcode(next)
            setConfirmed(null)
          }}
          // Nothing of the checkout's own is asked: the card is saved whatever (no tick), and no membership is bought.
          saveOptional={false}
          saveCard={false}
          onSaveCard={() => {}}
          membershipTerms={null}
          agreedMembership={false}
          onAgreedMembership={() => {}}
          // Stripe's words show as soon as what is typed is wrong; a field left empty says so once Save card is pressed.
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
          walletLine={payWords?.walletLine ?? words.walletLine}
        />
      </div>
      {/* W92i: what the button's press takes, and from which card (not drawn: the Add add-ons pay step's note, Copy 12
          Text/Muted Primary). With a wallet's own button in place, the line over it says so instead. */}
      {payWords && !walletInPlace ? (
        <p data-card-popup="confirm" className="text-copy-12 text-text-muted-primary">
          {payWords.confirm}
        </p>
      ) : null}
      {/* WQ229: while the quote is read, a quiet line in that line's place and style, so the popup says why no way is
          chosen yet. For the eye only: a screen reader is told by the button (`aria-busy`) and its BusyNote, below. */}
      {offer.kind === 'asking' ? (
        <p aria-hidden="true" data-card-popup="checking" className="text-copy-12 text-text-muted-primary">
          {PAY_WORDS.checkingLine}
        </p>
      ) : null}
      {shownNotice ? (
        <p role="alert" data-card-popup="notice" className="text-copy-12 text-text-error">
          {shownNotice}
        </p>
      ) : null}
      <div data-card-popup="buttons" {...(pay ? { 'data-offer': offer.kind } : {})} className="flex flex-col gap-8">
        {/* Save card's place: with a wallet chosen, Stripe's own Apple Pay or Google Pay button (as the checkout's Pay
            Now, WQ128). Both wallets' buttons are made with the popup, each unseen until it is the way the card is given. */}
        <div data-card-popup="save-place" className="flex flex-col">
          {WALLETS.map((wallet) => (
            <WalletButton
              key={wallet}
              seam={seam}
              wallet={wallet}
              chosen={walletInPlace === wallet}
              sheet={CARD_SHEET}
              keepCard
              recurring={recurring ?? null}
              onPress={onWalletPress}
              onConfirm={(sheet) => void onWalletConfirm(sheet)}
              onCancel={() => {}}
              onShown={(shown) => onWalletShown(wallet, shown)}
              busy={working}
              busyWords={payWords?.busy ?? WORDS.saving}
              {...(here ? { returnTo: here } : {})}
            />
          ))}
          {walletInPlace ? null : (
            <>
              {/* W92i: "Save card and pay £45", or "Pay £45" with the saved card; the loading ring while the quote is read. */}
              <BigButton onClick={save} loading={working || offer.kind === 'asking'} ring>
                {payWords?.button ?? words.save}
              </BigButton>
              <BusyNote busy={working || offer.kind === 'asking'} words={offer.kind === 'asking' ? PAY_WORDS.checking : (payWords?.busy ?? WORDS.saving)} />
            </>
          )}
        </div>
        <BigSecondaryButton onClick={onClose} disabled={working}>
          {WORDS.cancel}
        </BigSecondaryButton>
      </div>
    </>
  )
}

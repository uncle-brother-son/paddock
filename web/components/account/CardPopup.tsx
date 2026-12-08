'use client'

import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { useGridColumns } from '@/components/layout/useGridColumns'
import { PaymentMethods } from '@/components/modules/checkout/PaymentMethods'
import { WalletButton } from '@/components/modules/checkout/WalletButton'
import { BigButton, BigSecondaryButton } from '@/components/ui/buttons/Button'
import { Overlay } from '@/components/ui/media/Overlay'
import { BusyNote } from '@/components/ui/Spinner'
import { usePopup } from '@/components/ui/usePopup'
import type { CustomerCardSaveOutput } from '@/contracts/customer-account'
import { CARD_PRESS, CARD_SHEET, cardPopupWords, FIRST_SETUP_TRY, keepsCardSave, setupAnswered, setupTryAt, type CardCalls, type CardPopupMode } from '@/lib/account/card'
import { ACCOUNT_CARD_COPY as WORDS } from '@/lib/account/words'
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
  /** The popup's two presses (lib/account/writes.ts); a story gives its own. */
  calls: CardCalls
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
  /** The save got no answer, so it may have gone through: the page reads the card again. */
  onStale: () => void
}

/**
 * W92h: Figma's "Update card" and "Add card" popups (02 Designs - Stage 1: Update card 1399:38281, on a phone
 * 1177:20641; Add card 1399:38309, on a phone 1180:24257), one component for both. Dark, on Surface/Primary with 4px
 * corners, 16px inside and 32px between its parts: ModalHeader (its title in Label 12, Close at the right); Update
 * card's line in Copy 14 (Add card has none); the checkout's own PaymentMethods (its note, the ways to give a card, the
 * card's fields: one component, not a copy); Save card (Button primary, Big) and Cancel (secondary, Big), the whole
 * width, 8px apart (the frames' ButtonGroup). The frames' hidden, unlabelled checkbox is left out (G15).
 *
 * No payment is taken (Q45). Save card is three steps, one after the other, and nothing closes the popup meanwhile:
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
 * For W92i (WQ224, "Save card and pay £45.00" on a failed renewal): every word that says what the popup does comes
 * from its mode (lib/account/card.ts, `cardPopupWords`: the title, the line, the button, the line over a wallet's own
 * button, the toast), a wallet's sheet is one value (`CARD_SHEET`), and the card being saved is one place (`sendSave`'s
 * `done`). So a mode with its own words and sheet, and a payment step after that place, add to this without changing
 * what is here.
 */
export function CardPopup({ open, mode, recurring, calls, seam = STRIPE_SEAM, token = loginToken, onClose, onSaved, onStale }: CardPopupProps) {
  const titleId = useId()
  const popup = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  /** The card is being saved. */
  const [working, setWorking] = useState(false)
  /**
   * The opening the popup now holds (null: never opened, or slid shut since): which one (so each is made afresh), and
   * the popup it was opened as (a card saved from Add card makes the page's popup Update card as this one slides away).
   */
  const [turn, setTurn] = useState<{ count: number; mode: CardPopupMode } | null>(open ? { count: 1, mode } : null)
  // Opened again, it starts afresh (state adjusted as the popup is drawn: React's way for a change of what it is given).
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setTurn((last) => ({ count: (last?.count ?? 0) + 1, mode }))
  }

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
            if (!open && event.target === event.currentTarget) setTurn(null)
          }}
        >
          <div data-theme="dark" data-card-popup="modal" data-mode={turn?.mode ?? mode} className="flex flex-col gap-32 rounded-s bg-surface-primary p-16">
            <div className="flex items-center justify-between gap-16">
              <h2 id={titleId} className="text-label-12 text-text-primary">
                {cardPopupWords(turn?.mode ?? mode).title}
              </h2>
              {/* Figma's CloseButton, as the toast's: 12px tall, the MenuButton centred in it (its padding reaching above and below). */}
              <div className="flex h-12 shrink-0 items-center">
                <button ref={closeButton} type="button" onClick={close} {...(working ? { 'aria-disabled': true } : {})} className={FRAME_BUTTON}>
                  <Icon name="close" />
                  <FrameButtonLabel>{WORDS.close}</FrameButtonLabel>
                </button>
              </div>
            </div>
            {turn ? (
              <CardPopupBody
                key={turn.count}
                open={open}
                mode={turn.mode}
                recurring={recurring}
                calls={calls}
                seam={seam}
                token={token}
                working={working}
                onWorking={setWorking}
                popup={popup}
                closeButton={closeButton}
                onClose={close}
                onSaved={onSaved}
                onStale={onStale}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}

type CardPopupBodyProps = Pick<CardPopupProps, 'open' | 'mode' | 'recurring' | 'calls' | 'onClose' | 'onSaved' | 'onStale'> & {
  seam: PaymentSeam
  token: () => Promise<string | null>
  working: boolean
  onWorking: (working: boolean) => void
  popup: RefObject<HTMLDivElement | null>
  closeButton: RefObject<HTMLButtonElement | null>
}

/** One opening of the popup: everything under its header. Made afresh each time the popup opens. */
function CardPopupBody({ open, mode, recurring, calls, seam, token, working, onWorking, popup, closeButton, onClose, onSaved, onStale }: CardPopupBodyProps) {
  const words = cardPopupWords(mode)
  const press = useAccountPress(token)
  const device = useGridColumns() >= 24 ? 'desktop' : 'mobile'
  const here = usePathname()
  /** One save at a time: the press, Stripe's confirm and the save are one piece of work. */
  const running = useRef(false)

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
  const [chosen, setChosen] = useState<PayWith>('card')
  // A wallet is the way the card is given only while its own button says it is here: otherwise a typed card.
  const payWith = wayToPay(chosen, 'card', { wallets, cardAsked: true, sheet: CARD_SHEET })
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
  /** What the last press came to, when it wasn't a saved card: the Worker's words for a refusal, or the popup's own. */
  const [notice, setNotice] = useState<string | null>(null)
  /**
   * A card-save Stripe has confirmed whose save is still to be answered (lib/account/card.ts, `keepsCardSave`): the
   * next press sends only the save again. Any change to the card, or to how it is given, lets it go.
   */
  const [confirmed, setConfirmed] = useState<string | null>(null)
  const onCardChange = useCallback((field: CardFieldName, change: CardFieldChange) => {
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
  const walletInPlace = confirmed === null ? walletKind : null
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
    setNotice(result.kind === 'refused' ? result.message : WORDS.setupNoAnswer)
    return null
  }

  /** Step 3: the Worker saves the card that card-save left. The one place a card is saved. */
  const sendSave = async (setupIntentId: string) => {
    const result = await press.send(CARD_PRESS.save, setupIntentId, (login, key) => calls.cardSave(login, key, setupIntentId))
    if (result === null) return
    if (result.kind === 'done') return onSaved(result.answer, mode)
    setConfirmed(keepsCardSave(result) ? setupIntentId : null)
    setNotice(result.kind === 'refused' ? result.message : WORDS.saveNoAnswer)
    // No answer: it may have gone through, so the page behind shows the card as it now is.
    if (result.kind !== 'refused') onStale()
  }

  /** After step 2: the bank's own words for a card it refused (nothing is sent); else on to the save. */
  const afterStripe = async (outcome: StripeOutcome, typed: boolean) => {
    if (outcome.cardWords !== null) return typed ? setCardWords(outcome.cardWords) : setNotice(outcome.cardWords)
    // Stripe was never given the card (its field wasn't there to read).
    if (!outcome.setupIntentId) return setNotice(WORDS.notConfirmed)
    await sendSave(outcome.setupIntentId)
  }

  /** What the last press showed is let go as the next one starts. */
  const start = () => {
    setNotice(null)
    setWalletGone(null)
    setCardWords(null)
  }

  const save = () => {
    if (running.current) return
    start()
    // A card-save already confirmed: only its save is sent again.
    if (confirmed !== null) return void run(() => sendSave(confirmed))
    // With a wallet chosen, the wallet's own button is the only way to give the card.
    if (walletKind !== null) return
    setChecked(true)
    const first = problems[0]
    if (first) return document.getElementById(fieldIdOf(first.path))?.focus()
    void run(async () => {
      const clientSecret = await askSetup()
      if (clientSecret === null) return
      await afterStripe(await seam.confirmCard({ kind: 'setup', clientSecret }, { name: name.trim(), postcode: postcode.trim() }), true)
    })
  }

  // --- The wallet's own button. Its press is answered at once (Stripe allows a second); the Worker is asked for the
  // card-save once the customer has agreed in the sheet.
  const onWalletPress = (): boolean => {
    if (running.current || recurring === undefined) return false
    start()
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
        await afterStripe(await sheet.confirm({ kind: 'setup', clientSecret }), false)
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
      <div data-card-popup="methods" inert={working}>
        <PaymentMethods
          device={device}
          savedCard={null}
          payWith={payWith}
          onPayWith={(next) => {
            setChosen(next)
            setWalletGone(null)
            setConfirmed(null)
          }}
          cardName={name}
          onCardName={(next) => {
            setName(next)
            setConfirmed(null)
          }}
          cardPostcode={postcode}
          onCardPostcode={(next) => {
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
          walletLine={words.walletLine}
        />
      </div>
      {shownNotice ? (
        <p role="alert" data-card-popup="notice" className="text-copy-12 text-text-error">
          {shownNotice}
        </p>
      ) : null}
      <div data-card-popup="buttons" className="flex flex-col gap-8">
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
              busyWords={WORDS.saving}
              {...(here ? { returnTo: here } : {})}
            />
          ))}
          {walletInPlace ? null : (
            <>
              <BigButton onClick={save} loading={working} ring>
                {words.save}
              </BigButton>
              <BusyNote busy={working} words={WORDS.saving} />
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

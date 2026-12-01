'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useStore } from 'zustand'

import { useAccount } from '@/components/frame/useAccount'
import { useFramePanels } from '@/components/frame/useFramePanels'
import { Grid } from '@/components/layout/Grid'
import { StickyColumn } from '@/components/layout/StickyColumn'
import { useGridColumns } from '@/components/layout/useGridColumns'
import { ConfirmSection } from '@/components/modules/checkout/ConfirmSection'
import { ContactSection, type ContactBusy, type ContactState } from '@/components/modules/checkout/ContactSection'
import { DeliverySection } from '@/components/modules/checkout/DeliverySection'
import { MembershipOfferSection, NO_OFFER } from '@/components/modules/checkout/MembershipOfferSection'
import { OrderSummary } from '@/components/modules/checkout/OrderSummary'
import { PartySection } from '@/components/modules/checkout/PartySection'
import { PaymentSection } from '@/components/modules/checkout/PaymentSection'
import { useTurnstile } from '@/components/modules/checkout/useTurnstile'
import { WalletButton } from '@/components/modules/checkout/WalletButton'
import { ProductInfoPanel, type InfoTab } from '@/components/modules/shop/ProductInfoPanel'
import type { CheckoutNoticeContent } from '@/components/modules/checkout/CheckoutNotice'
import type { BagQuoteInput } from '@/contracts/bag'
import { askDetails as askDetailsRoute, askEmailOnFile, type AskDetails, type AskEmail } from '@/lib/checkout/api'
import { problemAt, problemsOf, type NamedField, type OwnChecks, type Problem } from '@/lib/checkout/check'
import { typedDate } from '@/lib/checkout/dates'
import { checkoutInput, NO_FIELDS, partyFor, type CheckoutFields, type Held, type PartyFields, type PayWith, type PersonFields } from '@/lib/checkout/form'
import { offerValue, type Offer } from '@/lib/checkout/offers'
import type { CardFieldChange, CardFieldName, PaymentSeam, WalletKind, WalletSheet, WalletsHere } from '@/lib/checkout/payment-seam'
import { checkoutPress, orderBody, type PaymentAsked, type PressDeps, type PressResult, type SettledAttempt } from '@/lib/checkout/place-order'
import { shownFor, type Kept } from '@/lib/checkout/refusals'
import { STRIPE_SEAM } from '@/lib/checkout/stripe'
import { summaryItems, summaryTotals } from '@/lib/checkout/summary'
import { tokenAhead } from '@/lib/checkout/turnstile'
import { recurringFor, walletFor, wayToPay } from '@/lib/checkout/wallet'
import { CHECKOUT_COPY as COPY, PAYMENT_WORDS as PAY } from '@/lib/checkout/words'
import { whenLine } from '@/lib/dates'
import { signIn } from '@/lib/frame/sign-in'
import { looksLikeEmail } from '@/lib/frame/newsletter'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'
import { confirmationAddress } from '@/lib/routes/checkout'
import { BAG_LIMITS, bagStore, chooseOffer, setCount, type BagItem } from '@/lib/shop/bag'
import { askBagQuote, type AskBagQuote, type BagQuote } from '@/lib/shop/bag-quote'
import { pounds } from '@/lib/shop/money'
import { noteKeepSignedIn, sendCode as sendCodeRoute, signedInLogin, verifyCode as verifyCodeRoute, type SendResult, type VerifyResult } from '@/lib/sign-in/supabase'
import { SIGN_IN_COPY } from '@/lib/sign-in/words'

/** How long "Code sent" stands in Resend code's place (as the sign-in popup's: 6 seconds). */
const RESENT_FOR_MS = 6000
/** A quote is asked this long after the last change while the customer types (the first is asked at once). */
const QUOTE_PAUSE_MS = 300

/** From 768px: the header's 73px, then Figma's 80 above each column (the summary keeps it as it sticks, W90a3). */
const DESKTOP_TOP = 'pt-[calc(73px_+_var(--spacing-80))]'

/** Reasons a line is left out that fewer people or places would fix: the add that caused it is taken back. */
const TOO_MANY = new Set(['too_many_people', 'not_enough_spaces', 'not_enough_places'])

/** Words for what Figma doesn't draw here, marked "not drawn" in the W90a report. */
const NOT_DRAWN = {
  /** The email check couldn't be asked (no answer), or Turnstile gave no token. */
  emailCheckFault: "We couldn't check your email just now. Please try again.",
  /** The order summary while the first quote is on its way. */
  loading: 'Getting your order',
} as const

export type CheckoutAuth = { sendCode: (email: string, returnTo: string) => Promise<SendResult>; verifyCode: (email: string, code: string) => Promise<VerifyResult> }

const SUPABASE_AUTH: CheckoutAuth = { sendCode: sendCodeRoute, verifyCode: verifyCodeRoute }

/** A card field before anything is typed in it (and whenever its box is drawn afresh). */
const EMPTY_FIELD: CardFieldChange = { empty: true, complete: false, error: null }
const EMPTY_CARD: Record<CardFieldName, CardFieldChange> = { cardNumber: EMPTY_FIELD, cardExpiry: EMPTY_FIELD, cardCvc: EMPTY_FIELD }

/** No line kept (a stored attempt's answer names no field of this page). */
const NONE_KEPT: Kept = { bookings: [], events: [], products: [], giftCards: [] }

export type CheckoutProps = {
  offers: readonly Offer[]
  info: Record<'safety' | 'eventWaiver' | 'terms', InfoTab | null>
  /** The seams a story or a test gives its own of: the Worker's three reads, the login's token, Supabase's code, Stripe, the order routes. */
  ask?: AskBagQuote
  askDetails?: AskDetails
  askEmail?: AskEmail
  token?: () => Promise<string | null>
  auth?: CheckoutAuth
  /** W90b: Stripe in the browser (lib/checkout/stripe.ts), or a story's own. */
  stripe?: PaymentSeam
  /** W90b: what the press runs on (the order routes, the tab's storage, time), each a story's own where given. */
  orders?: Partial<PressDeps>
  /** A story's fields as typed, Pay as pressed (the problems shown), the phone summary open, Contact's step. */
  initial?: Partial<CheckoutFields>
  checked?: boolean
  summaryOpen?: boolean
  contactStart?: 'guest' | 'login' | 'code' | 'email on file'
  /** A story's bag, already read (the page itself waits for the bag kept in this browser). */
  bagReady?: boolean
}

const loginToken = async (): Promise<string | null> => (await signedInLogin())?.token ?? null

/** Whether the bag kept in this browser has been read (the frame reads it after the first drawing). */
function useBagRead(given: boolean): boolean {
  const read = useSyncExternalStore(
    (changed) => bagStore.persist.onFinishHydration(changed),
    () => bagStore.persist.hasHydrated(),
    () => false
  )
  return given || read
}

type Answered = { asked: string; quote: BagQuote | null; failed: boolean }

/** The kept lines' places in the quote's input (the order sends only those). */
const keptOf = <Line extends { leftOut: boolean }>(lines: readonly Line[]): number[] => lines.flatMap((line, index) => (line.leftOut ? [] : [index]))

/**
 * W90a: the checkout page (Figma 02 Designs - Stage 1, Checkout: "New (all sections)" 943:3079 and its phone 968:11283,
 * and the frames beside them), in Dark as every frame draws it. The sections in grid columns 3 to 13 from 768px, 64px
 * apart (Contact, Delivery, each session booking and event, the membership offer, Payment, Confirm), the order summary
 * card in columns 15 to 22; on a phone the ORDER SUMMARY bar the width of the screen under the header, opening in place,
 * and the sections 32px below it.
 *
 * Everything is the Worker's: the checkout quote (W86e's bag quote in `mode: 'checkout'`, W89b) asked when the page
 * opens, after any change (a moment after typing stops) and on sign-in or out; the signed-in customer's details
 * (shown in the fields the account holds, disabled, and never sent back but the name). The page adds nothing up. A
 * line the quote leaves out stays in the bag and isn't here; an empty bag goes home (docs/url-map.md), and one with
 * nothing the checkout can keep goes home with the bag open, which says why.
 *
 * Pay (or Book now) checks the page first: every field the quote names and the page's own (a guest's email, both
 * halves of a name, the ticks, the card's fields), listed in CheckoutNotice with a link to each and shown under each
 * field (backend log 17). A guest's email is checked first (WQ140): one on file is sent the code, in place in Contact.
 *
 * W90b: then the order is placed and paid (lib/checkout/place-order.ts): the press with its key and Turnstile's token,
 * the customer's card confirmed with Stripe in the browser (their card's fields, their saved card, or the wallet's own
 * button in Pay Now's place, WQ128), and the Worker asked how it ended. Paid: the bag is emptied and the page goes to
 * the order's confirmation. Not paid: the words above Pay (and the card's own under its fields), nothing held. Refused:
 * the Worker's words, above Pay or under the field they name (lib/checkout/refusals.ts). An attempt this tab left
 * unsettled (a reload, the checkout opened again) is settled before anything else.
 */
export function Checkout({
  offers,
  info,
  ask = askBagQuote,
  askDetails = askDetailsRoute,
  askEmail = askEmailOnFile,
  token = loginToken,
  auth = SUPABASE_AUTH,
  stripe: seam = STRIPE_SEAM,
  orders,
  initial,
  checked: checkedAtFirst = false,
  summaryOpen: openAtFirst = false,
  contactStart = 'guest',
  bagReady = false,
}: CheckoutProps) {
  const router = useRouter()
  const panels = useFramePanels()
  const account = useAccount()
  const items = useStore(bagStore, (state) => state.items)
  const read = useBagRead(bagReady)
  const wide = useGridColumns() >= 24
  const device = wide ? 'desktop' : 'mobile'

  const status = account.state.status
  const signedIn = status === 'signed_in'
  const me = account.state.status === 'signed_in' ? account.state.me : null

  const [fields, setFields] = useState<CheckoutFields>({ ...NO_FIELDS, ...initial })
  const set = useCallback((change: Partial<CheckoutFields>) => setFields((now) => ({ ...now, ...change })), [])
  const fieldsRef = useRef(fields)
  useEffect(() => {
    fieldsRef.current = fields
  }, [fields])

  // --- W90b: the press (lib/checkout/place-order.ts), one for the page, so a key kept after no answer is there for the
  // next press. It empties the bag when an order is paid, and the page then goes to the order's confirmation.
  const [machine] = useState(() => checkoutPress(orders))
  /** A press is running, or this tab's unsettled attempt is being settled: Pay shows its ring. */
  const [paying, setPaying] = useState(false)
  /** The order is with the Worker or Stripe: what was sent can't be changed until it has ended. */
  const [locked, setLocked] = useState(false)
  /** The page is on its way to an order's confirmation (a bag emptied because it was paid for is not "nothing to check out"). */
  const leaving = useRef(false)
  /** The attempt this tab left unsettled, being settled (W89a plan 3.5): Pay and the email check wait for it. */
  const settling = useRef<Promise<void> | null>(null)

  // --- Who is paying: the account's details (W89b), shown disabled where the account holds them.
  const [held, setHeld] = useState<Held | null>(null)
  const [savedCard, setSavedCard] = useState<{ brand: string | null; last4: string | null } | null>(null)
  useEffect(() => {
    if (!signedIn) return
    let gone = false
    void (async () => {
      const login = await token()
      const details = login ? await askDetails(login) : null
      if (gone || !details) return
      setHeld({ firstName: details.firstName, lastName: details.lastName, email: details.email, dateOfBirth: details.dateOfBirth })
      setSavedCard(details.savedCard)
      // A saved address and mobile fill the fields once (they can still be changed); never over what is typed.
      setFields((now) => ({
        ...now,
        phone: now.phone || (details.phone ?? ''),
        address: details.address && !now.address.line1 ? { firstName: details.firstName, lastName: details.lastName, line1: details.address.line1, line2: details.address.line2 ?? '', city: details.address.city, postcode: details.address.postcode } : now.address,
      }))
    })()
    return () => {
      gone = true
    }
  }, [signedIn, token, askDetails])
  const heldNow = signedIn ? held : null

  // --- The checkout quote.
  const input = useMemo(() => checkoutInput(items, fields, heldNow), [items, fields, heldNow])
  const asked = `${signedIn ? 'customer' : 'public'}:${JSON.stringify(input)}`
  // W90b: a refused order may mean the figures or the lines have changed: the same question is asked again (`turn`).
  const [turn, setTurn] = useState(0)
  const askedNow = `${turn}|${asked}`
  const [answered, setAnswered] = useState<Answered>({ asked: '', quote: null, failed: false })
  const waiting = useRef<((answer: Answered) => void)[]>([])
  /** An add whose answer may refuse it (too many people): taken back if so, and the line held at what it was. */
  const added = useRef<{ lineId: string; from: number } | null>(null)
  const [limits, setLimits] = useState<Readonly<Record<string, number>>>({})
  const knowsWho = status === 'signed_in' || status === 'signed_out' || status === 'needs_details'
  const firstAsked = answered.asked === ''

  useEffect(() => {
    if (!read || items.length === 0 || !knowsWho) return
    const stop = new AbortController()
    const body = JSON.parse(asked.slice(asked.indexOf(':') + 1)) as BagQuoteInput
    const timer = window.setTimeout(
      () =>
        void (async () => {
          const login = signedIn ? await token() : null
          const quote = await ask(body, login, stop.signal)
          if (stop.signal.aborted) return
          const answer: Answered = { asked: askedNow, quote, failed: quote === null }
          setAnswered((last) => ({ ...answer, quote: quote ?? last.quote }))
          for (const done of waiting.current.splice(0)) done(answer)
          // An add the Worker can't take (more people than the session or the event has room for): back as it was.
          const last = added.current
          if (quote && last) {
            added.current = null
            const line = [...quote.bookings, ...quote.events].find((one) => one.lineId === last.lineId)
            if (line?.leftOut && line.problem && TOO_MANY.has(line.problem.reason)) {
              setCount(last.lineId, last.from)
              setLimits((now) => ({ ...now, [last.lineId]: last.from }))
            }
          }
        })(),
      firstAsked ? 0 : QUOTE_PAUSE_MS
    )
    return () => {
      window.clearTimeout(timer)
      stop.abort()
    }
  }, [read, items.length, knowsWho, asked, askedNow, signedIn, token, ask, firstAsked])

  const quote = answered.quote
  const checkout = quote?.checkout ?? null
  const fresh = answered.asked === askedNow && !answered.failed
  /** The answer to what the page holds now: at once when it is in, else when it comes. */
  const freshAnswer = useCallback((): Promise<Answered> => (fresh ? Promise.resolve(answered) : new Promise((done) => waiting.current.push(done))), [fresh, answered])

  // --- Nothing to check out: home (docs/url-map.md), with the bag open when it holds lines the checkout can't keep.
  const keptCount = quote ? [...quote.bookings, ...quote.events, ...quote.products, ...quote.giftCards, ...(quote.membership ? [quote.membership] : []), ...(quote.sessionPass ? [quote.sessionPass] : [])].filter((line) => !line.leftOut).length : null
  const nothingKept = fresh && keptCount === 0
  useEffect(() => {
    // W90b: an order that is paid empties the bag while its press is still running, and the page then goes to its
    // confirmation: neither is an empty bag to go home for.
    if (!read || paying || leaving.current) return
    if (items.length === 0) router.replace('/', { transitionTypes: PAGE_TRANSITION_TYPES })
    else if (nothingKept) {
      router.replace('/', { transitionTypes: PAGE_TRANSITION_TYPES })
      panels.open('bag')
    }
  }, [read, items.length, nothingKept, router, panels, paying])

  // --- Contact: a guest, signing in in place (the code), or signed in.
  const [flow, setFlow] = useState<'guest' | 'login' | 'code' | 'email on file'>(contactStart)
  const [busy, setBusy] = useState<ContactBusy | null>(null)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [checkedEmail, setCheckedEmail] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [wrongCode, setWrongCode] = useState(false)
  const [codeError, setCodeError] = useState<string | null>(null)
  const [resent, setResent] = useState(false)
  const emailCheck = useTurnstile('email')
  const payCheck = useTurnstile('pay')
  const buyingInBag = items.some((item) => item.kind === 'membership' || item.kind === 'session_pass')
  const contactState: ContactState = signedIn ? 'logged in' : flow === 'guest' && buyingInBag ? 'if membership in bag' : flow

  useEffect(() => {
    if (!resent) return
    const timer = window.setTimeout(() => setResent(false), RESENT_FOR_MS)
    return () => window.clearTimeout(timer)
  }, [resent])

  /** Sends the code to the email (Supabase, as the sign-in popup), and shows `then` once it is on its way. */
  const sendTo = async (email: string, then: 'code' | 'email on file' | 'resent'): Promise<boolean> => {
    const result = await auth.sendCode(email, '/checkout')
    if (result !== 'sent') {
      const words = result === 'too_soon' ? SIGN_IN_COPY.tooSoon : result === 'invalid_email' ? SIGN_IN_COPY.invalidEmail : SIGN_IN_COPY.fault
      if (then === 'resent') setCodeError(words)
      else setEmailError(words)
      return false
    }
    noteKeepSignedIn(true)
    setCode('')
    setWrongCode(false)
    setCodeError(null)
    if (then === 'resent') setResent(true)
    else setFlow(then)
    return true
  }

  /**
   * WQ140: a guest's email is checked (Turnstile's `email` token, the Worker's answer) when its field is left, its arrow
   * pressed, or Pay pressed; one already on file is sent the code, in place. True: the guest can carry on.
   */
  const checkEmail = async (): Promise<boolean> => {
    const email = fieldsRef.current.email.trim()
    if (!looksLikeEmail(email)) return false
    if (checkedEmail === email.toLowerCase()) return true
    if (busy) return false
    // W90b: an attempt of this tab's not yet settled keeps the guest's own new record, so their own email would read
    // as "on file" and be sent a code. It is settled first; while one is still held, the email isn't asked about.
    await settling.current
    if (leaving.current || machine.held()) return false
    setBusy('email')
    setEmailError(null)
    try {
      const turnstile = await emailCheck.token()
      if (!turnstile) {
        setEmailError(NOT_DRAWN.emailCheckFault)
        return false
      }
      const answer = await askEmail(email, turnstile)
      if (answer.kind === 'refused') {
        setEmailError(answer.message)
        return false
      }
      if (answer.kind === 'fault') {
        setEmailError(NOT_DRAWN.emailCheckFault)
        return false
      }
      if (!answer.onFile) {
        setCheckedEmail(email.toLowerCase())
        return true
      }
      setBusy('send')
      await sendTo(email, 'email on file')
      return false
    } finally {
      setBusy(null)
    }
  }

  const onCode = async (typed: string) => {
    setCode(typed)
    setWrongCode(false)
    setCodeError(null)
    if (typed.length < 6 || busy) return
    setBusy('check')
    const result = await auth.verifyCode(fieldsRef.current.email, typed)
    if (result === 'signed_in') {
      const now = await account.check()
      // A login with no customer yet (a new email that asked for the code from Log in): Create your account, the popup's.
      if (now.status === 'needs_details') window.setTimeout(() => signIn({}), 0)
      setFlow('guest')
    } else if (result === 'wrong') {
      setWrongCode(true)
      setCodeError(SIGN_IN_COPY.wrongCode)
    } else setCodeError(result === 'too_soon' ? SIGN_IN_COPY.tooSoon : SIGN_IN_COPY.fault)
    setBusy(null)
  }

  // --- The lines the checkout keeps, and each party's fields.
  const bookingItems = items.filter((item): item is Extract<BagItem, { kind: 'booking' }> => item.kind === 'booking')
  const eventItems = items.filter((item): item is Extract<BagItem, { kind: 'event' }> => item.kind === 'event')
  const partyOf = (lineId: string, count: number): PartyFields => partyFor(fields.parties[lineId], count)
  const setParty = (lineId: string, count: number, change: Partial<PartyFields>) => setFields((now) => ({ ...now, parties: { ...now.parties, [lineId]: { ...partyFor(now.parties[lineId], count), ...change } } }))
  const setPerson = (lineId: string, count: number, index: number, change: Partial<PersonFields>) =>
    setFields((now) => {
      const party = partyFor(now.parties[lineId], count)
      return { ...now, parties: { ...now.parties, [lineId]: { ...party, people: party.people.map((person, at) => (at === index ? { ...person, ...change } : person)) } } }
    })
  const removePerson = (lineId: string, count: number, index: number) => {
    setFields((now) => {
      const party = partyFor(now.parties[lineId], count)
      return { ...now, parties: { ...now.parties, [lineId]: { ...party, people: party.people.filter((_, at) => at !== index) } } }
    })
    setCount(lineId, count - 1)
  }
  const addPerson = (lineId: string, count: number) => {
    added.current = { lineId, from: count }
    setCount(lineId, count + 1)
  }

  const keptBookings = quote ? keptOf(quote.bookings) : []
  const keptEvents = quote ? keptOf(quote.events) : []
  const attendingSomewhere = keptBookings.some((index) => partyOf(bookingItems[index]?.lineId ?? '', 0).attending) || keptEvents.some((index) => partyOf(eventItems[index]?.lineId ?? '', 0).attending)
  const attendingEvent = keptEvents.some((index) => partyOf(eventItems[index]?.lineId ?? '', 0).attending)
  const offerChosen = offers.find((offer) => {
    const line = items.find((item) => item.kind === 'membership' || item.kind === 'session_pass')
    return line && (line.kind === 'membership' || line.kind === 'session_pass') && offer.value === offerValue(line.kind === 'membership' ? { membershipPlan: line.membershipPlan, billing: line.billing } : { sessionPass: line.sessionPass })
  })
  const membershipItem = items.find((item): item is Extract<BagItem, { kind: 'membership' }> => item.kind === 'membership')
  const contactName = !signedIn && checkout?.contact.nameNeeded === true
  const offerBuyer = offerChosen !== undefined && (!signedIn || checkout?.contact.dateOfBirthNeeded === true)
  const ticks = { safety: attendingSomewhere, eventWaiver: attendingEvent }

  // --- W90b: how the customer pays. Stripe is asked for only when a card is (the quote's `cardNeeded`): whether it can
  // be used at all, and which wallets this device has (WQ128: one it hasn't is greyed, and can't be the way to pay).
  const cardNeeded = checkout?.cardNeeded ?? true
  const cardAsked = checkout?.cardNeeded === true
  const [stripeReady, setStripeReady] = useState<boolean | null>(null)
  const [walletsHere, setWalletsHere] = useState<WalletsHere | null>(null)
  useEffect(() => {
    if (!cardAsked) return
    let gone = false
    void seam.ready().then((ready) => {
      if (!gone) setStripeReady(ready)
    })
    void seam.wallets().then((here) => {
      if (!gone) setWalletsHere(here)
    })
    return () => {
      gone = true
    }
  }, [cardAsked, seam])
  /** A wallet whose own button Stripe then drew nothing for: not here either, whatever was heard before or comes after. */
  const [notDrawn, setNotDrawn] = useState<readonly WalletKind[]>([])
  const unavailable: WalletKind[] = (['apple_pay', 'google_pay'] as const).filter((wallet) => notDrawn.includes(wallet) || (walletsHere !== null && !(wallet === 'apple_pay' ? walletsHere.applePay : walletsHere.googlePay)))
  const usual: PayWith = savedCard?.last4 || checkout?.savedCard?.last4 ? 'saved_card' : 'card'
  const chosen: PayWith = fields.payWith ?? usual
  /** What a wallet's sheet would be for (the figure the card pays, the Worker's): null when no wallet button can be drawn. */
  const sheetNow = checkout ? walletFor(checkout) : null
  // A wallet is the way to pay only while its own button can be: on a device that has it, with a figure for its sheet.
  const payWith = wayToPay(chosen, usual, { unavailable, cardAsked, sheet: sheetNow })
  const walletKind: WalletKind | null = payWith === 'apple_pay' || payWith === 'google_pay' ? payWith : null
  const walletSheet = walletKind ? sheetNow : null
  const typingCard = cardAsked && payWith === 'card'

  // The card's fields, as Stripe says they stand (never what is in them), and the bank's own words for a card it refused.
  const [cardState, setCardState] = useState(EMPTY_CARD)
  const [cardWords, setCardWords] = useState<string | null>(null)
  const onCardChange = useCallback((field: CardFieldName, change: CardFieldChange) => {
    setCardState((now) => ({ ...now, [field]: change }))
    setCardWords(null)
  }, [])
  const cardProblems: { path: string; message: string }[] = !typingCard
    ? []
    : stripeReady === false
      ? [{ path: 'card.cardNumber', message: PAY.cardUnavailable }]
      : [
          ...(['cardNumber', 'cardExpiry', 'cardCvc'] as const).flatMap((field) => (cardState[field].complete ? [] : [{ path: `card.${field}`, message: cardState[field].error ?? PAY[field] }])),
          ...(fields.cardName.trim() === '' ? [{ path: 'card.name', message: PAY.cardName }] : []),
          ...(fields.cardPostcode.trim() === '' ? [{ path: 'card.postcode', message: PAY.cardPostcode }] : []),
        ]

  // --- What stops Pay.
  const own: OwnChecks = {
    email: signedIn ? null : fields.email,
    names: [
      ...keptBookings.flatMap((index) => {
        const item = bookingItems[index]
        if (!item) return []
        const party = partyOf(item.lineId, item.people)
        return party.people.flatMap((person, at) => (party.attending && at === 0 && heldNow ? [] : [{ path: `bookings.${index}.guests.${at}`, firstName: person.firstName, lastName: person.lastName }]))
      }),
      ...keptEvents.flatMap((index) => {
        const item = eventItems[index]
        if (!item) return []
        const party = partyOf(item.lineId, item.places)
        return party.people.flatMap((person, at) => (party.attending && at === 0 && heldNow ? [] : [{ path: `events.${index}.attendees.${at}`, firstName: person.firstName, lastName: person.lastName }]))
      }),
      ...(contactName || (offerBuyer && !signedIn) ? [{ path: 'buyer', firstName: fields.buyer.firstName, lastName: fields.buyer.lastName }] : []),
    ],
    ticks: [
      ...(checkout?.membershipTerms ? [{ path: 'agreed.membership' as const, ticked: fields.agreed.membership }] : []),
      ...(ticks.safety ? [{ path: 'agreed.safety' as const, ticked: fields.agreed.safety }] : []),
      ...(ticks.eventWaiver ? [{ path: 'agreed.eventWaiver' as const, ticked: fields.agreed.eventWaiver }] : []),
      { path: 'agreed.terms' as const, ticked: fields.agreed.terms },
    ],
    card: cardProblems,
  }
  /** W90b: the fields and ticks a refused order named (lib/checkout/refusals.ts), until the next press. */
  const [refused, setRefused] = useState<NamedField[]>([])
  const problems: Problem[] = checkout ? problemsOf([...refused, ...checkout.fields], own, COPY.own) : []
  const [checked, setChecked] = useState(checkedAtFirst)
  const errorAt = (path: string): string | null => (checked ? problemAt(problems, path) : null)

  // --- The codes field.
  const [codeTyped, setCodeTyped] = useState('')
  const [codeTried, setCodeTried] = useState<string | null>(null)
  const [codeWords, setCodeWords] = useState<string | null>(null)
  const applying = codeTried !== null && !fresh
  useEffect(() => {
    if (codeTried === null || !fresh || !checkout) return
    const row = checkout.codes.find((one) => one.code === codeTried.trim().toUpperCase())
    const tried = codeTried
    // The Worker's answer for the code just tried: taken (the field empties), or its words (the code is let go).
    void Promise.resolve().then(() => {
      setCodeTried(null)
      if (row?.problem && row.problem.reason !== 'not_needed') {
        setCodeWords(row.problem.message)
        setFields((now) => ({ ...now, codes: now.codes.filter((code) => code !== tried) }))
      } else setCodeTyped('')
    })
  }, [codeTried, fresh, checkout])
  const applied = (checkout?.codes ?? []).flatMap((row) =>
    row.problem && row.problem.reason !== 'not_needed'
      ? []
      : [
          {
            code: row.code,
            chip: row.kind === 'gift_card' ? COPY.giftCardChip(row.last4 ?? '') : row.code,
            line: row.kind === 'gift_card' && row.used !== null && row.left !== null ? COPY.giftCardLine(row.last4 ?? '', pounds(row.used), pounds(row.left)) : null,
          },
        ]
  )
  const codes = {
    value: codeTyped,
    onValue: (value: string) => {
      setCodeTyped(value)
      setCodeWords(null)
    },
    onApply: () => {
      const typed = codeTyped.trim()
      if (typed === '' || fields.codes.some((code) => code.toUpperCase() === typed.toUpperCase())) return
      setCodeWords(null)
      setCodeTried(typed)
      set({ codes: [...fields.codes, typed].slice(0, 11) })
    },
    applying,
    error: codeWords,
    applied,
    onRemove: (removed: string) => set({ codes: fields.codes.filter((code) => code.trim().toUpperCase() !== removed) }),
  }

  // --- Pay (W90b).
  /** What the last press came to, above Pay (the page's own problems take its place while there are any). */
  const [pressNotice, setPressNotice] = useState<CheckoutNoticeContent | null>(null)

  const toConfirmation = (orderId: string, linkToken: string | null) => {
    leaving.current = true
    router.push(confirmationAddress(orderId, linkToken), { transitionTypes: PAGE_TRANSITION_TYPES })
  }

  /** Shows what a press (or this tab's settled attempt) came to. `kept`: the lines the press sent, for the fields a refusal names. */
  const show = (result: PressResult | SettledAttempt, kept: Kept) => {
    if (result.kind === 'none' || result.kind === 'busy') return
    // Paid: the bag is emptied (the press does it), and the order's confirmation is next.
    if (result.kind === 'paid') return toConfirmation(result.orderId, result.token)
    // Still being confirmed after 30 seconds (W89a plan L21): the confirmation's pending state asks again, and says so.
    if (result.kind === 'pending') {
      setPressNotice({ type: 'words', message: result.message })
      return toConfirmation(result.orderId, result.token)
    }
    if (result.kind === 'not_paid') {
      setPressNotice({ type: 'payment not confirmed', message: result.message })
      setCardWords(result.cardWords)
      return
    }
    if (result.kind === 'no_answer') return setPressNotice({ type: 'words', message: PAY.noAnswer })
    const shown = shownFor(result.refusal, kept)
    setPressNotice(shown.notice === null ? null : shown.notice.type === 'total changed' ? { type: 'total changed', total: pounds(shown.notice.total) } : shown.notice)
    setRefused(shown.fields)
    if (shown.codes.length > 0) {
      // A code that can't be used any more is let go, with its words under the codes field.
      const gone = new Set(shown.codes.map((row) => row.code.trim().toUpperCase()))
      setCodeWords(shown.codes[0]?.message ?? null)
      setFields((now) => ({ ...now, codes: now.codes.filter((code) => !gone.has(code.trim().toUpperCase())) }))
    }
    // WQ140: the email has an account after all: the code is sent, and asked for in place in Contact.
    if (shown.sendCode && !signedIn) {
      setCheckedEmail(null)
      setBusy('send')
      void sendTo(fieldsRef.current.email.trim(), 'email on file').finally(() => setBusy(null))
    }
    if (shown.requote) setTurn((now) => now + 1)
  }

  // An attempt this tab left unsettled (a reload, the checkout opened again) is settled before anything else (W89a
  // plan 3.5): paid, it is the customer's order after all; not paid, it says so above Pay and nothing is held.
  useEffect(() => {
    if (!read || !knowsWho || settling.current || !machine.held()) return
    settling.current = Promise.resolve().then(async () => {
      setPaying(true)
      try {
        show(await machine.settleAttempt(token), NONE_KEPT)
      } finally {
        setPaying(false)
      }
    })
    // Once a visit: `show` is this drawing's, and the attempt is the tab's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, knowsWho, machine, token])

  /** Stripe's confirm for a card: the customer's saved card as the Worker put it on the payment, or the card typed in. */
  const confirmCard = (payment: PaymentAsked) =>
    payment.savedCard ? seam.confirmSavedCard(payment) : seam.confirmCard(payment, { name: fieldsRef.current.cardName.trim(), postcode: fieldsRef.current.cardPostcode.trim() })

  /**
   * The press: the page's own checks, then the order (lib/checkout/place-order.ts). Null: the page stopped it, and
   * nothing was sent. `sheetToPay`: the figure the wallet's sheet was opened with, which must still be what the card pays.
   */
  const sendPress = async (confirm: (payment: PaymentAsked) => ReturnType<PaymentSeam['confirmCard']>, turnstileToken: () => Promise<string | null>, sheetToPay: string | null): Promise<PressResult | null> => {
    // Nothing can be charged for the order the Worker is still holding, and nothing new is sent until it has let go.
    const waiting = machine.waiting()
    if (waiting !== null) {
      setPressNotice({ type: 'words', message: waiting })
      return null
    }
    // This tab's own attempt first: until it is undone it holds its spaces and, for a guest, their record.
    const before = await machine.settleAttempt(token)
    if (before.kind !== 'none' && before.kind !== 'not_paid') {
      show(before, NONE_KEPT)
      return before
    }
    if (!signedIn && !(await checkEmail())) return null
    const answer = await freshAnswer()
    const now = answer.quote?.checkout
    // The problems as the answer to what the page holds now says (the fields typed meanwhile included).
    if (!answer.quote || !now || problemsOf(now.fields, own, COPY.own).length > 0) return null
    if (sheetToPay !== null && now.toPay !== sheetToPay) {
      // The wallet's sheet showed another figure than is true now: nothing is placed, and the new total is shown.
      setPressNotice({ type: 'total changed', total: pounds(now.toPay) })
      return null
    }
    // No order is placed that couldn't then be paid: Stripe must be there before a card is asked for.
    if (now.cardNeeded && !(await seam.ready())) {
      setPressNotice({ type: 'words', message: PAY.cardUnavailable })
      return null
    }
    const kept: Kept = { bookings: keptOf(answer.quote.bookings), events: keptOf(answer.quote.events), products: keptOf(answer.quote.products), giftCards: keptOf(answer.quote.giftCards) }
    const body = orderBody({
      input,
      fields: fieldsRef.current,
      signedIn,
      confirmed: { amountDue: answer.quote.totals.total, toPay: now.toPay },
      keptBookings: kept.bookings,
      keptEvents: kept.events,
      keptProducts: kept.products,
      keptGiftCards: kept.giftCards,
      payWith,
    })
    setLocked(true)
    try {
      const result = await machine.placeOrder({ signedIn, body, turnstileToken, loginToken: token, confirm })
      show(result, kept)
      return result
    } finally {
      setLocked(false)
    }
  }

  /** What the last press showed is let go as the next one starts. */
  const startPress = () => {
    setChecked(true)
    setPressNotice(null)
    setRefused([])
    setCardWords(null)
  }

  const onPay = async () => {
    // With a wallet chosen and a card asked for, the wallet's own button is the only way to pay (WQ128).
    if (paying || (walletKind !== null && cardNeeded)) return
    startPress()
    setPaying(true)
    try {
      await sendPress(confirmCard, payCheck.token, null)
    } finally {
      setPaying(false)
    }
  }

  // --- The wallet's own button (WQ128). Its press is answered at once (Stripe allows a second): the page's problems
  // as they stand, as Pay Now checks them; the checks that take an answer (a guest's email, the quote) run once the
  // customer has agreed in the sheet, before any order is placed.
  /** The figure the wallet's sheet was opened with. */
  const sheetToPay = useRef<string | null>(null)
  /** Turnstile's token, asked for as the sheet opens so it is there when the customer has agreed (lib/checkout/turnstile.ts). */
  const earlyToken = useRef<(() => Promise<string | null>) | null>(null)
  const onWalletPress = (): boolean => {
    if (paying) return false
    startPress()
    if (!checkout || problems.length > 0) return false
    sheetToPay.current = checkout.toPay
    earlyToken.current = tokenAhead(payCheck.token)
    return true
  }
  const onWalletConfirm = async (sheet: WalletSheet) => {
    if (paying) return sheet.failed()
    setPaying(true)
    let reached = false
    try {
      const submitted = await sheet.submit()
      if (!submitted.ok) {
        setPressNotice({ type: 'words', message: submitted.message ?? PAY.walletFailed })
        return
      }
      // The token asked for as the sheet opened, while it is young and unspent; a fresh one otherwise.
      const turnstileToken = earlyToken.current ?? payCheck.token
      earlyToken.current = null
      await sendPress(
        (payment) => {
          reached = true
          return sheet.confirm(payment)
        },
        turnstileToken,
        sheetToPay.current
      )
    } finally {
      // Nothing was given to Stripe to confirm (the page or the Worker stopped it): the sheet closes as not paid.
      if (!reached) sheet.failed()
      setPaying(false)
    }
  }

  // --- The popup the ticks' links open (WQ94).
  const tabs = (['safety', 'eventWaiver', 'terms'] as const).flatMap((key) => {
    const tab = info[key]
    return tab && (key === 'terms' || ticks[key]) ? [tab] : []
  })
  const [infoOpen, setInfoOpen] = useState(false)
  const [infoTab, setInfoTab] = useState('terms')

  const [summaryOpen, setSummaryOpen] = useState(openAtFirst)

  if (!read || items.length === 0 || !knowsWho) return <div data-theme="dark" className="flex-1 bg-surface-primary" />

  const summary = quote ? { items: summaryItems(items, quote), totals: summaryTotals(quote) } : { items: [], totals: { rows: [], total: '' } }
  const addressTyped = fields.address.line1.trim() !== '' && fields.address.city.trim() !== '' && fields.address.postcode.trim() !== ''

  return (
    <div data-theme="dark" data-checkout="" className="flex-1 bg-surface-primary">
      <h1 className="sr-only">{COPY.pageTitle}</h1>
      {/* The header lies over the top of the page (fixed, see-through): its own height first, 57px on a phone (16px
          round the 25px Bag) and 73 from 768px (24px round it), as Figma's checkout frames draw it. */}
      {!wide && quote ? (
        <div className="pt-[57px]" inert={locked}>
          <OrderSummary device="mobile" items={summary.items} totals={summary.totals} codes={codes} open={summaryOpen} onToggle={() => setSummaryOpen((open) => !open)} />
        </div>
      ) : null}
      {/* From 768px the room under the header is each column's own (W90a3), so the summary keeps it as it sticks. */}
      <Grid className={`items-start pb-120 ${wide ? '' : quote ? 'pt-32' : 'pt-[57px]'}`}>
        <div className={`col-span-6 flex flex-col gap-64 md:col-span-11 md:col-start-3 ${wide ? DESKTOP_TOP : ''}`}>
          {/* W90b (backend log 17): while the order is being placed and paid the sections above Pay can't be changed
              (what was sent is what is being paid for). They are drawn as they were: only what they take is held. */}
          <div inert={locked} data-checkout-locked={locked ? '' : undefined} className="contents">
          <ContactSection
            state={contactState}
            email={signedIn ? (me?.email ?? '') : fields.email}
            onEmail={(email) => {
              set({ email })
              setEmailError(null)
            }}
            emailError={emailError ?? errorAt('contact.email')}
            onEmailDone={() => void checkEmail()}
            emailNews={fields.emailNews}
            onEmailNews={(emailNews) => set({ emailNews })}
            name={
              contactName
                ? {
                    firstName: fields.buyer.firstName,
                    lastName: fields.buyer.lastName,
                    onName: (change) => set({ buyer: { ...fields.buyer, ...change } }),
                    errors: { firstName: errorAt('buyer.firstName'), lastName: errorAt('buyer.lastName') },
                  }
                : null
            }
            onLogIn={() => setFlow('login')}
            onGuest={() => setFlow('guest')}
            onSendCode={() => {
              if (!looksLikeEmail(fields.email)) return setEmailError(SIGN_IN_COPY.invalidEmail)
              setBusy('send')
              void sendTo(fields.email.trim(), 'code').finally(() => setBusy(null))
            }}
            code={code}
            onCode={(typed) => void onCode(typed)}
            wrongCode={wrongCode}
            codeError={codeError}
            resent={resent}
            onChangeEmail={() => {
              setFlow(flow === 'email on file' ? 'guest' : 'login')
              setCheckedEmail(null)
            }}
            onResend={() => {
              setBusy('resend')
              void sendTo(fields.email.trim(), 'resent').finally(() => setBusy(null))
            }}
            busy={busy}
            me={me ? { firstName: me.firstName, email: me.email } : null}
            onNotYou={() => {
              void account.logOut()
              setFlow('guest')
              setHeld(null)
              setSavedCard(null)
            }}
            security={emailCheck.box}
          />

          {checkout && (checkout.delivery.choice || checkout.delivery.posted || checkout.delivery.collected) ? (
            <DeliverySection
              choice={checkout.delivery.choice}
              method={fields.deliveryMethod}
              onMethod={(deliveryMethod) => set({ deliveryMethod })}
              posted={checkout.delivery.posted}
              collected={checkout.delivery.collected}
              address={{
                address: fields.address,
                onAddress: (change) => set({ address: { ...fields.address, ...change } }),
                phone: fields.phone,
                onPhone: (phone) => set({ phone }),
                textNews: fields.textNews,
                onTextNews: (textNews) => set({ textNews }),
                errors: {
                  firstName: errorAt('delivery.address.firstName'),
                  lastName: errorAt('delivery.address.lastName'),
                  line1: errorAt('delivery.address.line1'),
                  city: errorAt('delivery.address.city'),
                  postcode: errorAt('delivery.address.postcode'),
                },
              }}
              shipping={{ options: addressTyped ? checkout.delivery.options : [], value: fields.postage, onChange: (postage) => set({ postage }) }}
            />
          ) : null}

          {keptBookings.map((index) => {
            const item = bookingItems[index]
            const answer = quote?.bookings[index]
            if (!item || !answer) return null
            const party = partyOf(item.lineId, item.people)
            const startsAt = answer.startsAt ?? item.show.startsAt ?? ''
            const kind = answer.bookingType === 'private' ? COPY.privateKind : COPY.publicKind
            return (
              <PartySection
                key={item.lineId}
                kind="session"
                path={`bookings.${index}`}
                title={`${item.show.name} Info`}
                line={[startsAt ? whenLine(startsAt) : null, kind, COPY.people(item.people)].filter(Boolean).join(' - ')}
                attending={party.attending}
                onAttending={(attending) => setParty(item.lineId, item.people, { attending })}
                people={party.people}
                onPerson={(at, change) => setPerson(item.lineId, item.people, at, change)}
                holder={heldShown(heldNow, signedIn ? (me?.email ?? null) : fields.email)}
                onRemove={(at) => removePerson(item.lineId, item.people, at)}
                canAdd={item.people < Math.min(limits[item.lineId] ?? BAG_LIMITS.people, BAG_LIMITS.people)}
                onAdd={() => addPerson(item.lineId, item.people)}
                over18={party.over18}
                onOver18={(over18) => setParty(item.lineId, item.people, { over18 })}
                errorAt={errorAt}
                message={{
                  include: party.includeMessage,
                  onInclude: (includeMessage) => setParty(item.lineId, item.people, { includeMessage }),
                  text: party.message,
                  onText: (message) => setParty(item.lineId, item.people, { message }),
                }}
              />
            )
          })}

          {keptEvents.map((index) => {
            const item = eventItems[index]
            const answer = quote?.events[index]
            if (!item || !answer) return null
            const party = partyOf(item.lineId, item.places)
            const startsAt = answer.startsAt ?? item.show.startsAt ?? ''
            const most = Math.min(answer.placesLeft ?? BAG_LIMITS.places, limits[item.lineId] ?? BAG_LIMITS.places, BAG_LIMITS.places)
            return (
              <PartySection
                key={item.lineId}
                kind="event"
                path={`events.${index}`}
                title={item.show.name}
                line={[startsAt ? whenLine(startsAt) : null, COPY.eventKind, COPY.people(item.places)].filter(Boolean).join(' - ')}
                attending={party.attending}
                onAttending={(attending) => setParty(item.lineId, item.places, { attending })}
                people={party.people}
                onPerson={(at, change) => setPerson(item.lineId, item.places, at, change)}
                holder={heldShown(heldNow, signedIn ? (me?.email ?? null) : fields.email)}
                onRemove={(at) => removePerson(item.lineId, item.places, at)}
                canAdd={item.places < most}
                onAdd={() => addPerson(item.lineId, item.places)}
                over18={party.over18}
                onOver18={(over18) => setParty(item.lineId, item.places, { over18 })}
                errorAt={errorAt}
              />
            )
          })}

          {checkout?.membershipOffer.show && offers.length > 0 ? (
            <MembershipOfferSection
              choices={offers}
              value={offerChosen?.value ?? NO_OFFER}
              onChoose={(value) => {
                const offer = offers.find((one) => one.value === value)
                if (!offer) return chooseOffer(null, null)
                if (offer.kind === 'pass') return chooseOffer({ sessionPass: offer.pass }, offer.show)
                const billing = membershipItem?.billing ?? (offer.monthly !== null ? 'monthly' : 'yearly')
                chooseOffer({ membershipPlan: offer.plan, billing }, offer.show)
              }}
              billing={membershipItem?.billing ?? 'monthly'}
              onBilling={(billing) => {
                if (offerChosen?.kind === 'membership') chooseOffer({ membershipPlan: offerChosen.plan, billing }, offerChosen.show)
              }}
              buyer={
                offerBuyer
                  ? {
                      person: { ...fields.buyer, dateOfBirth: heldNow?.dateOfBirth ? typedDate(heldNow.dateOfBirth) : fields.buyer.dateOfBirth },
                      onPerson: (change) => set({ buyer: { ...fields.buyer, ...change } }),
                      held: { firstName: heldNow?.firstName ?? null, lastName: heldNow?.lastName ?? null },
                    }
                  : null
              }
              errorAt={errorAt}
            />
          ) : null}

          {checkout ? (
            <PaymentSection
              toPay={checkout.toPay}
              cardNeeded={cardNeeded}
              credits={{
                credits: checkout.credits,
                storeCredit: checkout.storeCredit,
                allowed: fields.credits,
                onAllowed: (change) => set({ credits: { ...fields.credits, ...change } }),
                storeCreditOn: fields.storeCredit.on,
                storeCreditAmount: fields.storeCredit.amount,
                onStoreCredit: (on, amount) => set({ storeCredit: { on, amount } }),
                storeCreditError: errorAt('storeCredit.amount'),
              }}
              methods={{
                device,
                savedCard: checkout.savedCard ?? savedCard,
                payWith,
                onPayWith: (chosen) => set({ payWith: chosen }),
                cardName: fields.cardName,
                onCardName: (cardName) => set({ cardName }),
                cardPostcode: fields.cardPostcode,
                onCardPostcode: (cardPostcode) => set({ cardPostcode }),
                saveOptional: checkout.membershipTerms === null,
                saveCard: fields.saveCard,
                onSaveCard: (saveCard) => set({ saveCard }),
                membershipTerms: checkout.membershipTerms,
                agreedMembership: fields.agreed.membership,
                onAgreedMembership: (membership) => set({ agreed: { ...fields.agreed, membership } }),
                membershipError: errorAt('agreed.membership'),
                // W90b: Stripe's own card fields in the boxes. Stripe's words show as soon as what is typed is wrong;
                // a field left empty says so once Pay is pressed, as every other field does.
                card: {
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
                },
                unavailable,
              }}
            />
          ) : null}
          </div>

          {checkout ? (
            <ConfirmSection
              ticks={ticks}
              agreed={fields.agreed}
              onAgreed={(change) => set({ agreed: { ...fields.agreed, ...change } })}
              errors={{ terms: errorAt('agreed.terms'), safety: errorAt('agreed.safety'), eventWaiver: errorAt('agreed.eventWaiver') }}
              onOpen={(page) => {
                setInfoTab(info[page] ? page : (tabs[0]?.id ?? 'terms'))
                if (tabs.length > 0) setInfoOpen(true)
              }}
              // The page's own problems first (each a link to its field); with none, what the last press came to.
              notice={checked && problems.length > 0 ? { type: 'errors', problems } : pressNotice}
              nothingToPay={!cardNeeded}
              paying={paying}
              onPay={() => void onPay()}
              walletButton={
                walletKind && walletSheet ? (
                  // WQ128: with a wallet chosen, Pay Now's place is Stripe's own Apple Pay or Google Pay button.
                  <WalletButton
                    seam={seam}
                    wallet={walletKind}
                    sheet={walletSheet}
                    keepCard={checkout.membershipTerms !== null}
                    recurring={recurringFor(checkout.membershipTerms, membershipItem?.show.name ?? null, window.location.origin)}
                    onPress={onWalletPress}
                    onConfirm={(sheet) => void onWalletConfirm(sheet)}
                    onCancel={() => {
                      earlyToken.current = null
                    }}
                    // Stripe drew no button after all: this device hasn't the wallet, and its choice is greyed.
                    onShown={(shown) => {
                      if (shown) return
                      setNotDrawn((now) => (now.includes(walletKind) ? now : [...now, walletKind]))
                    }}
                    busy={paying}
                    busyWords={COPY.paying}
                  />
                ) : null
              }
              security={payCheck.box}
            />
          ) : (
            <p className="text-copy-12 text-text-muted-primary">{answered.failed ? SIGN_IN_COPY.fault : NOT_DRAWN.loading}</p>
          )}
        </div>
        {/* W90a3 (Wayne, 30 Nov): the summary sticks as the page scrolls, as the product page's details do (a summary
            taller than the window moves with the page until its end shows); the phone's drawer is as it was. */}
        {wide && quote ? (
          <StickyColumn place="md:col-span-8 md:col-start-15" data-checkout-summary="" className={DESKTOP_TOP}>
            <div inert={locked}>
              <OrderSummary device="desktop" items={summary.items} totals={summary.totals} codes={codes} />
            </div>
          </StickyColumn>
        ) : null}
      </Grid>
      <ProductInfoPanel open={infoOpen} tabs={tabs} tab={infoTab} onTab={setInfoTab} onClose={() => setInfoOpen(false)} label={COPY.termsLink} />
    </div>
  )
}

/** What the account holder's own fields show: the account's (signed in), or a guest's email from Contact. */
function heldShown(held: Held | null, email: string | null) {
  return held
    ? { firstName: held.firstName, lastName: held.lastName, email: held.email, dateOfBirth: held.dateOfBirth ? typedDate(held.dateOfBirth) : null }
    : { firstName: null, lastName: null, email, dateOfBirth: null }
}


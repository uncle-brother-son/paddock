'use client'

import { useLenis } from 'lenis/react'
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
import { InfoPopup, type InfoDocument } from '@/components/info/InfoPopup'
import { goToField, type CheckoutNoticeContent } from '@/components/modules/checkout/CheckoutNotice'
import type { BagQuoteInput } from '@/contracts/bag'
import { LinkButton } from '@/components/modules/checkout/parts'
import { bagItems, itemOf, journeyOf, lineItems } from '@/lib/analytics/items'
import { noteOrder } from '@/lib/analytics/purchase'
import { askDetails as askDetailsRoute, askEmailOnFile, type AskDetails, type AskEmail } from '@/lib/checkout/api'
import { KEPT_STORAGE_KEYS } from '@/lib/checkout/attempt'
import { cardFieldProblems, EMPTY_CARD } from '@/lib/checkout/card-fields'
import { fieldIdOf, problemAt, problemsOf, type NamedField, type OwnChecks, type Problem } from '@/lib/checkout/check'
import { codeKey } from '@/lib/checkout/code-key'
import { typedDate } from '@/lib/checkout/dates'
import { checkoutInput, NO_FIELDS, partyFor, type CheckoutFields, type Held, type PartyFields, type PayWith, type PersonFields } from '@/lib/checkout/form'
import { offerValue, type Offer } from '@/lib/checkout/offers'
import type { CardFieldChange, CardFieldName, PaymentSeam, WalletKind, WalletSheet } from '@/lib/checkout/payment-seam'
import { checkoutPress, orderBody, orderLines, type PaymentAsked, type PressDeps, type PressResult, type SettledAttempt } from '@/lib/checkout/place-order'
import { shownFor, type Kept } from '@/lib/checkout/refusals'
import { STRIPE_SEAM } from '@/lib/checkout/stripe'
import { summaryItems, summaryTotals, waitingSummary } from '@/lib/checkout/summary'
import { tokenAhead } from '@/lib/checkout/turnstile'
import { cardSaveOnly, recurringFor, walletFor, WALLETS, walletsOffered, wayToPay, type WalletsSaid } from '@/lib/checkout/wallet'
import { CHECKOUT_COPY as COPY, PAYMENT_WORDS as PAY } from '@/lib/checkout/words'
import { whenLine } from '@/lib/dates'
import { signIn } from '@/lib/frame/sign-in'
import { looksLikeEmail } from '@/lib/frame/newsletter'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'
import { confirmationAddress } from '@/lib/routes/checkout'
import { BAG_LIMITS, bagStore, chooseOffer, offerChosenIn, setCount, type BagItem } from '@/lib/shop/bag'
import { askBagQuote, type AskBagQuote, type BagQuote } from '@/lib/shop/bag-quote'
import { pounds } from '@/lib/shop/money'
import { noteKeepSignedIn, sendCode as sendCodeRoute, signedInLogin, verifyCode as verifyCodeRoute, type SendResult, type VerifyResult } from '@/lib/sign-in/supabase'
import { SIGN_IN_COPY } from '@/lib/sign-in/words'
import { waiverParagraphs } from '@/lib/waiver/view'

import { useCheckoutSteps } from './useCheckoutSteps'

/** How long "Code sent" stands in Resend code's place (as the sign-in popup's: 6 seconds). */
const RESENT_FOR_MS = 6000
/** A quote is asked this long after the last change while the customer types (the first is asked at once). */
const QUOTE_PAUSE_MS = 300
/** W90b2 (S3): how long Pay waits for the quote's answer to what it holds before it says the checkout can't be reached. */
const QUOTE_WAIT_MS = 10_000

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

/** No line kept (a stored attempt's answer names no field of this page). */
const NONE_KEPT: Kept = { bookings: [], events: [], products: [], giftCards: [] }

/** No event's own waiver named (before the quote answers): one list for the page's life, so nothing is read again for it. */
const NO_EVENT_WAIVERS: readonly string[] = []

/**
 * W90d5 (the W90d4 review's S1): what the Event Waiver tick's link opens. Events settings' summary (the server's, when
 * it has one), then the own waiver of each event the tick accepts, each paragraph as a guest's waiver page draws an
 * event's own waiver (components/waiver/WaiverPage.tsx), 32px apart. Figma's Event Waiver popup (1301:42398) draws its
 * title alone, no words. With neither, nothing: the link opens nothing.
 *
 * W90d6 (WQ188): each event's own waiver has the event's name over it, as the bag's line names it (the name its
 * section on this page has), one event alone included; the summary has none. Not drawn: the name is the popups'
 * sub-heading (Copy 16, as the Terms popup's 1301:42862 and components/info/InfoParts.tsx), an h3 under the popup's
 * h2 title, 16px over its words as the sub-heading is over its line. A name the bag no longer has (the quote not yet
 * asked again after a change) leaves the words without one.
 */
type EventWaiverShown = { event: string; name: string | null; text: string }
function withEventWaivers(summary: InfoDocument | null, extraWaivers: readonly EventWaiverShown[]): InfoDocument | null {
  if (extraWaivers.length === 0) return summary
  return {
    id: summary?.id ?? 'eventWaiver',
    label: summary?.label ?? COPY.eventWaiverLink,
    title: summary ? summary.title : COPY.eventWaiverLink,
    content: (
      <>
        {summary?.content}
        {extraWaivers.map((waiver) => (
          <div key={waiver.event} data-event-waiver-of={waiver.event} className="flex flex-col gap-16">
            {waiver.name ? <h3 className="text-copy-16">{waiver.name}</h3> : null}
            <div className="flex flex-col gap-32">
              {waiverParagraphs(waiver.text).map((paragraph, index) => (
                <p key={index} data-event-waiver="" className="text-copy-14 whitespace-pre-line">
                  {paragraph}
                </p>
              ))}
            </div>
          </div>
        ))}
      </>
    ),
  }
}

export type CheckoutProps = {
  offers: readonly Offer[]
  /** What each Confirm tick's link opens (W90c2: one popup each, components/info/InfoPopup.tsx); null: nothing to show, and the link opens nothing. */
  info: Record<'safety' | 'eventWaiver' | 'terms', InfoDocument | null>
  /**
   * W90d5 (the W90d4 review's S1): an event's own waiver, its Extra Waiver as its editor typed it, asked by the event's
   * Sanity id alone (app/waiver/actions.ts, the guest's waiver page's own read), for each event the quote names
   * (`eventWaivers`): the Event Waiver popup shows it after Events settings' summary. Null: none to show.
   */
  readEventWaiver: (sanityEventId: string) => Promise<{ extraWaiver: string | null }>
  /** The seams a story or a test gives its own of: the Worker's three reads, the login's token, Supabase's code, Stripe, the order routes. */
  ask?: AskBagQuote
  askDetails?: AskDetails
  askEmail?: AskEmail
  token?: () => Promise<string | null>
  auth?: CheckoutAuth
  /** W90b: Stripe in the browser (lib/checkout/stripe.ts), or a story's own. */
  stripe?: PaymentSeam
  /** W90b: what the press runs on (the order routes, the browser's storage, time), each a story's own where given. */
  orders?: Partial<PressDeps>
  /** W90b2 (S3): how long Pay waits for the quote (`QUOTE_WAIT_MS`), or a story's shorter wait. */
  quoteWaitMs?: number
  /** A story's fields as typed, Pay as pressed (the problems shown), the phone summary open or shut at first (open unless a story says: W144, Wayne), Contact's step. */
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

/** Before any answer. */
const NOT_ASKED: Answered = { asked: '', quote: null, failed: false }

/** The question itself (who asks, and what the page holds), without the count of times it was asked again (`askedNow`). */
const questionOf = (askedNow: string): string => askedNow.slice(askedNow.indexOf('|') + 1)

/** W90b2 (S4): the figures on the page as Pay is pressed (or as a wallet's sheet opens): the total, and what the card pays. */
type Figures = { total: string; toPay: string }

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
 * button in Pay Now's place, WQ128), and the Worker asked how it ended. Paid: the order's lines leave the bag and the
 * page goes to the order's confirmation. Not paid: the words above Pay (and the card's own under its fields), nothing held. Refused:
 * the Worker's words, above Pay or under the field they name (lib/checkout/refusals.ts). What this browser kept
 * unsettled (an order awaiting its payment, a press that had no answer: a reload, a closed tab, the checkout opened
 * again) is settled before anything else, and again when the sign-in changes or another tab changes it (W90b2).
 */
export function Checkout({
  offers,
  info,
  readEventWaiver,
  ask = askBagQuote,
  askDetails = askDetailsRoute,
  askEmail = askEmailOnFile,
  token = loginToken,
  auth = SUPABASE_AUTH,
  stripe: seam = STRIPE_SEAM,
  orders,
  quoteWaitMs = QUOTE_WAIT_MS,
  initial,
  checked: checkedAtFirst = false,
  summaryOpen: openAtFirst = true,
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

  // --- W90b: the press (lib/checkout/place-order.ts), one for the page. It takes a paid order's lines out of the bag,
  // and the page then goes to the order's confirmation. What it keeps is this browser's (W90b2: a reload finds it).
  const [machine] = useState(() => checkoutPress(orders))
  /** How many presses and settles are running (a press; what this browser kept being settled): Pay shows its ring while any is. */
  const [working, setWorking] = useState(0)
  const paying = working > 0
  const workStarted = useCallback(() => setWorking((now) => now + 1), [])
  const workEnded = useCallback(() => setWorking((now) => now - 1), [])
  /** The order is with the Worker or Stripe: what was sent can't be changed until it has ended. */
  const [locked, setLocked] = useState(false)
  /** The page is on its way to an order's confirmation (a bag emptied because it was paid for is not "nothing to check out"). */
  const leaving = useRef(false)
  /** What this browser kept unsettled, being settled (W89a plan 3.5): Pay and the email check wait for it. */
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
  const [answered, setAnswered] = useState<Answered>(NOT_ASKED)
  const waiting = useRef<((answer: Answered) => void)[]>([])
  /**
   * W90b2 (S3): the last answer as it came (a failed one too), and what the page asks now. A press that has waited on
   * something else (this browser's kept attempt, a guest's email) reads them here, not from the drawing it was pressed in.
   */
  const lastAnswer = useRef<Answered>(NOT_ASKED)
  const askedRef = useRef(askedNow)
  useEffect(() => {
    askedRef.current = askedNow
  }, [askedNow])
  /**
   * W90b2 (item 12; W90b noticed 1): whether any answer has come yet (until one has, a question is asked at once). Held
   * in a ref, out of the effect's list: as state it made the first answer ask the same question a second time.
   */
  const answeredOnce = useRef(false)
  /** An add whose answer may refuse it (too many people): taken back if so, and the line held at what it was. */
  const added = useRef<{ lineId: string; from: number } | null>(null)
  const [limits, setLimits] = useState<Readonly<Record<string, number>>>({})
  const knowsWho = status === 'signed_in' || status === 'signed_out' || status === 'needs_details'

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
          answeredOnce.current = true
          lastAnswer.current = answer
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
      answeredOnce.current ? QUOTE_PAUSE_MS : 0
    )
    return () => {
      window.clearTimeout(timer)
      stop.abort()
    }
  }, [read, items.length, knowsWho, asked, askedNow, signedIn, token, ask])

  const quote = answered.quote
  const checkout = quote?.checkout ?? null
  const fresh = answered.asked === askedNow && !answered.failed

  /**
   * W90b2 (S3): the quote's answer to what a press holds (`question`: the press's own `asked`). In already: that one.
   * On its way: waited for, up to `quoteWaitMs`. The last ask for it failed, so nothing would ask again: Pay asks again
   * itself and waits the same. Null: no answer in time, or none again. `changed`: the page holds something else by now
   * (a field was changed while the press waited), so no answer is this press's, and nothing is placed.
   */
  const answerFor = async (question: string): Promise<Answered | 'changed' | null> => {
    /** An answer is this press's only when it is to the question this press holds. */
    const ifMine = (answer: Answered): Answered | 'changed' => (questionOf(answer.asked) === question ? answer : 'changed')
    const last = lastAnswer.current
    if (last.asked === askedRef.current) {
      if (!last.failed) return ifMine(last)
      setTurn((now) => now + 1)
    }
    const next = await new Promise<Answered | null>((done) => {
      const timer = window.setTimeout(() => done(null), quoteWaitMs)
      waiting.current.push((answer) => {
        window.clearTimeout(timer)
        done(answer)
      })
    })
    if (next === null || next.failed) return null
    return ifMine(next)
  }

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
   * pressed, or Pay pressed; one already on file is sent the code, in place. 'go': the guest can carry on; 'code sent':
   * the email has an account, and the code is now asked for in Contact (W90d8); 'stop': anything else.
   */
  const checkEmail = async (): Promise<'go' | 'code sent' | 'stop'> => {
    const email = fieldsRef.current.email.trim()
    if (!looksLikeEmail(email)) return 'stop'
    if (checkedEmail === email.toLowerCase()) return 'go'
    if (busy) return 'stop'
    // W90b: an attempt of this tab's not yet settled keeps the guest's own new record, so their own email would read
    // as "on file" and be sent a code. It is settled first; while one is still held, the email isn't asked about.
    await settling.current
    if (leaving.current || machine.held()) return 'stop'
    setBusy('email')
    setEmailError(null)
    try {
      const turnstile = await emailCheck.token()
      if (!turnstile) {
        setEmailError(NOT_DRAWN.emailCheckFault)
        return 'stop'
      }
      const answer = await askEmail(email, turnstile)
      if (answer.kind === 'refused') {
        setEmailError(answer.message)
        return 'stop'
      }
      if (answer.kind === 'fault') {
        setEmailError(NOT_DRAWN.emailCheckFault)
        return 'stop'
      }
      if (!answer.onFile) {
        setCheckedEmail(email.toLowerCase())
        return 'go'
      }
      setBusy('send')
      return (await sendTo(email, 'email on file')) ? 'code sent' : 'stop'
    } finally {
      setBusy(null)
    }
  }

  /**
   * W90d8 (WQ191): the code an email on file was sent is owed (Contact's State=email on file): nothing is placed until
   * it is typed, and the notice above Pay lists it with the page's other problems (until W90d8 only Contact, at the
   * top of the page, said so).
   */
  const codeOwed = !signedIn && flow === 'email on file'
  /**
   * W90d8 (WQ191): a press that ends on the code owed (Pay, the wallet's button, Contact's arrow) takes the customer to
   * its first field, as the notice's link does: the page glides there and focus goes in it. Counted, so each press goes
   * once, after the drawing that shows the code's fields.
   *
   * W90d8 follow-up (Wayne, 4 Dec): the email field left (no press) only when focus fell with it (`ifLost`): Tab from
   * the guest's email lands on its ⓘ, which goes as the code takes the field's place, and focus drops to the page body.
   * Focus the customer moved to anything still on the page stays there. Looked at after that drawing, once the field
   * (and the ⓘ) have left the page.
   */
  const lenis = useLenis()
  const [codeAsked, setCodeAsked] = useState({ count: 0, ifLost: false })
  const codeGoneTo = useRef(0)
  const goToCode = (ifLost = false) => setCodeAsked((now) => ({ count: now.count + 1, ifLost }))
  useEffect(() => {
    if (codeAsked.count === codeGoneTo.current) return
    codeGoneTo.current = codeAsked.count
    const lost = document.activeElement === null || document.activeElement === document.body
    if (codeAsked.ifLost && !lost) return
    goToField(fieldIdOf('contact.code'), lenis)
  }, [codeAsked, lenis])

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
  const offerChosen = offers.find((offer) => {
    const line = items.find((item) => item.kind === 'membership' || item.kind === 'session_pass')
    return line && (line.kind === 'membership' || line.kind === 'session_pass') && offer.value === offerValue(line.kind === 'membership' ? { membershipPlan: line.membershipPlan, billing: line.billing } : { sessionPass: line.sessionPass })
  })
  const membershipItem = items.find((item): item is Extract<BagItem, { kind: 'membership' }> => item.kind === 'membership')
  // The buyer's own fields in Contact, as the Worker's quote asks them (`contact`). WQ131: a guest's name where no other
  // section asks it (`nameNeeded`). W90d3 (WQ181), W90d7 (WQ182): the buyer of a membership or pass who attends nothing
  // in the order (`dateOfBirthNeeded`): a date of birth, unless the account holds one (the Worker reads the customer's
  // own row), and a guest's name with it (`buyerOwes`: a signed-in buyer's name is the account's, which always holds
  // one). One who attends a session or an event gave both on their own place, and is not asked twice.
  const buyerDateOfBirth = checkout?.contact.dateOfBirthNeeded === true
  const buyerName = !signedIn && (checkout?.contact.nameNeeded === true || buyerDateOfBirth)
  // W90d4 (WQ178, and the lead's call of 2 Dec): which waiver ticks Confirm shows is the Worker's to say, by the rule
  // the order asks them with (the quote's `ticks`; `waiverTicks` in server/rules/orders/checkout-quote.ts): the
  // Sauna & Cold Plunge Disclaimer for a session the customer attends, or an event of theirs that asks for it (each
  // event's own switch); the Event Waiver only for an event of theirs with a waiver of its own. Until W90d4 the page
  // showed both for any session or event the customer attended. Until the quote answers, neither.
  const ticks = checkout?.ticks ?? { safety: false, eventWaiver: false }
  // W90d5 (the W90d4 review's S1): the events whose own waiver the Event Waiver tick accepts (the quote's
  // `eventWaivers`). Each one's Extra Waiver is read once for the page's life, by the event's Sanity id alone, as a
  // guest's waiver page reads it, and the tick's popup shows it after Events settings' summary: the order records the
  // event's own version, so that is what the customer is shown. Until a read answers (or with none to show) the popup
  // has what it has.
  const eventWaiverIds = checkout?.eventWaivers ?? NO_EVENT_WAIVERS
  const [extraWaivers, setExtraWaivers] = useState<Readonly<Record<string, string | null>>>({})
  const extraWaiversAsked = useRef(new Set<string>())
  useEffect(() => {
    for (const id of eventWaiverIds) {
      if (extraWaiversAsked.current.has(id)) continue
      extraWaiversAsked.current.add(id)
      void readEventWaiver(id)
        .catch(() => ({ extraWaiver: null }))
        .then((read) => setExtraWaivers((now) => ({ ...now, [id]: read.extraWaiver })))
    }
  }, [eventWaiverIds, readEventWaiver])

  // --- W90b: how the customer pays. Stripe is asked for only when a card is (the quote's `cardNeeded`): whether it can
  // be used at all, and (W90d3) each wallet's own button, which says for itself whether it is here.
  const cardNeeded = checkout?.cardNeeded ?? true
  const cardAsked = checkout?.cardNeeded === true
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
  /**
   * W90d3: what each wallet's own button has last said of itself. The buttons are made as soon as a card is asked for,
   * unseen (WalletButton), and a wallet is offered only while its own button says its wallet can be used here (W90d2,
   * WQ175: one that isn't is not drawn at all). Until W90d3 a separate, unseen element was asked instead: on Wayne's
   * iPhone it said Apple Pay was there while the button itself drew nothing, so Apple Pay was chosen with no button
   * and no Pay Now. Now the button that answers is the button that pays.
   */
  const [walletsSaid, setWalletsSaid] = useState<WalletsSaid>({})
  const wallets = walletsOffered(walletsSaid)
  const usual: PayWith = savedCard?.last4 || checkout?.savedCard?.last4 ? 'saved_card' : 'card'
  const chosen: PayWith = fields.payWith ?? usual
  /** What a wallet's sheet would be for (the figure the card pays, the Worker's): null when no wallet button can be drawn. */
  const sheetNow = checkout ? walletFor(checkout) : null
  // A wallet is the way to pay only while its own button says it is here, with a figure for its sheet.
  const payWith = wayToPay(chosen, usual, { wallets, cardAsked, sheet: sheetNow })
  const walletKind: WalletKind | null = payWith === 'apple_pay' || payWith === 'google_pay' ? payWith : null
  const typingCard = cardAsked && payWith === 'card'
  const payWithRef = useRef(payWith)
  useEffect(() => {
    payWithRef.current = payWith
  }, [payWith])
  /**
   * W90d3: the wallet the customer was paying with, whose own button says it isn't here after all (on show it drew
   * nothing, Stripe says the wallet can no longer be used, or it failed to load when it was made again). The way to
   * pay is their usual one again, and the page says so above Pay until they choose a way to pay or press Pay: never a
   * wallet chosen with nothing to press.
   */
  const [walletGone, setWalletGone] = useState<WalletKind | null>(null)
  const onWalletShown = (wallet: WalletKind, shown: boolean) => {
    setWalletsSaid((now) => (now[wallet] === shown ? now : { ...now, [wallet]: shown }))
    if (shown || payWithRef.current !== wallet) return
    // Their choice is let go, so the wallet coming back later is offered again, not chosen behind their back.
    set({ payWith: null })
    setWalletGone(wallet)
  }

  // The card's fields, as Stripe says they stand (never what is in them), and the bank's own words for a card it refused.
  const [cardState, setCardState] = useState(EMPTY_CARD)
  const [cardWords, setCardWords] = useState<string | null>(null)
  const onCardChange = useCallback((field: CardFieldName, change: CardFieldChange) => {
    setCardState((now) => ({ ...now, [field]: change }))
    setCardWords(null)
  }, [])
  // W92h: the rule is lib/checkout/card-fields.ts's, which the account's Save card asks too.
  const cardProblems = typingCard ? cardFieldProblems({ ready: stripeReady, state: cardState, name: fields.cardName, postcode: fields.cardPostcode }) : []

  // --- What stops Pay.
  const own: OwnChecks = {
    email: signedIn ? null : fields.email,
    codeOwed,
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
      ...(buyerName ? [{ path: 'buyer', firstName: fields.buyer.firstName, lastName: fields.buyer.lastName }] : []),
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

  // --- W106: the steps done, as Google Analytics is told them (./useCheckoutSteps.ts): never what was typed.
  /** An account was made on the way through: the sign-in asked for its details. */
  const [accountMade, setAccountMade] = useState(false)
  if (status === 'needs_details' && !accountMade) setAccountMade(true)
  /** The Worker's answer names what is missing; a name still blank is enough by itself. */
  const partyOwes = problems.some((problem) => /^(bookings|events)\./.test(problem.path)) || own.names.some((person) => person.path !== 'buyer' && person.firstName.trim() === '')
  const parties = [
    ...keptBookings.flatMap((index) => (bookingItems[index] ? [partyOf(bookingItems[index].lineId, bookingItems[index].people)] : [])),
    ...keptEvents.flatMap((index) => (eventItems[index] ? [partyOf(eventItems[index].lineId, eventItems[index].places)] : [])),
  ]
  const offerTaken = offerChosenIn(items) && offerChosen ? offerChosen : null
  const steps = useCheckoutSteps({
    journey: journeyOf(items.flatMap((item) => lineItems(item, null))),
    bag: quote && fresh && keptCount !== 0 ? bagItems(items, quote) : null,
    contact: signedIn ? (accountMade ? 'account_made' : 'signed_in') : flow === 'guest' && checkedEmail !== null && checkedEmail === fields.email.trim().toLowerCase() ? 'guest' : null,
    shipping: checkout?.delivery.posted && fields.address.postcode.trim() !== '' && !problems.some((problem) => problem.path.startsWith('delivery.')) ? fields.postage : null,
    guests: parties.length > 0 && !partyOwes ? parties.reduce((sum, party) => sum + party.people.length - (party.attending ? 1 : 0), 0) : null,
    offerShown: checkout?.membershipOffer.show === true && offers.length > 0,
    offerTaken: offerTaken ? itemOf(offerTaken.kind, { id: offerTaken.kind === 'pass' ? offerTaken.pass : offerTaken.plan, name: offerTaken.show.name, quantity: 1 }) : null,
    // A card typed in, once nothing of it is missing; any other way once it is picked (one already picked for them: as they pay).
    payment: cardAsked && (typingCard ? cardProblems.length === 0 : fields.payWith === payWith) ? payWith : null,
  })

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
      if (typed === '' || fields.codes.some((code) => codeKey(code) === codeKey(typed))) return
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
    if (result.kind === 'none') return
    // W90c: turned away because another tab of this browser is placing or settling an order: said, above Pay. This
    // page's own press already running says nothing (Pay is locked while it runs).
    if (result.kind === 'busy') return result.otherTab ? setPressNotice({ type: 'words', message: PAY.otherTab }) : undefined
    // Paid: the bag is emptied (the press does it), and the order's confirmation is next.
    if (result.kind === 'paid' || result.kind === 'pending') noteOrder(result.orderId)
    if (result.kind === 'paid') return toConfirmation(result.orderId, result.token)
    // Still being confirmed after 30 seconds (W89a plan L21): the confirmation's pending state asks again, and says so.
    if (result.kind === 'pending') {
      setPressNotice({ type: 'words', message: result.message })
      return toConfirmation(result.orderId, result.token)
    }
    if (result.kind === 'not_paid') {
      // W90d2 (WQ174): a card the bank refused has Stripe's own line for it (under the card's fields, when they are
      // on the page), and the notice then says only that nothing was charged. With no line of the card's own (3D
      // Secure not completed, or an attempt an earlier visit left) the Worker's words stand: "Your bank didn't confirm…".
      setPressNotice({ type: 'payment not confirmed', message: result.cardWords === null ? result.message : PAY.cardRefused })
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
    // WQ140: the email has an account after all: the code is sent, and asked for in place in Contact. W90d8 (WQ191):
    // listed above Pay, and the customer is taken to it.
    if (shown.sendCode && !signedIn) {
      setCheckedEmail(null)
      setBusy('send')
      void sendTo(fieldsRef.current.email.trim(), 'email on file')
        .then((sent) => {
          if (sent) goToCode()
        })
        .finally(() => setBusy(null))
    }
    if (shown.requote) setTurn((now) => now + 1)
  }

  // What this browser kept unsettled (an order awaiting its payment, a press that had no answer) is settled before
  // anything else (W89a plan 3.5): paid, it is the customer's order after all; not paid, it says so above Pay and
  // nothing is held. W90b2: it is the browser's, not the tab's (S7), so it is looked at when the page opens, again
  // whenever the sign-in changes (S2: a signed-in customer's can only be asked about with their login) and again when
  // another tab changes it. One at a time: the press's lock waits its turn behind another tab.
  const who = account.state.status === 'signed_in' ? `signed_in:${account.state.me.email}` : status
  /** Counts the changes another tab made to what the checkout keeps in this browser. */
  const [keptTurn, setKeptTurn] = useState(0)
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      // No key: the whole storage was cleared.
      if (event.key !== null && !KEPT_STORAGE_KEYS.includes(event.key)) return
      // Another tab's press made or settled something: a paid order's lines have left the bag this browser keeps, so
      // this page reads the bag again before anything more is pressed here.
      void bagStore.persist.rehydrate()
      setKeptTurn((now) => now + 1)
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [])
  useEffect(() => {
    if (!read || !knowsWho || !machine.held()) return
    const earlier = settling.current
    settling.current = (async () => {
      // One at a time, in turn; one that failed doesn't hold the next back.
      await earlier?.catch(() => undefined)
      workStarted()
      try {
        const settled = await machine.settleAttempt(token)
        // W106: a payment its bank didn't confirm, come back to.
        if (settled.kind === 'not_paid') steps.failed('not_confirmed')
        show(settled, NONE_KEPT)
      } finally {
        workEnded()
      }
    })()
    // `show` is this drawing's: what it does with a settled attempt needs nothing newer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, knowsWho, who, keptTurn, machine, token])

  /** Stripe's confirm for a card: the customer's saved card as the Worker put it on the payment, or the card typed in. */
  const confirmCard = (payment: PaymentAsked) =>
    payment.savedCard ? seam.confirmSavedCard(payment) : seam.confirmCard(payment, { name: fieldsRef.current.cardName.trim(), postcode: fieldsRef.current.cardPostcode.trim() })

  /**
   * The press: the page's own checks, then the order (lib/checkout/place-order.ts). Null: the page stopped it, and
   * nothing was sent. `shown`: the figures on the page as Pay was pressed (or as the wallet's sheet was opened), which
   * must still be the Worker's (W90b2, S4: the customer agreed to those, so no order is placed for any others).
   */
  const sendPress = async (confirm: (payment: PaymentAsked) => ReturnType<PaymentSeam['confirmCard']>, turnstileToken: () => Promise<string | null>, shown: Figures): Promise<PressResult | null> => {
    // Nothing can be charged for the order the Worker is still holding, and nothing new is sent until it has let go.
    const waiting = machine.waiting()
    if (waiting !== null) {
      setPressNotice({ type: 'words', message: waiting })
      return null
    }
    // What this browser kept first: until an order is undone it holds its spaces and, for a guest, their record.
    const before = await machine.settleAttempt(token)
    if (before.kind !== 'none' && before.kind !== 'not_paid') {
      show(before, NONE_KEPT)
      return before
    }
    if (!signedIn) {
      // W90d8 (WQ191): the code already sent is owed: the customer is taken to it, and nothing is asked or sent again
      // (until now the press asked about the email once more and sent another code, emptying what was typed of it).
      if (codeOwed) {
        goToCode()
        return null
      }
      const email = await checkEmail()
      if (email === 'code sent') goToCode()
      if (email !== 'go') return null
    }
    // W90b2 (S3): the answer to what this press holds, asked again here if the last ask failed, and never waited for
    // without end. With none, the page says so and the press ends.
    const answer = await answerFor(asked)
    // The page holds something else by now: nothing is placed for what it no longer shows (Pay is pressed again).
    if (answer === 'changed') return null
    const now = answer?.quote?.checkout
    if (!answer?.quote || !now) {
      setPressNotice({ type: 'words', message: PAY.noAnswer })
      return null
    }
    // The problems as the answer to what the page holds now says (the fields typed meanwhile included).
    if (problemsOf(now.fields, own, COPY.own).length > 0) return null
    if (answer.quote.totals.total !== shown.total || now.toPay !== shown.toPay) {
      // W90b2 (S4): the page (or the wallet's sheet) showed other figures than are true now: nothing is placed, and
      // the new total is shown.
      setPressNotice({ type: 'total changed', total: pounds(now.toPay) })
      return null
    }
    // No order is placed that couldn't then be paid: Stripe must be there before a card is asked for.
    if (now.cardNeeded && !(await seam.ready())) {
      steps.failed('card_unavailable')
      setPressNotice({ type: 'words', message: PAY.cardUnavailable })
      return null
    }
    const kept: Kept = { bookings: keptOf(answer.quote.bookings), events: keptOf(answer.quote.events), products: keptOf(answer.quote.products), giftCards: keptOf(answer.quote.giftCards) }
    const keptLines = { keptBookings: kept.bookings, keptEvents: kept.events, keptProducts: kept.products, keptGiftCards: kept.giftCards }
    const body = orderBody({ input, fields: fieldsRef.current, signedIn, confirmed: { amountDue: answer.quote.totals.total, toPay: now.toPay }, ...keptLines, payWith })
    // W90b2 (S7): the bag is the browser's, and this press may have waited its turn behind another tab's (whose order,
    // once paid, took its lines out of the bag). The bag as this browser keeps it now: if it is no longer the bag this
    // press holds, nothing is placed for it. The page draws the bag as it is, and Pay is pressed again.
    await bagStore.persist.rehydrate()
    if (JSON.stringify(bagStore.getState().items) !== JSON.stringify(items)) return null
    setLocked(true)
    steps.pressed(now.cardNeeded ? payWith : null)
    try {
      // W90b2 (item 15): the bag lines this order holds go with the press: paid, those leave the bag and no others.
      const result = await machine.placeOrder({ signedIn, body, lines: orderLines({ input, items, ...keptLines }), turnstileToken, loginToken: token, confirm })
      const failed = failedReason(result)
      if (failed) steps.failed(failed)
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
    setWalletGone(null)
    setRefused([])
    setCardWords(null)
  }

  /** The figures the page shows now (the last good answer's): what the customer sees as they press. */
  const figuresShown: Figures | null = quote && checkout ? { total: quote.totals.total, toPay: checkout.toPay } : null

  const onPay = async () => {
    // With a wallet chosen and a card asked for, the wallet's own button is the only way to pay (WQ128).
    if (paying || figuresShown === null || (walletKind !== null && cardNeeded)) return
    startPress()
    workStarted()
    try {
      await sendPress(confirmCard, payCheck.token, figuresShown)
    } finally {
      workEnded()
    }
  }

  // --- The wallet's own button (WQ128). Its press is answered at once (Stripe allows a second): the page's problems
  // as they stand, as Pay Now checks them; the checks that take an answer (a guest's email, the quote) run once the
  // customer has agreed in the sheet, before any order is placed.
  /** The figures the wallet's sheet was opened with. */
  const sheetShown = useRef<Figures | null>(null)
  /** Turnstile's token, asked for as the sheet opens so it is there when the customer has agreed (lib/checkout/turnstile.ts). */
  const earlyToken = useRef<(() => Promise<string | null>) | null>(null)
  const onWalletPress = (): boolean => {
    if (paying) return false
    startPress()
    // W90d8 (WQ191): the code owed is one of the problems; the press takes the customer to it, as Pay does.
    if (codeOwed) goToCode()
    if (!checkout || figuresShown === null || problems.length > 0) return false
    sheetShown.current = figuresShown
    earlyToken.current = tokenAhead(payCheck.token)
    return true
  }
  const onWalletConfirm = async (sheet: WalletSheet) => {
    const shown = sheetShown.current
    if (paying || shown === null) return sheet.failed()
    workStarted()
    let reached = false
    try {
      const submitted = await sheet.submit()
      if (!submitted.ok) {
        steps.failed('wallet_failed')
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
        shown
      )
    } finally {
      // Nothing was given to Stripe to confirm (the page or the Worker stopped it): the sheet closes as not paid.
      if (!reached) sheet.failed()
      workEnded()
    }
  }

  // --- The popup the ticks' links open (WQ94). W90c2 (WQ156): one document each, as Figma draws them (no tabs). W90d5
  // (S1): the Event Waiver's is Events settings' summary, then the own waiver of each event the tick accepts. W90d6
  // (WQ188): each under the event's name, as its line in the bag has it.
  const opens: Record<'safety' | 'eventWaiver' | 'terms', InfoDocument | null> = {
    ...info,
    eventWaiver: withEventWaivers(
      info.eventWaiver,
      eventWaiverIds.flatMap((id) => {
        const text = extraWaivers[id]
        return text ? [{ event: id, name: eventItems.find((item) => item.event === id)?.show.name ?? null, text }] : []
      })
    ),
  }
  const documents = (['safety', 'eventWaiver', 'terms'] as const).flatMap((key) => {
    const document = opens[key]
    return document ? [document] : []
  })
  const [infoOpen, setInfoOpen] = useState<string | null>(null)

  const [summaryOpen, setSummaryOpen] = useState(openAtFirst)
  /** W90b2: "Try again" is asking who is signed in once more. */
  const [askingWho, setAskingWho] = useState(false)

  if (!read || items.length === 0) return <div data-theme="dark" className="flex-1 bg-surface-primary" />
  // W90b2 (the W90b review's noticed 1): the Worker couldn't say who is signed in, so nothing can be priced for them
  // yet. Not a blank page: the page's fault words, and a press that asks again. Once it knows, what this browser kept
  // is settled as on any visit.
  if (status === 'unknown') {
    return (
      <div data-theme="dark" data-checkout="" className="flex-1 bg-surface-primary">
        <h1 className="sr-only">{COPY.pageTitle}</h1>
        <Grid className={`items-start pb-120 ${wide ? '' : 'pt-[57px]'}`}>
          <div className={`col-span-6 flex flex-col items-start gap-16 md:col-span-11 md:col-start-3 ${wide ? DESKTOP_TOP : 'pt-32'}`}>
            <p className="text-copy-12 text-text-muted-primary">{SIGN_IN_COPY.fault}</p>
            <LinkButton
              disabled={askingWho}
              onClick={() => {
                if (askingWho) return
                setAskingWho(true)
                void account.check().finally(() => setAskingWho(false))
              }}
            >
              {COPY.tryAgain}
            </LinkButton>
          </div>
        </Grid>
      </div>
    )
  }
  if (!knowsWho) return <div data-theme="dark" className="flex-1 bg-surface-primary" />

  // W144b (WQ536): until the first quote answers, the phone's summary is drawn from the bag, its figures empty, so the
  // form under it doesn't move when they arrive.
  const summary = quote
    ? { items: summaryItems(items, quote), totals: summaryTotals(quote) }
    : waitingSummary(items, { membership: me?.sections.includes('membership') ?? false, passes: me?.sections.includes('passes') ?? false })
  const addressTyped = fields.address.line1.trim() !== '' && fields.address.city.trim() !== '' && fields.address.postcode.trim() !== ''

  return (
    <div data-theme="dark" data-checkout="" className="flex-1 bg-surface-primary">
      <h1 className="sr-only">{COPY.pageTitle}</h1>
      {/* The header lies over the top of the page (fixed, see-through): its own height first, 57px on a phone (16px
          round the 25px Bag) and 73 from 768px (24px round it), as Figma's checkout frames draw it. */}
      {!wide ? (
        <div className="pt-[57px]" inert={locked}>
          <OrderSummary device="mobile" items={summary.items} totals={summary.totals} codes={codes} open={summaryOpen} onToggle={() => setSummaryOpen((open) => !open)} />
        </div>
      ) : null}
      {/* From 768px the room under the header is each column's own (W90a3), so the summary keeps it as it sticks. */}
      <Grid className={`items-start pb-120 ${wide ? '' : 'pt-32'}`}>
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
            onEmailDone={(pressed) =>
              void checkEmail().then((email) => {
                // W90d8: the arrow (or Enter) asked; the field it was in has gone, so focus goes to the code's first field.
                // The field left (no press): only if focus fell to the page body with it (the follow-up, Wayne 4 Dec).
                if (email === 'code sent') goToCode(!pressed)
              })
            }
            emailNews={fields.emailNews}
            onEmailNews={(emailNews) => set({ emailNews })}
            buyer={
              buyerName || buyerDateOfBirth
                ? {
                    name: buyerName,
                    dateOfBirth: buyerDateOfBirth,
                    person: { firstName: fields.buyer.firstName, lastName: fields.buyer.lastName, dateOfBirth: fields.buyer.dateOfBirth },
                    onPerson: (change) => set({ buyer: { ...fields.buyer, ...change } }),
                    errors: { firstName: errorAt('buyer.firstName'), lastName: errorAt('buyer.lastName'), dateOfBirth: errorAt('buyer.dateOfBirth') },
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
                onPayWith: (chosen) => {
                  set({ payWith: chosen })
                  setWalletGone(null)
                },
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
                wallets,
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
                // A document Sanity doesn't hold (or couldn't be read) has no popup to open.
                const document = opens[page]
                if (document) setInfoOpen(document.id)
              }}
              // The page's own problems first (each a link to its field); with none, what the last press came to; with
              // neither, that the wallet they were paying with has gone (W90d3).
              notice={checked && problems.length > 0 ? { type: 'errors', problems } : (pressNotice ?? (walletGone ? { type: 'words', message: PAY.walletGone(walletGone === 'apple_pay' ? COPY.applePay : COPY.googlePay) } : null))}
              nothingToPay={!cardNeeded}
              joining={cardSaveOnly(checkout)}
              paying={paying}
              onPay={() => void onPay()}
              // WQ128: with a wallet chosen, Pay Now's place is Stripe's own Apple Pay or Google Pay button. W90d3: both
              // wallets' buttons are made once a card is asked for, each unseen until it is the way to pay, and each
              // says for itself whether it is here (the only thing a wallet is offered on).
              wallets={
                cardAsked && sheetNow
                  ? WALLETS.map((wallet) => (
                      <WalletButton
                        key={wallet}
                        seam={seam}
                        wallet={wallet}
                        chosen={walletKind === wallet}
                        sheet={sheetNow}
                        keepCard={checkout.membershipTerms !== null}
                        recurring={recurringFor(checkout.membershipTerms, membershipItem?.show.name ?? null, window.location.origin)}
                        onPress={onWalletPress}
                        onConfirm={(sheet) => void onWalletConfirm(sheet)}
                        onCancel={() => {
                          earlyToken.current = null
                        }}
                        onShown={(shown) => onWalletShown(wallet, shown)}
                        busy={paying}
                        busyWords={COPY.paying}
                      />
                    ))
                  : null
              }
              walletChosen={walletKind !== null && cardAsked && sheetNow !== null}
              security={payCheck.box}
            />
          ) : (
            <p className="text-copy-12 text-text-muted-primary">{answered.failed ? COPY.cannotOpen : NOT_DRAWN.loading}</p>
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
      <InfoPopup documents={documents} open={infoOpen} onClose={() => setInfoOpen(null)} />
    </div>
  )
}

/** W106: why a press came to nothing, as a code for Google Analytics; null for one that didn't fail. */
function failedReason(result: PressResult): string | null {
  if (result.kind === 'not_paid') return result.cardWords === null ? 'not_confirmed' : 'card_refused'
  if (result.kind === 'refused') return result.refusal.reason ?? 'refused'
  return result.kind === 'no_answer' ? 'no_answer' : null
}

/** What the account holder's own fields show: the account's (signed in), or a guest's email from Contact. */
function heldShown(held: Held | null, email: string | null) {
  return held
    ? { firstName: held.firstName, lastName: held.lastName, email: held.email, dateOfBirth: held.dateOfBirth ? typedDate(held.dateOfBirth) : null }
    : { firstName: null, lastName: null, email, dateOfBirth: null }
}


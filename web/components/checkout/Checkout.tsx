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
import { ProductInfoPanel, type InfoTab } from '@/components/modules/shop/ProductInfoPanel'
import { BIG_PRIMARY_BUTTON, ButtonLabel } from '@/components/ui/buttons/Button'
import type { BagQuoteInput } from '@/contracts/bag'
import { askDetails as askDetailsRoute, askEmailOnFile, type AskDetails, type AskEmail } from '@/lib/checkout/api'
import { problemAt, problemsOf, type OwnChecks, type Problem } from '@/lib/checkout/check'
import { typedDate } from '@/lib/checkout/dates'
import { checkoutInput, NO_FIELDS, partyFor, type CheckoutFields, type Held, type PartyFields, type PayWith, type PersonFields } from '@/lib/checkout/form'
import { offerValue, type Offer } from '@/lib/checkout/offers'
import { orderBody, placeOrder as placeOrderSeam, type PlaceOrder } from '@/lib/checkout/place-order'
import { summaryItems, summaryTotals } from '@/lib/checkout/summary'
import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'
import { whenLine } from '@/lib/dates'
import { signIn } from '@/lib/frame/sign-in'
import { looksLikeEmail } from '@/lib/frame/newsletter'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'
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

export type CheckoutProps = {
  offers: readonly Offer[]
  info: Record<'safety' | 'eventWaiver' | 'terms', InfoTab | null>
  /** The seams a story or a test gives its own of: the Worker's three reads, the login's token, Supabase's code, Pay. */
  ask?: AskBagQuote
  askDetails?: AskDetails
  askEmail?: AskEmail
  token?: () => Promise<string | null>
  auth?: CheckoutAuth
  place?: PlaceOrder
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
 * halves of a name, the ticks), listed in CheckoutNotice with a link to each and shown under each field (backend log
 * 17). A guest's email is checked first (WQ140): one on file is sent the code, in place in Contact. Then `placeOrder`,
 * W90b's seam, which does nothing yet.
 */
export function Checkout({
  offers,
  info,
  ask = askBagQuote,
  askDetails = askDetailsRoute,
  askEmail = askEmailOnFile,
  token = loginToken,
  auth = SUPABASE_AUTH,
  place = placeOrderSeam,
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
          const answer: Answered = { asked, quote, failed: quote === null }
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
  }, [read, items.length, knowsWho, asked, signedIn, token, ask, firstAsked])

  const quote = answered.quote
  const checkout = quote?.checkout ?? null
  const fresh = answered.asked === asked && !answered.failed
  /** The answer to what the page holds now: at once when it is in, else when it comes. */
  const freshAnswer = useCallback((): Promise<Answered> => (fresh ? Promise.resolve(answered) : new Promise((done) => waiting.current.push(done))), [fresh, answered])

  // --- Nothing to check out: home (docs/url-map.md), with the bag open when it holds lines the checkout can't keep.
  const keptCount = quote ? [...quote.bookings, ...quote.events, ...quote.products, ...quote.giftCards, ...(quote.membership ? [quote.membership] : []), ...(quote.sessionPass ? [quote.sessionPass] : [])].filter((line) => !line.leftOut).length : null
  const nothingKept = fresh && keptCount === 0
  useEffect(() => {
    if (!read) return
    if (items.length === 0) router.replace('/', { transitionTypes: PAGE_TRANSITION_TYPES })
    else if (nothingKept) {
      router.replace('/', { transitionTypes: PAGE_TRANSITION_TYPES })
      panels.open('bag')
    }
  }, [read, items.length, nothingKept, router, panels])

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
  const payWith: PayWith = fields.payWith ?? (savedCard?.last4 || checkout?.savedCard?.last4 ? 'saved_card' : 'card')
  const ticks = { safety: attendingSomewhere, eventWaiver: attendingEvent }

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
  }
  const problems: Problem[] = checkout ? problemsOf(checkout.fields, own, COPY.own) : []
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

  // --- Pay.
  const [paying, setPaying] = useState(false)
  const onPay = async () => {
    if (paying) return
    setChecked(true)
    setPaying(true)
    try {
      if (!signedIn && !(await checkEmail())) return
      const answer = await freshAnswer()
      const now = answer.quote?.checkout
      // The problems as the answer to what the page holds now says (the fields typed meanwhile included).
      if (!answer.quote || !now || problemsOf(now.fields, own, COPY.own).length > 0) return
      const body = orderBody({
        input,
        fields: fieldsRef.current,
        signedIn,
        confirmed: { amountDue: answer.quote.totals.total, toPay: now.toPay },
        keptBookings: keptOf(answer.quote.bookings),
        keptEvents: keptOf(answer.quote.events),
        keptProducts: keptOf(answer.quote.products),
        keptGiftCards: keptOf(answer.quote.giftCards),
        payWith,
      })
      await place({ signedIn, body, turnstileToken: payCheck.token })
    } finally {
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
  const wallet = payWith === 'apple_pay' ? COPY.applePay : payWith === 'google_pay' ? COPY.googlePay : null
  const cardNeeded = checkout?.cardNeeded ?? true
  const addressTyped = fields.address.line1.trim() !== '' && fields.address.city.trim() !== '' && fields.address.postcode.trim() !== ''

  return (
    <div data-theme="dark" data-checkout="" className="flex-1 bg-surface-primary">
      <h1 className="sr-only">{COPY.pageTitle}</h1>
      {/* The header lies over the top of the page (fixed, see-through): its own height first, 57px on a phone (16px
          round the 25px Bag) and 73 from 768px (24px round it), as Figma's checkout frames draw it. */}
      {!wide && quote ? (
        <div className="pt-[57px]">
          <OrderSummary device="mobile" items={summary.items} totals={summary.totals} codes={codes} open={summaryOpen} onToggle={() => setSummaryOpen((open) => !open)} />
        </div>
      ) : null}
      {/* From 768px the room under the header is each column's own (W90a3), so the summary keeps it as it sticks. */}
      <Grid className={`items-start pb-120 ${wide ? '' : quote ? 'pt-32' : 'pt-[57px]'}`}>
        <div className={`col-span-6 flex flex-col gap-64 md:col-span-11 md:col-start-3 ${wide ? DESKTOP_TOP : ''}`}>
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
              }}
            />
          ) : null}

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
              notice={checked && problems.length > 0 ? { type: 'errors', problems } : null}
              nothingToPay={!cardNeeded}
              paying={paying}
              onPay={() => void onPay()}
              walletButton={
                wallet && cardNeeded ? (
                  // WQ128: Stripe's own wallet button goes here (W90b); until then a stand-in of Pay Now's size.
                  <button type="button" data-wallet-button={payWith} onClick={() => void onPay()} className={BIG_PRIMARY_BUTTON}>
                    <ButtonLabel>{COPY.walletButtonStandIn(wallet)}</ButtonLabel>
                  </button>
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
            <OrderSummary device="desktop" items={summary.items} totals={summary.totals} codes={codes} />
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


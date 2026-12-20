'use client'

import { useEffect, useRef, useState } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { useAccount } from '@/components/frame/useAccount'
import { Overlay } from '@/components/ui/media/Overlay'
import { usePopup } from '@/components/ui/usePopup'
import { useTurnstile } from '@/components/modules/checkout/useTurnstile'
import { track } from '@/lib/analytics/ga'
import { bookingItems, withValue } from '@/lib/analytics/items'
import { noteOrder } from '@/lib/analytics/purchase'
import { BOOK_READS, type BookingDays, type BookReads, type PrivateSession, type PublicSession } from '@/lib/book/api'
import { bookingSummary, chosenSession, dayName, daysBetween, londonToday, monthOf, peopleOn, sessionPicture, sessionTime, type BookAddOn, type BookView, type ChosenSession, type SessionPictures } from '@/lib/book/book'
import { BOOK_NOW_WORDS, bookNowWay, confirmationAddress, placeBookNow, type BookNowDeps } from '@/lib/book/book-now'
import type { CustomerOrderInput } from '@/contracts/website-order'
import { londonDay } from '@/lib/dates'
import { newPressKey } from '@/lib/press-key'
import { addBookingForCheckout, addToBag, bagPicture, CHECKOUT_PAGE, replaceBooking, type BagShow, type BookedSession, type BookingLine } from '@/lib/shop/bag'
import { askBagQuote } from '@/lib/shop/bag-quote'
import { signedInLogin } from '@/lib/sign-in/supabase'

import { BookAddOns } from './BookAddOns'
import { BookSessions } from './BookSessions'
import { PANEL_BELOW, PANEL_INSET, STEP_ROW } from './columns'
import { useDaySessions } from './useDaySessions'

/**
 * W87: a booking line of the bag the panel is opened for, from the bag's "Edit add-ons" (`start: 'add-ons'`) or
 * "Choose another time" (`start: 'sessions'`, on the line's day). What the panel then saves goes back to that line.
 */
export type BookEdit = { lineId: string; start: 'add-ons' | 'sessions'; line: BookingLine; session: BookedSession }

/** W87: what the panel tells the frame. */
type BookOutcomes = {
  /** A session was added to the bag (WQ124: the frame opens the bag once the panel has gone). */
  onAdded?: () => void
  /** A bag line opened for was saved back to the bag. */
  onSaved?: () => void
  /** Day=in bag's "View your bag". */
  onViewBag?: () => void
  /**
   * W90a2 (WQ149): Book now's way on: the panel closes and the page goes to `address` (the checkout, with the session
   * added to the bag; or the confirmation of the order Book now placed at once).
   */
  onLeave?: (address: string) => void
}

/** W90a2 (WQ149): the site's own Book now: the login's token, the customer's checkout quote and order routes. */
const BOOK_NOW: BookNowDeps = { token: async () => (await signedInLogin())?.token ?? null, ask: askBagQuote, place: placeBookNow }

/** A Book now press that got no answer: sent again as it was, under the same key, so it can only ever be one order. */
type KeptPress = { key: string; body: CustomerOrderInput; token: string; line: string }

type BookFlowProps = BookOutcomes & {
  addOns: readonly BookAddOn[]
  sessionPictures: SessionPictures
  reads: BookReads
  bookNow: BookNowDeps
  today: string
  /** W132: the view it opens on; a booking being changed has its own. */
  startView: BookView
  editing: BookEdit | null
  /** The London days with a session in the bag already (WQ116): such a day shows Day=in bag. */
  daysInBag: ReadonlySet<string>
}

/** The quantities of the add-ons on a booking line, by add-on. */
const quantitiesOf = (line: BookingLine | undefined): Record<string, number> => Object.fromEntries((line?.addOns ?? []).map((one) => [one.addOn, one.quantity]))

/**
 * What the panel holds while it is open, from the first day with a session to book (WQ65) to "Your booking". It is
 * made afresh each time the panel opens, so a visitor always starts from what can be booked now: spaces are never
 * held, and the day's sessions are read again whenever the step is come back to. W87: opened for a bag line, it starts
 * on that line's day, with its people and add-ons, and at its add-ons step once the session's price is asked again.
 */
function BookFlow({ addOns, sessionPictures, reads, bookNow, today, startView, editing, daysInBag, onAdded, onSaved, onViewBag, onLeave }: BookFlowProps) {
  // The line it was opened for, as it was then: the panel works on its own copy until it saves.
  const [edit] = useState(editing)
  const editDay = edit ? londonDay(edit.session.session.startsAt) : null
  const [step, setStep] = useState<'sessions' | 'add-ons'>('sessions')
  const [view, setView] = useState<BookView>(edit?.session.view ?? startView)
  const [minutes, setMinutes] = useState<number | null>(null)
  const [month, setMonth] = useState(monthOf(editDay ?? today))
  // This month's answer: the first day with a session to book, and the last day sessions are made for. Null: not read
  // yet, or it could not be read. W78b (WQ78): which days have a session is no longer asked month by month, since
  // every day from today on can be chosen and a day with none says so itself.
  const [opening, setOpening] = useState<BookingDays | null>(null)
  const [day, setDay] = useState<string | null>(editDay)
  const [people, setPeople] = useState<Readonly<Record<string, number>>>(edit ? { [edit.line.session]: edit.line.people } : {})
  const [asking, setAsking] = useState<string | null>(null)
  // W111 (WQ364): nobody is chosen until the visitor chooses, but a booking being changed starts at its own number,
  // whichever session it is moved to. `prompted` is the session whose Book was pressed with nobody chosen.
  const startPeople = edit?.line.people ?? 0
  const [prompted, setPrompted] = useState<string | null>(null)
  const [chosen, setChosen] = useState<ChosenSession | null>(null)
  const [quantities, setQuantities] = useState<Readonly<Record<string, number>>>(quantitiesOf(edit?.line))

  const content = useRef<HTMLDivElement>(null)
  const summaryHeading = useRef<HTMLHeadingElement>(null)
  // The session whose Book led to the add-ons step: Change goes back to it.
  const cameFrom = useRef<string | null>(edit?.line.session ?? null)
  const stepShown = useRef(step)

  // This month first: its answer says which day the panel opens on (the first with a session to book, in any month).
  // Opened for a bag line, it is on that line's day already.
  const thisMonth = monthOf(today)
  useEffect(() => {
    const stop = new AbortController()
    void reads.days(thisMonth, stop.signal).then((answer) => {
      if (stop.signal.aborted) return
      setOpening(answer)
      if (editDay) return
      // With nothing to book on any day, it opens on today, which says so.
      const first = answer?.firstDay ?? today
      setDay(first)
      setMonth(monthOf(first))
    })
    return () => stop.abort()
  }, [reads, thisMonth, today, editDay])

  // W87: "Edit add-ons": the session's price for its people is asked again (spaces are never held), and the panel goes
  // to its add-ons step. If it can't be booked as it is now, the panel stays on its day, which shows why.
  useEffect(() => {
    if (!edit || edit.start !== 'add-ons') return
    const stop = new AbortController()
    const { session, view: kind, group } = edit.session
    void reads.quote(session.id, edit.line.people, stop.signal).then((quote) => {
      if (stop.signal.aborted || !quote || quote.reason !== null || quote.total === null) return
      setChosen({ view: kind, session, people: edit.line.people, group, total: quote.total })
      setStep('add-ons')
    })
    return () => stop.abort()
  }, [edit, reads])

  // The day's sessions, each time a day is chosen, and again when Book is refused and on Change (`again`).
  const { sessions, mostPeople, again } = useDaySessions(reads, day)

  // On a change of step focus goes to the step's start: "Your booking", or back to the session that was booked.
  useEffect(() => {
    if (stepShown.current === step) return
    stepShown.current = step
    if (step === 'add-ons') summaryHeading.current?.focus()
    else (content.current?.querySelector<HTMLElement>(`[data-session="${cameFrom.current ?? ''}"] button[aria-label^="Book"]`) ?? content.current?.querySelector<HTMLElement>('[data-day][tabindex="0"]'))?.focus()
  }, [step])

  // W106: what Google Analytics is told of the visitor's choices here: never who they are.
  const journey = view === 'private' ? 'private_hire' : 'session'
  const addedItems = () => (chosen ? bookingItems(chosen, addOns.flatMap(({ id, name, price }) => ((quantities[id] ?? 0) > 0 ? [{ id, name, price, quantity: quantities[id] ?? 0 }] : []))) : [])
  const trackAdded = () => {
    const items = addedItems()
    if (!chosen) return
    track('book_party_set', { party_size: chosen.people, add_ons: Object.values(quantities).reduce((sum, count) => sum + count, 0), journey: chosen.view === 'private' ? 'private_hire' : 'session' })
    track('add_to_cart', withValue(items))
  }

  // How far the calendar goes: the month of the last day sessions are made for (W77a's `lastDay`).
  const lastDay = opening ? opening.lastDay : null
  const lastMonth = lastDay && monthOf(lastDay) > thisMonth ? monthOf(lastDay) : thisMonth

  const book = (session: PublicSession | PrivateSession) => {
    if (asking) return
    const count = peopleOn(people, session, startPeople)
    // Nobody chosen: no price is asked and nothing is booked; the row asks for the number.
    if (count === 0) return setPrompted(session.id)
    setAsking(session.id)
    void reads.quote(session.id, count).then((quote) => {
      setAsking(null)
      const booked = quote ? chosenSession(view, session, count, quote) : null
      if (booked) {
        cameFrom.current = session.id
        setChosen(booked)
        track('book_session_chosen', { view, session_name: session.service, session_time: sessionTime(session.startsAt), minutes: session.minutes, band: session.band, journey })
        setStep('add-ons')
        return
      }
      // It can't be booked for that many now (full, closed, or fewer spaces): the day is read again and shows why.
      again()
    })
  }

  // What the bag is given: the session, the people and the add-ons chosen, never a price.
  const line = (): BookingLine | null =>
    chosen
      ? {
          session: chosen.session.id,
          people: chosen.people,
          addOns: addOns.flatMap((addOn) => ((quantities[addOn.id] ?? 0) > 0 ? [{ addOn: addOn.id, quantity: quantities[addOn.id] ?? 0 }] : [])),
        }
      : null

  // W87: and what the bag shows for it (the Worker's quote answers with ids): the session's name, when, and the session
  // as chosen, so the bag's "Edit add-ons" comes back to it. Opened for a bag line, it goes back to that line.
  // W90d4 (WQ183): and its session type's picture, when Sanity has one (the frame read them: `sessionPictures`), so
  // the line's box in the bag and in the checkout's summary shows it; none is the plain box, as before.
  const showOf = (session: ChosenSession): BagShow => ({
    name: session.session.service,
    detail: null,
    picture: bagPicture(sessionPicture(session, sessionPictures)),
    startsAt: session.session.startsAt,
    session: { view: session.view, session: session.session, group: session.group },
  })
  const toBag = () => {
    const booking = line()
    if (!booking || !chosen) return
    const show = showOf(chosen)
    if (edit) {
      if (replaceBooking(edit.lineId, booking, show)) onSaved?.()
      return
    }
    if (!addToBag(booking, show)) return
    trackAdded()
    onAdded?.()
  }

  // W90a2 (WQ149): Book now. The session goes into the bag and the page to the checkout, unless the Worker says this
  // booking can be placed at once (bookNowWay): then it is placed, and the page goes to its confirmation. A refusal
  // (it no longer can) is the checkout too, which shows why; no answer keeps the press to send again as it was.
  const turnstile = useTurnstile('pay')
  const signedIn = useAccount().state.status === 'signed_in'
  const [booking, setBooking] = useState(false)
  const [bookNowProblem, setBookNowProblem] = useState<string | null>(null)
  const kept = useRef<KeptPress | null>(null)
  const toCheckout = (booked: BookingLine, show: BagShow) => {
    // Opened for a bag line, the line is saved back; otherwise added as Add to bag adds it, opening nothing.
    const saved = edit ? replaceBooking(edit.lineId, booked, show) : addBookingForCheckout(booked, show)
    if (saved && !edit) trackAdded()
    if (saved) onLeave?.(CHECKOUT_PAGE)
  }
  const bookNowPress = async () => {
    const booked = line()
    if (!booked || !chosen || booking) return
    const show = showOf(chosen)
    // A bag line being changed goes back to the bag and on to the checkout.
    if (edit) return toCheckout(booked, show)
    setBooking(true)
    setBookNowProblem(null)
    try {
      const asked = JSON.stringify(booked)
      // A press with no answer is sent again only for the same booking; a changed one is asked afresh.
      let press = kept.current?.line === asked ? kept.current : null
      if (!press) {
        const token = await bookNow.token()
        const way = await bookNowWay(booked, token, bookNow.ask)
        if (way.kind === 'checkout' || !token) return toCheckout(booked, show)
        press = { key: newPressKey(), body: way.body, token, line: asked }
      }
      const answer = await bookNow.place(press.body, press.key, press.token, await turnstile.token())
      if (answer.kind === 'no_answer') {
        kept.current = press
        setBookNowProblem(BOOK_NOW_WORDS.noAnswer)
        return
      }
      kept.current = null
      if (answer.kind === 'booked') {
        trackAdded()
        noteOrder(answer.orderId)
        onLeave?.(confirmationAddress(answer.orderId))
      } else toCheckout(booked, show)
    } finally {
      setBooking(false)
    }
  }

  return (
    // From 768px one row as tall as the panel, its parts on the panel's own 24 columns wherever those are wide enough
    // for them (W78b, WQ78: components/modules/booking/columns.ts), each scrolling by itself; on a phone one column, 32px between
    // its parts, that scrolls as a whole.
    <div ref={content} data-book-step={step} data-lenis-prevent="" className={`page-grid min-h-0 flex-1 content-start gap-y-32 overflow-y-auto pb-32 ${STEP_ROW}`}>
      {step === 'add-ons' && chosen ? (
        <BookAddOns
          addOns={addOns}
          quantities={quantities}
          onQuantity={(addOn, quantity) => setQuantities((now) => ({ ...now, [addOn]: quantity }))}
          summary={bookingSummary(chosen, addOns, quantities)}
          onChange={() => {
            // Back to the sessions with the day and the people kept; the day is read again, since spaces are never held.
            again()
            setStep('sessions')
          }}
          onAddToBag={toBag}
          onBookNow={() => void bookNowPress()}
          bookNowBusy={booking}
          bookNowProblem={bookNowProblem}
          summaryHeading={summaryHeading}
        />
      ) : (
        <BookSessions
          today={today}
          month={month}
          firstMonth={thisMonth}
          lastMonth={lastMonth}
          onMonth={setMonth}
          day={day}
          onDay={(next) => {
            setDay(next)
            setPrompted(null)
            track('book_day_chosen', { weekday: dayName(next).split(' ')[0] ?? '', days_ahead: daysBetween(today, next), journey })
          }}
          view={view}
          onView={(next) => {
            setView(next)
            setPrompted(null)
            track('book_view_chosen', { view: next, journey: next === 'private' ? 'private_hire' : 'session' })
          }}
          minutes={minutes}
          onMinutes={setMinutes}
          sessions={sessions}
          mostPeople={mostPeople}
          people={people}
          startPeople={startPeople}
          onPeople={(session, count) => {
            setPeople((now) => ({ ...now, [session]: count }))
            setPrompted(null)
          }}
          onBook={book}
          asking={asking}
          prompted={prompted}
          inBag={day !== null && daysInBag.has(day)}
          {...(onViewBag ? { onViewBag } : {})}
          // W93c: the account bar's Log out, over an account page, goes home by the panel's own way out.
          {...(onLeave ? { onLeave } : {})}
        />
      )}
      {/* W90a2: Turnstile's `pay` check for Book now's order (unseen unless Cloudflare asks; empty, it takes no room).
          Only for someone signed in at the add-ons step: nobody else can be booked at once. */}
      {step === 'add-ons' && signedIn ? turnstile.box : null}
    </div>
  )
}

/** No session in the bag. */
const NO_DAYS: ReadonlySet<string> = new Set()

/** No session type's picture. */
const NO_PICTURES: SessionPictures = {}

type BookingPanelProps = BookOutcomes & {
  open: boolean
  onClose: () => void
  /** The add-ons on sale, with their pictures (lib/book/read.ts). */
  addOns: readonly BookAddOn[]
  /**
   * W90d4 (WQ183): the session types' pictures, by their Sanity document ids (lib/book/read.ts): the picture a
   * booking's line keeps for the bag. Left out, or with none for a session's type, the line has none.
   */
  sessionPictures?: SessionPictures
  /** The panel's three reads: the site's public routes unless a story gives its own. */
  reads?: BookReads
  /** W90a2 (WQ149): Book now's token, quote and press: the site's routes unless a story gives its own. */
  bookNow?: BookNowDeps
  /** Today in London ("2026-11-26"): the clock's, unless a story says. */
  today?: string
  /** W132 (WQ481): the view it opens on, Public when left out. The visitor can change it, and a bag line it is opened for keeps its own. */
  startView?: BookView
  /** W87: the bag line it is opened for ("Edit add-ons", "Choose another time"); null to book afresh. */
  editing?: BookEdit | null
  /** W87 (WQ116): the London days with a session in the bag already, but the line being changed. */
  daysInBag?: ReadonlySet<string>
  /** W88 (WQ124): the shade stays up after the panel has closed, until the bag takes the page from it. */
  shadeHeld?: boolean
  /** W88: the shade goes at once, with no fade (the bag's own is there in its place). */
  shadeAtOnce?: boolean
  /** W88: the panel has finished sliding away. */
  onGone?: () => void
}

/**
 * W92y (WQ220, Wayne, 8 Dec: it replaces WQ126's times for this panel) and WQ223 (Wayne, 8 Dec: it replaces WQ220's
 * curve): it opens and closes over the long duration (640 ms) both ways at every width, on the smooth curve both ways,
 * its shade (the Overlay) with it: the same time and the same curve in and out, as every panel. W88 (WQ126)
 * had Figma's prototype times (from 768px in over the short duration and away over the long one); W92y closed it on
 * the smooth curve played backwards, which was the lead's misreading of "the same".
 */
const OPENING = 'duration-long'
const CLOSING = 'duration-long'

/**
 * The booking panel (W77; WQ64-WQ66; Figma "BookingPanel", 1174:13346, over a page 931:10453 and 1399:30343): a Dark
 * panel 12px inside every edge of the window (W120, WQ410: 24px where its rows are one line) over Wayne's Overlay, with Close at its top right (Figma's MenuButton:
 * 12px in from 768px, 24px down and 16px in on a phone). It holds two steps: the sessions (a calendar, and a day's
 * sessions to book), then the add-ons with "Your booking". For a visitor who isn't signed in; the member's and booked
 * states wait for the account (see BookSessions and BookingSummary), and moving a booking is the account's own panel,
 * with the same sessions step (W92m: components/account/MovePanel.tsx). W87: a day with a session in the bag
 * shows Day=in bag (WQ116), and the bag's "Edit add-ons" and "Choose another time" open it for that bag line.
 *
 * It slides straight up from below the window, with no fade of its own, while the shade fades in behind it, and
 * closing is the same the other way (Figma 04 Animations, 833:13360 to 1569:60325; on a phone 1576:62740 to
 * 1576:62766): the same time and the same smooth curve (W92y, WQ220 and WQ223: `OPENING`, `CLOSING`). With reduced
 * motion on it is just there or not.
 *
 * A popup by the build standards (components/ui/usePopup.ts): focus moves in, to Close; the page behind is inert
 * and does not scroll; Esc, Close and the shade close it; focus goes back to what opened it. What opens and closes
 * it, and the history step that makes Back close it, is the frame's (components/frame/FramePanelsHost.tsx).
 *
 * Every day, session, price and limit in it is W77a's: the add-ons come with the page, and the days, sessions and
 * group prices are asked of the public routes when it opens (lib/book/api.ts).
 */
export function BookingPanel({
  open,
  onClose,
  addOns,
  sessionPictures = NO_PICTURES,
  reads = BOOK_READS,
  bookNow = BOOK_NOW,
  today,
  startView = 'public',
  editing = null,
  daysInBag = NO_DAYS,
  onAdded,
  onSaved,
  onViewBag,
  onLeave,
  shadeHeld = false,
  shadeAtOnce = false,
  onGone,
}: BookingPanelProps) {
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  usePopup({ open, onClose, popup: panel, firstFocus: close })

  // Each opening is a visit of its own: what the panel holds is made afresh, and stays while it slides away.
  const [visit, setVisit] = useState(open ? 1 : 0)
  const [wasOpen, setWasOpen] = useState(open)
  const [day, setDay] = useState(() => today ?? londonToday())
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setVisit(visit + 1)
      setDay(today ?? londonToday())
    }
  }

  return (
    <>
      <Overlay open={open || shadeHeld} onClick={onClose} opening={OPENING} closing={CLOSING} still={shadeAtOnce} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Book"
        data-theme="dark"
        data-book="panel"
        data-frame-popup=""
        // Shut, it waits just below the window: its own height and the room it keeps from the edge. Shown at once on
        // opening, so Close can take focus straight away; hidden only when the slide away has finished.
        onTransitionEnd={(event) => {
          if (!open && event.target === event.currentTarget && event.propertyName === 'translate') onGone?.()
        }}
        className={`fixed ${PANEL_INSET} z-30 flex flex-col overflow-clip rounded-s bg-surface-primary pt-64 ease-smooth md:pt-80 ${open ? `visible translate-y-0 transition-[translate] ${OPENING}` : `invisible ${PANEL_BELOW} transition-[translate,visibility] ${CLOSING}`}`}
      >
        {visit > 0 ? (
          <BookFlow
            key={visit}
            addOns={addOns}
            sessionPictures={sessionPictures}
            reads={reads}
            bookNow={bookNow}
            today={day}
            startView={startView}
            editing={editing}
            daysInBag={daysInBag}
            {...(onAdded ? { onAdded } : {})}
            {...(onSaved ? { onSaved } : {})}
            {...(onViewBag ? { onViewBag } : {})}
            {...(onLeave ? { onLeave } : {})}
          />
        ) : null}
        {/* Its words are its name: "Close". Outside what scrolls, so it stays put. */}
        <button ref={close} type="button" onClick={onClose} className={`absolute top-24 right-16 md:top-12 md:right-12 ${FRAME_BUTTON}`}>
          <Icon name="close" />
          <FrameButtonLabel>Close</FrameButtonLabel>
        </button>
      </div>
    </>
  )
}

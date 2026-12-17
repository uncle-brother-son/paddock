import { AccountBar } from '@/components/components/booking/AccountBar'
import { BookingCalendar } from '@/components/components/booking/BookingCalendar'
import { MoveSessionRow, SessionRow, SessionRowLoading } from '@/components/components/booking/SessionRow'
import { HELD, SessionsHeader } from '@/components/components/booking/SessionsHeader'
import { SecondaryButton } from '@/components/ui/buttons/Button'
import { Toggle } from '@/components/ui/form-controls/Toggle'
import type { DaySessions, PrivateSession, PublicSession } from '@/lib/book/api'
import { DAY_IN_BAG, lengthLabel, NO_SESSIONS, peopleOn, SESSIONS_NOT_READ, viewNote, type BookView } from '@/lib/book/book'

import { FREE_ONE, FREE_TWO, SIX_COLUMNS, THIRTEEN_COLUMNS } from './columns'

/** How many rows stand in for a day's sessions while they are read, as drawn (Day=loading). */
const LOADING_ROWS = 5

/** A day's sessions as the step shows them: still being read, read, or not to be had. */
export type DayRead = 'loading' | 'failed' | DaySessions

/** What the step is given whichever it is for. */
type StepProps = {
  today: string
  month: string
  firstMonth: string
  lastMonth: string
  onMonth: (month: string) => void
  /** The day chosen; null until the first day with a session to book is known (WQ65). */
  day: string | null
  onDay: (day: string) => void
  sessions: DayRead
  /** The most people a booking of each kind may hold (W77a), once a day has been read; null before. */
  mostPeople: DaySessions['mostPeople'] | null
  /** W93c: the panel's way out to another page (the frame's), for the account bar's Log out over an account page. */
  onLeave?: (address: string) => void
}

/** Booking a session: public or private, how many people each row's stepper is on, its Book, and a private session's length. */
type BookingProps = {
  moving?: undefined
  view: BookView
  onView: (view: BookView) => void
  /** The private length chosen, in minutes; null takes the day's shortest. */
  minutes: number | null
  onMinutes: (minutes: number) => void
  /** How many people each session's stepper is on, by the session's id: `startPeople` where none is noted. */
  people: Readonly<Record<string, number>>
  /** Where a stepper starts: 0 (W111, WQ364), or the booking's own number when the panel is opened to change one. */
  startPeople: number
  onPeople: (session: string, people: number) => void
  onBook: (session: PublicSession | PrivateSession) => void
  /** The session whose price is being asked, after Book was pressed. */
  asking: string | null
  /** W111: the session whose Book was pressed with nobody chosen: its row asks for the number. */
  prompted: string | null
  /** W87 (WQ116): the day chosen has a session in the bag already (Day=in bag). */
  inBag?: boolean
  /** Day=in bag's "View your bag". */
  onViewBag?: () => void
}

/** W92m: giving a booking the customer has a new time (Figma's Step=move): the card over the sessions, and each row's Move here. */
type MovingProps = {
  moving: {
    /** "Moving your booking". */
    title: string
    /** Which booking, and what moves with it. */
    words: string
    /** The session it is on now, by its id. */
    current: string
    /** How many people it is for. */
    people: number
    onMove: (session: PublicSession) => void
  }
}

type BookSessionsProps = StepProps & (BookingProps | MovingProps)

/**
 * The booking panel's sessions step (Figma "BookingPanel", Step=sessions, Member=no: public 1174:13206, private 60
 * 1174:13247 and 120 1174:13266, Day=none 1180:20451, Day=loading 1180:20590; on a phone 1176:17691, 1180:21136,
 * 1180:21280). From 768px it is two columns of the panel's own 24: the calendar with the log-in bar beneath it (6
 * columns, from the 2nd), and the day's sessions (13 columns, from the 10th), which scroll by themselves. On a phone
 * they are one column, 32px apart, and the panel scrolls. Between those two widths the calendar and the log-in bar
 * keep at least their phone's width and the sessions take what is left (W78b, WQ78: components/modules/booking/columns.ts),
 * each row wrapping as the phone's does when its column is too narrow for one line (SessionRow).
 *
 * W78b (WQ78): any day from today on can be chosen, and one with no sessions shows the no-sessions card.
 *
 * The day's heading has the Public / Private toggle at its right (on a phone it wraps beneath). Under them: the
 * line that says what the view is, with the most people a booking may hold; for Private the day's lengths (60 min,
 * 120 min) as a second toggle; then the sessions, 12px apart. While a day is read, five loading rows; a day with
 * none, the no-sessions card in the list's place and no line above it, as drawn.
 *
 * W87 (WQ116): Day=in bag (1174:13281, on a phone 1180:20848): a day with a session in the bag already shows, in the
 * list's place, the card the no-sessions one is (Surface/Card, 8px round, 16px at its left) with Figma's words and
 * "View your bag" (Button Type=secondary) at its right; on a phone the button is under the words, the card's width.
 *
 * W93a (WQ233): signed in, the bar under the calendar is "Logged in as" with Log out (AccountBar). W93c: over an
 * account page that Log out goes home first, by the panel's way out to another page (`onLeave`).
 *
 * W92m: Step=move (1174:13345; on a phone 1177:20136), for the account's Move panel (components/account/MovePanel.tsx):
 * a "Moving your booking" card (Surface/Card, 16px inside, its words 4px under its title) between the line and the list,
 * 32px from each, and each row has Move here, or "Current" on the session the booking is on (MoveSessionRow). The card
 * stands over the no-sessions card too, so it is always there to say what is being moved. W92lmn2 (WQ248): Figma draws the
 * Public / Private toggle here too; it isn't shown, as a booking only moves to a public session (L-A19).
 *
 * Not built yet (WQ64; each waits for sign-in or the account):
 * - Member=yes: a row carries the member's line;
 * - Day=booked (1180:20312): the in-bag card with "View booking".
 */
export function BookSessions(props: BookSessionsProps) {
  const { day, sessions, mostPeople, moving } = props
  const booking = props.moving ? null : props
  const view = booking?.view ?? 'public'
  const inBag = booking?.inBag === true
  const read = typeof sessions === 'object' ? sessions : null
  const lengths = read?.private.filter((length) => length.sessions.length > 0) ?? []
  const length = lengths.find((one) => one.minutes === booking?.minutes) ?? lengths[0] ?? null
  const shown: readonly (PublicSession | PrivateSession)[] = read ? (view === 'public' ? read.public : (length?.sessions ?? [])) : []
  const none = inBag || (sessions !== 'loading' && shown.length === 0)
  const most = mostPeople ? mostPeople[view] : null
  const [firstLength, ...moreLengths] = lengths.map((one) => ({ value: String(one.minutes), label: lengthLabel(one.minutes) }))
  const movingCard = moving ? (
    <div data-book="moving" className="flex shrink-0 flex-col gap-4 rounded-s bg-surface-card p-16">
      <p className="text-label-12 text-text-primary">{moving.title}</p>
      <p className="text-copy-12 text-text-muted-primary">{moving.words}</p>
    </div>
  ) : null

  return (
    <>
      <div aria-hidden="true" className={FREE_ONE} />
      <div data-book="sidebar" className={`col-span-6 flex flex-col gap-12 ${SIX_COLUMNS}`}>
        <BookingCalendar
          month={props.month}
          today={props.today}
          chosen={day}
          firstMonth={props.firstMonth}
          lastMonth={props.lastMonth}
          onMonth={props.onMonth}
          onChoose={props.onDay}
        />
        <AccountBar {...(props.onLeave ? { onLeave: props.onLeave } : {})} />
      </div>

      <div aria-hidden="true" className={FREE_TWO} />
      <section data-book="sessions" aria-label="Sessions" className={`col-span-6 flex min-h-0 flex-col ${THIRTEEN_COLUMNS} ${none ? 'gap-32' : 'gap-32 md:gap-12'}`}>
        <SessionsHeader day={day} kind={booking && { view: booking.view, onView: booking.onView }} />

        {/* From 768px this is what scrolls; it reaches 8px past its column each side so a focus ring at its edge is whole. */}
        <div data-lenis-prevent="" aria-busy={sessions === 'loading'} className="flex flex-col gap-32 md:-mx-8 md:min-h-0 md:flex-1 md:overflow-y-auto md:px-8">
          {inBag ? (
            <div data-book="in-bag" role="status" className="flex flex-col gap-16 rounded-s bg-surface-card py-16 pr-8 pl-16 md:flex-row md:items-center md:py-8">
              <p className="min-w-0 flex-1 text-copy-12 text-text-primary">{DAY_IN_BAG}</p>
              {booking?.onViewBag ? (
                <SecondaryButton onClick={booking.onViewBag} className="w-full shrink-0 md:w-auto">
                  View your bag
                </SecondaryButton>
              ) : null}
            </div>
          ) : none ? (
            <>
              {movingCard}
              <p data-book="no-sessions" role="status" className="rounded-s bg-surface-card py-16 pr-8 pl-16 text-copy-12 text-text-primary md:py-8">
                {sessions === 'failed' ? SESSIONS_NOT_READ : NO_SESSIONS}
              </p>
            </>
          ) : (
            <>
              {/* Public's line is Copy 12 and Private's Copy 14, as drawn. It holds its place until the number is known. */}
              <p data-book="note" className={`shrink-0 text-text-muted-primary ${view === 'public' ? 'text-copy-12' : 'text-copy-14'}`}>
                {most === null ? HELD : viewNote(view, most)}
              </p>
              {movingCard}
              {booking && view === 'private' && firstLength ? (
                <Toggle
                  label="Length of session"
                  name="book-length"
                  value={String(length?.minutes ?? '')}
                  options={[firstLength, ...moreLengths]}
                  onChange={(minutes) => booking.onMinutes(Number(minutes))}
                  className="shrink-0 self-start"
                />
              ) : null}
              <ul data-book="session-list" className="flex shrink-0 flex-col gap-12 pb-32">
                {sessions === 'loading' ? Array.from({ length: LOADING_ROWS }, (_, index) => <SessionRowLoading key={index} moving={moving !== undefined} />) : null}
                {moving ? read?.public.map((session) => <MoveSessionRow key={session.id} session={session} current={session.id === moving.current} people={moving.people} onMove={() => moving.onMove(session)} />) : null}
                {booking
                  ? shown.map((session) => (
                      <SessionRow
                        key={session.id}
                        session={session}
                        people={peopleOn(booking.people, session, booking.startPeople)}
                        onPeople={(to) => booking.onPeople(session.id, to)}
                        onBook={() => booking.onBook(session)}
                        asking={booking.asking === session.id}
                        prompted={booking.prompted === session.id}
                      />
                    ))
                  : null}
              </ul>
              {sessions === 'loading' ? <p className="sr-only" role="status">Loading sessions</p> : null}
            </>
          )}
        </div>
      </section>
    </>
  )
}

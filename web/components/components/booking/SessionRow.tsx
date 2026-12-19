import { useId, type ReactNode } from 'react'

import { Button, ButtonLabel, LOOKS_DISABLED, SecondaryButton, SMALL_SECONDARY_BUTTON } from '@/components/ui/buttons/Button'
import { QuantityStepper } from '@/components/ui/form-controls/QuantityStepper'
import type { PrivateSession, PublicSession } from '@/lib/book/api'
import { CHOOSE_PEOPLE, FULLY_BOOKED, privateBand, rowPrice, sessionLength, sessionRowWords, sessionTime, spotsLine } from '@/lib/book/book'

// W120 (WQ410): a row is Figma's one line (Device=desktop) in a window of 1280px or more (`xl`), and Figma's stacked row
// (Device=mobile) under it. The panel's inset turns at the same breakpoint (PANEL_INSET in
// components/modules/booking/columns.ts), so the two always change together. The row answered to its own width until
// then (W78b: one line from 640px), but the inset can't: it is what makes the row narrower. At 1280 the panel's sessions
// column is 646px, at Figma's 1440 it is 733.

/** The row itself: Surface/Card, 16px inside. Stacked, its details are over its buttons, 16px apart. */
const ROW = 'flex flex-col gap-16 rounded-s p-16 xl:flex-row xl:items-center xl:gap-0'

/**
 * One of a row's three pairs of words. On one line they are one over the other, 8px apart; stacked they are one
 * line, the first taking the room and the second at the right.
 */
const PAIR = 'flex items-start gap-12 xl:flex-col xl:gap-8'
const FIRST = 'min-w-0 flex-1 text-label-12 text-text-primary xl:flex-none'
// On one line the second words may wrap inside their column, so words longer than Figma's never run over the next column.
const SECOND = 'text-copy-12 whitespace-nowrap text-text-muted-primary xl:whitespace-normal'

/**
 * The three columns on one line. W120 (WQ416): they share what the stepper and Book leave as 1 : 3 : 2, the time one part,
 * the service three and the price two. Each starts from its parts of 50px and grows by its parts, so the shares are exact
 * (from 0 the price's padding would be added to its share). Each has a least width that holds its words on a line: the
 * time's 50 ("120 min"), the service's 137 ("Contrast Therapy" is 129), the price's 148 (its padding and "£22.50 per
 * person", 124; a Peak price is "£17.50 per person"). At 1280, the narrowest window with one line, the price is at its
 * least and the other two share the rest as 1 : 3 (64, 192 and 148); from about 1355 all three are 1 : 3 : 2, at Figma's
 * 1440 82, 245 and 163, where the club's private names ("Contrast Therapy - Private 120 min") fit on a line. Nothing here follows a row's own words, so
 * every row's columns start at the same places.
 * W93a (WQ235): the price's column has 24px inside its left edge, so a name that fills the service's column to its end
 * never touches the price beside it (seen live on a private row, "PRIVATE" against "£170").
 */
const TIME = 'xl:min-w-[50px] xl:basis-[50px] xl:grow'
const SERVICE = 'xl:min-w-[137px] xl:basis-[150px] xl:grow-3'
const PRICE = 'xl:min-w-[148px] xl:basis-[100px] xl:grow-2 xl:pl-24'

function Details({ children }: { children: ReactNode }) {
  // On one line the three pairs are the row's own columns.
  return <div className="flex flex-col gap-8 xl:contents">{children}</div>
}

type WordsProps = {
  session: PublicSession | PrivateSession
  /** Under the service's name: "Off-Peak", "Private - Off-Peak". */
  band: string
  price: string
  /** Under the price: "3 Spots Left", "1-6 People", "2 People", "Fully booked". */
  left: string
  /**
   * The price follows the stepper (a private session's group, W115 a public session's total): said to a screen reader
   * as it changes, the price only. A Move panel's row has no stepper.
   */
  priceChanges?: boolean
}

/** A row's three pairs of words: when it starts with its length, the service with its band, the price with what is left. */
function Words({ session, band, price, left, priceChanges = false }: WordsProps) {
  return (
    <Details>
      <div className={`${PAIR} ${TIME}`}>
        <p className={FIRST}>
          <time dateTime={session.startsAt}>{sessionTime(session.startsAt)}</time>
        </p>
        <p className={SECOND}>{sessionLength(session.minutes)}</p>
      </div>
      <div className={`${PAIR} ${SERVICE}`}>
        <p className={FIRST}>{session.service}</p>
        <p className={SECOND}>{band}</p>
      </div>
      {/* W115 (WQ390): the price alone is said as it changes. The line under it ("2 People") follows every press, and
          the stepper already says the number, so it is not read out by itself. */}
      <div className={`${PAIR} ${PRICE}`}>
        <p aria-live={priceChanges ? 'polite' : undefined} className={FIRST}>
          {price}
        </p>
        <p className={SECOND}>{left}</p>
      </div>
    </Details>
  )
}

/**
 * The room a row's stepper and Book button take on one line, kept by a row that has neither (a full session, a row
 * still loading), so every row's columns line up. It is not seen, heard or reached.
 */
function ActionsRoom() {
  return (
    <div aria-hidden="true" className="invisible hidden items-stretch gap-8 xl:flex">
      <QuantityStepper value={1} max={1} onChange={() => undefined} />
      <Button tabIndex={-1}>Book</Button>
    </div>
  )
}

const MOVE_HERE = 'Move here'

/** W92m: the same for a row of the Move panel, whose widest button is "Move here". */
function MoveRoom() {
  return (
    <div aria-hidden="true" className="invisible hidden xl:block">
      <Button tabIndex={-1}>{MOVE_HERE}</Button>
    </div>
  )
}

/** What stands in the buttons' place, at the right of the room kept for them on one line; stacked, the row's whole width. */
const IN_THE_ROOM = 'w-full xl:absolute xl:inset-y-0 xl:right-0 xl:w-auto'

type SessionRowProps = {
  session: PublicSession | PrivateSession
  /** How many people the stepper is on: from 0, nobody chosen yet (W111, WQ364), to the most this session allows now (W77a). */
  people: number
  onPeople: (people: number) => void
  onBook: () => void
  /** Book was pressed and the price is being asked: a second press does nothing. */
  asking?: boolean
  /** W111: Book was pressed with nobody chosen: the row asks for the number of people until somebody is. */
  prompted?: boolean
}

/**
 * Figma "SessionRow" (04 Components > Booking, 775:3649), a session in the booking panel, for a visitor who isn't signed in:
 * - State=Non Member: when it starts with its length, the service with its band, the price with what is left, the
 *   people stepper and Book. A public session's price is for the people chosen (W115, WQ390: "£45" for 3 at £15),
 *   with "3 Spots Left". A private session's is its group's (W77a's price for the size group the stepper is in) with
 *   the people chosen beneath (W115, WQ390: "£105" over "2 People", at 7 "£120" over "7 People"; Figma draws the
 *   group, 1174:13242, which the row says with nobody chosen: "1-6 People"); its band reads "Private - Off-Peak";
 * - State=Full: the row on Surface/Card Disabled, "Fully booked" under the price, and in the buttons' place a
 *   disabled "Full".
 * In a window of 1280px or more it is one line (Device=desktop); in a narrower one (a phone, a tablet: W78b, W120) the
 * three pairs of words are a line each, with the stepper and Book beneath, each the row's whole width (Device=mobile).
 *
 * W111 (WQ364): State=pre-selected (2295:36411, on a phone 2295:36433), as every row starts: the stepper on 0, and a
 * public session's price as one person's, "£15 per person" (a full one's reads so too, as drawn). Book stays
 * pressable at 0: pressed there, nothing is booked and the row asks for the number (`prompted`), as a product's sizes
 * are asked for (SizeField): Copy 12 in Text/Error, 8px under the stepper, which is on Surface/Card Error. W120 (WQ409):
 * at 0 Book looks disabled, as "Full" does, and says so to a screen reader, but is pressed as before.
 *
 * State=Member (credits, a member's price) waits for sign-in (WQ64): the member line belongs beside the price.
 */
export function SessionRow({ session, people, onPeople, onBook, asking = false, prompted = false }: SessionRowProps) {
  const promptId = useId()
  const isPrivate = 'prices' in session
  const full = session.state === 'full' || session.mostPeople < 1
  const time = sessionTime(session.startsAt)
  // Never more than the session allows, whatever the stepper was on before the day was read again.
  const chosen = Math.max(0, Math.min(people, session.mostPeople))
  const asksForPeople = prompted && chosen === 0
  // W115 (WQ390): a public price is the total for the people chosen; under a private one, how many once chosen.
  const { price, left } = sessionRowWords(session, chosen, full)

  return (
    <li>
      <div data-book="session" data-session={session.id} data-session-state={full ? 'full' : 'bookable'} className={`${ROW} ${full ? 'bg-surface-card-disabled' : 'bg-surface-card'}`}>
        <Words session={session} band={isPrivate ? privateBand(session.band) : session.band} price={price} left={left} priceChanges />
        {full ? (
          <div className="relative flex xl:shrink-0 xl:justify-end">
            <ActionsRoom />
            <SecondaryButton disabled className={IN_THE_ROOM}>
              Full
            </SecondaryButton>
          </div>
        ) : (
          // Stacked: the stepper, its words, then Book. On one line the words are under the stepper and Book, both's width.
          <div className="grid gap-8 xl:shrink-0 xl:grid-cols-[auto_auto]">
            <QuantityStepper
              value={chosen}
              min={0}
              max={session.mostPeople}
              onChange={onPeople}
              label={`Number of people, ${time}`}
              {...(asksForPeople ? { wrong: true, describedBy: promptId } : {})}
              className="w-full xl:w-auto"
            />
            {asksForPeople ? (
              <p id={promptId} role="alert" data-book="choose-people" className="text-copy-12 text-text-error xl:col-span-2 xl:row-start-2">
                {CHOOSE_PEOPLE}
              </p>
            ) : null}
            <Button aria-label={`Book ${time}`} aria-disabled={asking || chosen === 0} onClick={asking ? undefined : onBook} className={`w-full xl:col-start-2 xl:row-start-1 xl:w-auto ${chosen === 0 ? LOOKS_DISABLED : ''}`}>
              Book
            </Button>
          </div>
        )}
      </div>
    </li>
  )
}

type MoveSessionRowProps = {
  session: PublicSession
  /** The session the booking is on now. */
  current: boolean
  /** How many people the booking is for: they all move. */
  people: number
  onMove: () => void
}

/**
 * W92m: Figma's SessionRow with one button, a public session in the panel where a booking is given a new time (Step=move,
 * 1174:13345; on a phone 1177:20136): the same row, with "Move here" in place of the stepper and Book, since everyone on
 * the booking moves. The session it is on now reads "Current" there: Type=secondary to look at, but nothing to press.
 *
 * Not drawn: a full session is a full row, as when booking. One with fewer spaces than the booking needs keeps its words
 * ("1 Spot Left") with "Move here" disabled. The booking's own session says "Current" whatever is left on it.
 */
export function MoveSessionRow({ session, current, people, onMove }: MoveSessionRowProps) {
  const taken = session.state === 'full' || session.mostPeople < 1
  const full = taken && !current
  return (
    <li>
      <div data-book="session" data-session={session.id} data-session-state={current ? 'current' : full ? 'full' : 'bookable'} className={`${ROW} ${full ? 'bg-surface-card-disabled' : 'bg-surface-card'}`}>
        <Words session={session} band={session.band} price={rowPrice(session.price)} left={taken ? FULLY_BOOKED : spotsLine(session.spotsLeft)} />
        <div className="relative flex xl:shrink-0 xl:justify-end">
          <MoveRoom />
          {current ? (
            <p className={`${SMALL_SECONDARY_BUTTON} ${IN_THE_ROOM}`}>
              <ButtonLabel>Current</ButtonLabel>
            </p>
          ) : full ? (
            <SecondaryButton disabled className={IN_THE_ROOM}>
              Full
            </SecondaryButton>
          ) : (
            <Button aria-label={`${MOVE_HERE}, ${sessionTime(session.startsAt)}`} disabled={session.mostPeople < people} onClick={onMove} className={IN_THE_ROOM}>
              {MOVE_HERE}
            </Button>
          )}
        </div>
      </div>
    </li>
  )
}

/** A bar where words will be: Surface/Card, as wide and as tall as the words it stands for (Figma's "Skeleton": 9px tall). */
function Bar({ words, className }: { words: string; className: string }) {
  return <p className={`${className} rounded-[2px] bg-surface-card text-transparent select-none`}>{words}</p>
}

/**
 * Figma "SessionRow", State=Loading: the row on Surface/Card Disabled with a bar for each of its words and one for
 * its buttons, while a day's sessions are read. The bars are the size of the words and the buttons of a row as it
 * comes (Figma's sizes are those of "08:00", "60 min" and the rest), so a row takes the same room before and after.
 * It is nothing to a screen reader: the list says that it is loading (BookSessions). W92m: `moving`, a row of the Move
 * panel, whose one button is smaller.
 */
export function SessionRowLoading({ moving = false }: { moving?: boolean }) {
  const bar = (first: string, second: string, place: string) => (
    <div className={`${PAIR} ${place}`}>
      {/* Stacked, the first bar takes the room up to the second, as the words do. */}
      <Bar words={first} className="min-w-0 flex-1 text-label-12 xl:flex-none" />
      <Bar words={second} className="text-copy-12 whitespace-nowrap" />
    </div>
  )
  return (
    <li aria-hidden="true">
      <div data-book="session" data-session-state="loading" className={`${ROW} bg-surface-card-disabled`}>
        <Details>
          {bar('08:00', '60 min', TIME)}
          {bar('Contrast Therapy', 'Off-Peak', SERVICE)}
          {bar('£15', '3 Spots Left', PRICE)}
        </Details>
        <div className="rounded-[2px] bg-surface-card xl:shrink-0">
          {moving ? <MoveRoom /> : <ActionsRoom />}
          {/* Stacked, the bar is the row's width and a button's height. */}
          <div className="invisible xl:hidden">
            <Button tabIndex={-1} className="w-full">
              Book
            </Button>
          </div>
        </div>
      </div>
    </li>
  )
}

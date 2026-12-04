'use client'

import { useState } from 'react'

import { PurchaseCard } from '@/components/components/cards/PurchaseCard'
import { EmptyState } from '@/components/components/feedback/EmptyState'
import { Toggle } from '@/components/ui/form-controls/Toggle'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { bookingCard, eventBookingCard, pictureAskOf, pictureFor, type AccountTab } from '@/lib/account/bookings'
import { ACCOUNT_PRESSES } from '@/lib/account/presses'
import { ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'
import type { PurchaseCardView } from '@/lib/confirmation/order'
import type { AskPictures } from '@/lib/confirmation/pictures'
import { BOOK_ADDRESS } from '@/lib/sanity/links'

import { AddToCalendar, Fault, Loading, SecondaryLink } from './account-parts'
import { useAccountRead, useCardPictures, type AccountReadState } from './useAccountRead'

type Lists = { upcoming: PurchaseCardView[]; past: PurchaseCardView[] }

type ListWords = {
  kind: 'bookings' | 'events'
  title: string
  /** The words under the heading; none on Bookings until a change is built (WQ198). */
  intro: string | null
  /** The tabs' name, for a screen reader. */
  tabs: string
  loading: string
  noUpcoming: { title: string; body: string }
  noPast: { title: string; body: string }
}

/**
 * Where a list's own buttons go: "Book a session" / "See events" in the empty Upcoming tab, and "New Booking" /
 * "Browse New events" under the cards. Null: not drawn (no page holds the events list yet).
 */
type More = { href: string; empty: string; under: string } | null

export type AccountListProps = {
  /** The tab it opens on (the address's `?tab=past`, from a past booking's Back link). */
  initialTab?: AccountTab
  /** How the cards' pictures are asked for once the list is read (app/checkout/confirmation/actions.ts). */
  askPictures: AskPictures
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
}

/**
 * Figma "Bookings" and "Events" (Upcoming 1060:7319 / 1061:7347, Past 1122:14933 / 1110:13775, No upcoming 1180:22205
 * / 1180:22339; on a phone 1176:15461, 1176:15601, 1180:22281 / 1176:15996, 1315:28230, 1180:22415), inside
 * AccountShell, a column 32px apart:
 * - PageIntro: the page's heading in Label 12, 16px on its words in Copy 12 Text/Muted Primary (WQ198: the words
 *   offer a change only once its press is built; Bookings has none until then, its heading alone);
 * - the TabbedList: the Toggle "Upcoming (2)" / "Past (6)", 16px on the tab's cards (PurchaseCard Summary=yes, 8px
 *   apart), or an EmptyState when the tab has none;
 * - the list's button ("New Booking", "Browse New events"), but where the EmptyState holds its own ("Book a session").
 * Figma draws Upcoming and Past alike, and an empty Upcoming; an empty Past is not drawn (its own words, no button).
 */
function AccountList({ words, state, retry, initialTab, more, askPictures }: { words: ListWords; state: AccountReadState<Lists>; retry: () => void; initialTab: AccountTab; more: More; askPictures: AskPictures }) {
  const [tab, setTab] = useState<AccountTab>(initialTab)
  const lists = state.status === 'answer' ? state.answer : null
  const pictures = useCardPictures(lists ? pictureAskOf([...lists.upcoming, ...lists.past]) : null, askPictures)
  const cards = lists ? lists[tab] : []
  const emptyHasItsOwn = cards.length === 0 && tab === 'upcoming'

  return (
    <div data-account-list={words.kind} className="flex flex-col items-start gap-32">
      <div data-page-intro="" className="flex w-full flex-col gap-16">
        <h1 className="text-label-12 text-text-primary">{words.title}</h1>
        {words.intro ? <p className="text-copy-12 text-text-muted-primary">{words.intro}</p> : null}
      </div>

      {state.status === 'loading' ? <Loading words={words.loading} /> : null}
      {/* Neither list is ever "not found": a read with no answer to draw is a fault. */}
      {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}

      {lists ? (
        <>
          <div data-tabbed-list="" className="flex w-full flex-col items-start gap-16">
            <Toggle
              label={words.tabs}
              name={`${words.kind}-tab`}
              value={tab}
              options={[
                { value: 'upcoming', label: COPY.upcomingTab(lists.upcoming.length) },
                { value: 'past', label: COPY.pastTab(lists.past.length) },
              ]}
              onChange={setTab}
            />
            {cards.length > 0 ? (
              <ul data-account-cards={tab} className="flex w-full flex-col gap-8">
                {cards.map((card) => {
                  const { calendar, account } = card
                  return (
                    <li key={card.key}>
                      <PurchaseCard
                        summary
                        titleAs="h2"
                        card={card}
                        picture={pictureFor(card.pictureOf, pictures)}
                        actions={
                          <>
                            {calendar ? <AddToCalendar facts={calendar} /> : null}
                            {account ? <SecondaryLink href={account.href}>{account.label}</SecondaryLink> : null}
                          </>
                        }
                      />
                    </li>
                  )
                })}
              </ul>
            ) : (
              <EmptyState
                title={tab === 'upcoming' ? words.noUpcoming.title : words.noPast.title}
                body={tab === 'upcoming' ? words.noUpcoming.body : words.noPast.body}
                action={emptyHasItsOwn && more ? <SecondaryLink href={more.href}>{more.empty}</SecondaryLink> : null}
              />
            )}
          </div>
          {more && !emptyHasItsOwn ? <SecondaryLink href={more.href}>{more.under}</SecondaryLink> : null}
        </>
      ) : null}
    </div>
  )
}

/** The account's Bookings (W92a): the customer's session bookings, upcoming and past (cancelled ones under Past, L-A17). */
export function AccountBookings({ initialTab = 'upcoming', askPictures, token, ask = ACCOUNT_ASKS.bookings }: AccountListProps & { ask?: AccountAsks['bookings'] }) {
  const { state, retry } = useAccountRead(ask, 'bookings', token)
  const lists: AccountReadState<Lists> = state.status === 'answer' ? { status: 'answer', answer: { upcoming: state.answer.upcoming.map(bookingCard), past: state.answer.past.map(bookingCard) } } : state
  return (
    <AccountList
      words={{
        kind: 'bookings',
        title: COPY.bookingsTitle,
        intro: COPY.bookingsIntro(ACCOUNT_PRESSES),
        tabs: COPY.bookingsTabs,
        loading: COPY.loadingBookings,
        noUpcoming: { title: COPY.noUpcomingBookings, body: COPY.bookingsShowHere },
        noPast: { title: COPY.noPastBookings, body: COPY.pastBookingsShowHere },
      }}
      state={lists}
      retry={retry}
      initialTab={initialTab}
      // The booking panel, wherever the customer is (W77).
      more={{ href: BOOK_ADDRESS, empty: COPY.bookASession, under: COPY.newBooking }}
      askPictures={askPictures}
    />
  )
}

/**
 * The account's Events (W92a): the customer's event bookings, upcoming and past. `listAddress`: where "See events" and
 * "Browse New events" go, the events list (WQ60: on the page that holds the Upcoming Events module); null while no
 * page holds it, and the buttons are not drawn.
 */
export function AccountEvents({ initialTab = 'upcoming', askPictures, token, listAddress, ask = ACCOUNT_ASKS.eventBookings }: AccountListProps & { listAddress: string | null; ask?: AccountAsks['eventBookings'] }) {
  const { state, retry } = useAccountRead(ask, 'event-bookings', token)
  const lists: AccountReadState<Lists> =
    state.status === 'answer' ? { status: 'answer', answer: { upcoming: state.answer.upcoming.map(eventBookingCard), past: state.answer.past.map(eventBookingCard) } } : state
  return (
    <AccountList
      words={{
        kind: 'events',
        title: COPY.eventsTitle,
        intro: COPY.eventsIntro(ACCOUNT_PRESSES),
        tabs: COPY.eventsTabs,
        loading: COPY.loadingEvents,
        noUpcoming: { title: COPY.noUpcomingEvents, body: COPY.eventsShowHere },
        noPast: { title: COPY.noPastEvents, body: COPY.pastEventsShowHere },
      }}
      state={lists}
      retry={retry}
      initialTab={initialTab}
      more={listAddress ? { href: listAddress, empty: COPY.seeEvents, under: COPY.browseEvents } : null}
      askPictures={askPictures}
    />
  )
}

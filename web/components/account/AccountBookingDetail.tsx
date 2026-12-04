'use client'

import { useEffect, useState } from 'react'

import { BookingDetailCard } from '@/components/components/cards/BookingDetailCard'
import { BackLink } from '@/components/ui/navigation/BackLink'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { bookingDetail, eventBookingDetail, pictureAskOf, pictureFor, type BookingDetailView } from '@/lib/account/bookings'
import { SECTION_PAGES } from '@/lib/account/sections'
import { ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'
import type { AskPictures } from '@/lib/confirmation/pictures'

import { AddToCalendar, Fault, Loading, SecondaryLink } from './account-parts'
import { useAccountRead, useCardPictures, type AccountReadState } from './useAccountRead'

/** How an event's own words are asked for once its booking is read (app/account/actions.ts); a story gives its own. */
export type AskEventIntro = (sanityEventId: string) => Promise<{ intro: string | null }>

type DetailWords = { list: string; back: string; heading: string; loading: string; notFound: string }

/**
 * Figma "Booking detail" and "Event booking" (Upcoming 1060:7473 / 1061:7499, Past 1122:14962 / 1315:28218; on a phone
 * 1176:15739, 1176:15873 / 1176:16239, 1315:28460), inside AccountShell: the BackLink, 32px on the BookingDetailCard.
 * Its buttons here are Add to calendar (upcoming) and View Order; Move, Cancel, Add add-ons, Add Guest and Resend
 * waiver are drawn too and come with their own slices (W92a scope). The states Figma doesn't draw (being read, not
 * found, no answer) keep the BackLink, with a heading for a screen reader.
 */
function DetailPage({ words, state, retry, view, askPictures }: { words: DetailWords; state: AccountReadState<unknown>['status']; retry: () => void; view: BookingDetailView | null; askPictures: AskPictures }) {
  const pictures = useCardPictures(view ? pictureAskOf([view]) : null, askPictures)
  return (
    <div data-account-detail={view?.type ?? 'loading'} className="flex flex-col items-start gap-32">
      <BackLink href={view?.back ?? words.list}>{words.back}</BackLink>
      {view ? (
        <div className="w-full">
          <BookingDetailCard
            view={view}
            picture={pictureFor(view.pictureOf, pictures)}
            actions={
              view.calendar || view.order ? (
                <>
                  {view.calendar ? <AddToCalendar facts={view.calendar} /> : null}
                  {view.order ? <SecondaryLink href={view.order}>{COPY.viewOrder}</SecondaryLink> : null}
                </>
              ) : null
            }
          />
        </div>
      ) : (
        <div className="flex flex-col items-start gap-16">
          <h1 className="sr-only">{words.heading}</h1>
          {state === 'loading' ? <Loading words={words.loading} /> : null}
          {state === 'not_found' ? (
            <p role="status" className="text-copy-14 text-text-primary">
              {words.notFound}
            </p>
          ) : null}
          {state === 'fault' ? <Fault onRetry={retry} /> : null}
        </div>
      )}
    </div>
  )
}

type DetailProps = {
  /** How the card's picture is asked for once the booking is read (app/checkout/confirmation/actions.ts). */
  askPictures: AskPictures
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
}

/** One session booking in the account (W92a), by its id from the address. */
export function AccountBooking({ bookingId, askPictures, token, ask = ACCOUNT_ASKS.booking }: DetailProps & { bookingId: string; ask?: AccountAsks['booking'] }) {
  const { state, retry } = useAccountRead((login) => ask(login, bookingId), `booking:${bookingId}`, token)
  const view = state.status === 'answer' ? bookingDetail(state.answer) : null
  return (
    <DetailPage
      words={{
        list: SECTION_PAGES.bookings.path,
        back: COPY.backToBookings,
        heading: COPY.booking,
        loading: COPY.loadingBooking,
        notFound: (state.status === 'not_found' ? state.message : null) ?? COPY.bookingNotFound,
      }}
      state={state.status}
      retry={retry}
      view={view}
      askPictures={askPictures}
    />
  )
}

/** One event booking in the account (W92a), by its id from the address. */
export function AccountEventBooking({
  eventBookingId,
  askPictures,
  askIntro,
  token,
  ask = ACCOUNT_ASKS.eventBooking,
}: DetailProps & { eventBookingId: string; askIntro: AskEventIntro; ask?: AccountAsks['eventBooking'] }) {
  const { state, retry } = useAccountRead((login) => ask(login, eventBookingId), `event-booking:${eventBookingId}`, token)
  const sanityEventId = state.status === 'answer' ? state.answer.sanityEventId : null
  const intro = useEventIntro(sanityEventId, askIntro)
  const view = state.status === 'answer' ? eventBookingDetail(state.answer, intro) : null
  return (
    <DetailPage
      words={{
        list: SECTION_PAGES.events.path,
        back: COPY.backToEvents,
        heading: COPY.eventBooking,
        loading: COPY.loadingEventBooking,
        notFound: (state.status === 'not_found' ? state.message : null) ?? COPY.eventBookingNotFound,
      }}
      state={state.status}
      retry={retry}
      view={view}
      askPictures={askPictures}
    />
  )
}

/** The event's own words, asked once its booking is read. None, or no answer, is no words: they never hold the page up. */
function useEventIntro(sanityEventId: string | null, askIntro: AskEventIntro): string | null {
  const [intro, setIntro] = useState<{ id: string; intro: string | null } | null>(null)
  useEffect(() => {
    if (sanityEventId === null) return
    let stopped = false
    askIntro(sanityEventId)
      .then((answer) => {
        if (!stopped) setIntro({ id: sanityEventId, intro: answer.intro })
      })
      .catch(() => undefined)
    return () => {
      stopped = true
    }
  }, [sanityEventId, askIntro])
  // Words asked for another event (the page given another booking) are not this one's.
  return intro && intro.id === sanityEventId ? intro.intro : null
}

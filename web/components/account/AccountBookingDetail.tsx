'use client'

import { useEffect, useRef, useState } from 'react'

import { BookingDetailCard } from '@/components/components/cards/BookingDetailCard'
import { ToastHost, useToast, type ToastMessage, type ToastTone } from '@/components/components/feedback/Toast'
import { BackLink } from '@/components/ui/navigation/BackLink'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { addGuestOf, addOnsOf, movedToast, moveOf, payBookingOf, type AddGuestView, type AddOnsView, type MoveView, type PayBookingView } from '@/lib/account/booking-changes'
import { bookingDetail, eventBookingDetail, pictureAskOf, pictureFor, resendWaiverWords, waiverNoteWords, type BookingDetailView, type WaiverResendView } from '@/lib/account/bookings'
import { bookingCancelOf, bookingNoteOf, cancelCallsOf, cancelledToast, eventCancelOf, eventNoteOf, type CancelDoneView, type CancelView, type NoteView } from '@/lib/account/cancel'
import type { ChangePayClock } from '@/lib/account/change-pay'
import { ACCOUNT_PRESSES } from '@/lib/account/presses'
import { SECTION_PAGES } from '@/lib/account/sections'
import { ACCOUNT_BOOKING_CHANGE_COPY as CHANGES, ACCOUNT_DASHBOARD_COPY, ACCOUNT_DETAILS_COPY, ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'
import { ACCOUNT_WRITES, type AccountWrites } from '@/lib/account/writes'
import type { BookReads } from '@/lib/book/api'
import type { BookAddOn } from '@/lib/book/book'
import type { PaymentSeam } from '@/lib/checkout/payment-seam'
import type { AskPictures } from '@/lib/confirmation/pictures'

import { AddToCalendar, Fault, focusHeading, HeadingKeepsFocus, Loading, NoteWords, PagePress, PressLink, SecondaryLink } from './account-parts'
import { AddGuestPopup } from './AddGuestPopup'
import { AddOnsChange } from './AddOnsChange'
import { CancelPopup } from './CancelPopup'
import { MoveChange } from './MoveChange'
import { PayBookingPopup } from './PayBookingPopup'
import { failedToast, useAccountPress } from './useAccountPress'
import { useAccountRead, useCardPictures, type AccountReadState } from './useAccountRead'

/** How an event's own words are asked for once its booking is read (app/account/actions.ts); a story gives its own. */
export type AskEventIntro = (sanityEventId: string) => Promise<{ intro: string | null }>

type DetailWords = { list: string; back: string; heading: string; loading: string; notFound: string }

type PressProps = {
  /** The login's token (Supabase's); a story gives its own. */
  token: (() => Promise<string | null>) | undefined
  writes: AccountWrites
}

/**
 * W92e: Figma's WaiverNote under Who's coming (Booking detail 1175:14282, Event booking 1175:14421): the note in Copy 12
 * Text/Muted Primary, and under it Resend waiver email (Link 12), 8px apart on a booking, 4px on an event, as drawn. For
 * each guest the Worker says can be sent it again (`waiverResends`); with more than one, a press each, named (not
 * drawn). A press sends the guest's waiver email again, to the address on their place (L-A10: once in 10 minutes, 5 in
 * a day): "Waiver email sent to Jim" in a toast, or the Worker's words for a refusal.
 */
function WaiverNote({ resends, event, token, writes, show }: PressProps & { resends: WaiverResendView[]; event: boolean; show: (message: ToastMessage) => void }) {
  const press = useAccountPress(token)
  const many = resends.length > 1
  const pressOf = (one: WaiverResendView): string => `waiver:${one.kind}:${one.id}`
  const resend = async (one: WaiverResendView) => {
    const name = pressOf(one)
    const result = await press.send(name, name, (login, key) => (one.kind === 'guest' ? writes.guestWaiver(login, key, one.id) : writes.attendeeWaiver(login, key, one.id)))
    if (result === null) return
    show(result.kind === 'done' ? { tone: 'success', words: ACCOUNT_DETAILS_COPY.waiverSentTo(one.firstName) } : failedToast(result, ACCOUNT_DETAILS_COPY.couldNotSend))
  }
  return (
    <div data-waiver-note="" className={`flex flex-col items-start ${event ? 'gap-4' : 'gap-8'}`}>
      <p className="text-copy-12 text-text-muted-primary">{waiverNoteWords(resends, event)}</p>
      {resends.map((one) => (
        <PressLink key={pressOf(one)} onPress={() => void resend(one)} busy={press.busy === pressOf(one)} unavailable={press.othersBusy(pressOf(one))} busyWords={ACCOUNT_DETAILS_COPY.sendingEmail}>
          {resendWaiverWords(one, many)}
        </PressLink>
      ))}
    </div>
  )
}

/** W92f: the page's Cancel press while it is offered (lib/account/cancel.ts), and the note under the card's buttons. */
type CancelProps = {
  cancel: CancelView | null
  footnote: NoteView | null
  /** Reads the booking again with the page left as it is meanwhile: after a change, or when a popup finds it changed. */
  refresh: () => void
}

/** W92lmn: a session booking's own changes, each while it is offered (lib/account/booking-changes.ts); an event booking has none. */
type ChangeProps = {
  addOns?: AddOnsView | null
  /** The add-ons on sale: the panel's cards. */
  onSale?: readonly BookAddOn[]
  addGuest?: AddGuestView | null
  move?: MoveView | null
  /** W92n: a Payment needed booking's Pay now, the one change it offers. */
  pay?: PayBookingView | null
  /** The sessions a booking can move to, and London's day: the site's; a story gives its own. */
  reads?: BookReads | undefined
  today?: string | undefined
  /** Stripe and the time, for a change that is paid for; a story gives its own. */
  seam?: PaymentSeam | undefined
  clock?: ChangePayClock | undefined
}

/** No add-on on sale. */
const NONE_ON_SALE: readonly BookAddOn[] = []

/**
 * One of the page's popups, by the press that opens it. It is drawn, shut, while the page offers the press, so it rises
 * when pressed; and it keeps what it was opened for while it is open and as it slides away, when the page's own may have
 * gone (the booking read again: cancelled, or no longer to be changed).
 */
function usePagePopup<View>(offered: View | null): { open: boolean; view: View | null; show: () => void; hide: () => void } {
  const [openedFor, setOpenedFor] = useState<View | null>(null)
  const [open, setOpen] = useState(false)
  return {
    open,
    view: openedFor ?? offered,
    show: () => {
      setOpenedFor(offered)
      setOpen(true)
    },
    hide: () => setOpen(false),
  }
}

/**
 * Figma "Booking detail" and "Event booking" (Upcoming 1060:7473 / 1061:7499, Past 1122:14962 / 1315:28218; on a phone
 * 1176:15739, 1176:15873 / 1176:16239, 1315:28460), inside AccountShell: the BackLink, 32px on the BookingDetailCard.
 * Its buttons here are Add to calendar (upcoming), Move (W92m), Cancel (W92f) and View Order, in Figma's order. W92e: the
 * WaiverNote with Resend waiver email, under Who's coming, and its toast. The states Figma doesn't draw (being read, not found, no answer) keep the BackLink,
 * with a heading for a screen reader. W92e4: once read, the card's heading takes the focus from that one if it had it
 * (HeadingKeepsFocus).
 *
 * W92f: Cancel opens the Cancel booking popup (CancelPopup). Once the cancel has gone through the popup closes, the
 * toast says what came back, the booking is read again (the page as it was until the answer comes: then Cancelled, with
 * what came back under Payment) and the card's heading takes the focus (the Cancel button that had it goes). The toast
 * host is outside the card, so it stays while the booking is read again. W92fg2 (WQ218): once only its cut-off stops
 * Cancel, the note in the same place says it can no longer be cancelled online, "contact us" a link to the Contact page.
 *
 * W92lmn: Add Add-on, under the add-ons (W92l: AddOnsChange), and Add Guest, under Who's coming (WQ195: AddGuestPopup),
 * each 16px under its section's rows, as drawn; Move Booking, before Cancel (W92m: MoveChange). Once a change has gone
 * through its popup closes, the toast says so ("Add-ons added to your booking", "Booking moved to Saturday 14 November,
 * 10:30") and the booking is read again: the new add-ons and their order are in it (Figma's 1399:34519), or its new time.
 * A payment still being confirmed closes the popup too, in its own words, in gold rather than with the tick (WQ249); the
 * booking read again then offers no change until it is done, nor the waiver email (W92lmn2), and the note says why (the
 * W92k review's item 4).
 *
 * W92n (WQ241; not drawn, G8): a Payment needed booking has Pay now, first of the card's buttons (PayBookingPopup), and
 * the note says by when. Paid for, "Booking confirmed" in the toast, and it is read again as any other booking.
 */
function DetailPage({
  words,
  state,
  retry,
  refresh,
  view,
  cancel,
  footnote,
  addOns = null,
  onSale = NONE_ON_SALE,
  addGuest = null,
  move = null,
  pay = null,
  reads,
  today,
  seam,
  clock,
  askPictures,
  token,
  writes,
}: PressProps &
  CancelProps &
  ChangeProps & { words: DetailWords; state: AccountReadState<unknown>['status']; retry: () => void; view: BookingDetailView | null; askPictures: AskPictures }) {
  const pictures = useCardPictures(view ? pictureAskOf([view]) : null, askPictures)
  const { toast, show, close } = useToast()
  const page = useRef<HTMLDivElement>(null)

  const cancelling = usePagePopup(cancel)
  const addingOns = usePagePopup(addOns)
  const addingGuest = usePagePopup(addGuest)
  const moving = usePagePopup(move)
  const paying = usePagePopup(pay)
  // Once cancelled, the card's heading takes the focus: after the popup has given it back to the Cancel button (the
  // popup's own closing, an effect of the popup's: React runs those before the page's), which goes once read again. The
  // same when a popup closes after the page has stopped offering its press (a refusal read the booking again): the button
  // it would give the focus back to has gone.
  const [headingTurn, setHeadingTurn] = useState(0)
  useEffect(() => {
    if (headingTurn === 0) return
    const heading = page.current?.querySelector('h1')
    if (heading) focusHeading(heading)
  }, [headingTurn])
  // And when one of those buttons goes as the booking is read again (no longer offered: a popup found it changed, or the
  // booking is full, or its payment is still to be confirmed) with the focus on it, the focus goes to the card's heading
  // rather than being lost. Each press has a bit of its own here, so one going is seen whatever else has come or gone.
  const offered = (cancel ? 1 : 0) | (addOns ? 2 : 0) | (addGuest ? 4 : 0) | (move ? 8 : 0) | (pay ? 16 : 0)
  const wasOffered = useRef(offered)
  useEffect(() => {
    const went = (wasOffered.current & ~offered) !== 0
    wasOffered.current = offered
    if (!went || (document.activeElement !== null && document.activeElement !== document.body)) return
    const heading = page.current?.querySelector('h1')
    if (heading) focusHeading(heading)
  }, [offered])
  const closeFrom = (popup: { hide: () => void }, stillOffered: boolean) => {
    popup.hide()
    if (!stillOffered) setHeadingTurn((turn) => turn + 1)
  }
  const onCancelled = (done: CancelDoneView) => {
    cancelling.hide()
    setHeadingTurn((turn) => turn + 1)
    if (cancelling.view) show({ tone: 'success', words: cancelledToast(cancelling.view.kind, done) })
    refresh()
  }
  /** A change made, or its payment still being confirmed (`info`: WQ249): its popup closes, the toast says which, and the booking is read again. */
  const onChanged = (popup: { hide: () => void }, stillOffered: boolean, words: string, tone: ToastTone = 'success') => {
    closeFrom(popup, stillOffered)
    show({ tone, words })
    refresh()
  }

  return (
    <div ref={page} data-account-detail={view?.type ?? 'loading'} className="flex flex-col items-start gap-32">
      <HeadingKeepsFocus page={page} />
      <BackLink href={view?.back ?? words.list}>{words.back}</BackLink>
      {view ? (
        <div className="w-full">
          <BookingDetailCard
            view={view}
            picture={pictureFor(view.pictureOf, pictures)}
            under={{
              people:
                view.waiverResends.length > 0 || addGuest ? (
                  <>
                    {view.waiverResends.length > 0 ? <WaiverNote resends={view.waiverResends} event={view.type === 'event'} token={token} writes={writes} show={show} /> : null}
                    {addGuest ? <PagePress onPress={addingGuest.show}>{CHANGES.addGuest}</PagePress> : null}
                  </>
                ) : null,
              addons: addOns ? <PagePress onPress={addingOns.show}>{CHANGES.addAddOn}</PagePress> : null,
            }}
            actions={
              pay || view.calendar || move || cancel || view.order ? (
                <>
                  {pay ? <PagePress onPress={paying.show}>{ACCOUNT_DASHBOARD_COPY.payNow}</PagePress> : null}
                  {view.calendar ? <AddToCalendar facts={view.calendar} /> : null}
                  {move ? <PagePress onPress={moving.show}>{CHANGES.moveBooking}</PagePress> : null}
                  {cancel ? <PagePress onPress={cancelling.show}>{cancel.button}</PagePress> : null}
                  {view.order ? <SecondaryLink href={view.order}>{COPY.viewOrder}</SecondaryLink> : null}
                </>
              ) : null
            }
            footnote={footnote ? <NoteWords note={footnote} /> : null}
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
      <ToastHost toast={toast} onClose={close} />
      {cancelling.view ? (
        <CancelPopup
          // A popup of its own for each booking: its press keys are that booking's.
          key={`${cancelling.view.kind}:${cancelling.view.id}`}
          open={cancelling.open}
          view={cancelling.view}
          calls={cancelCallsOf(writes, cancelling.view)}
          token={token}
          onClose={() => closeFrom(cancelling, cancel !== null)}
          onCancelled={onCancelled}
          onStale={refresh}
        />
      ) : null}
      {addingOns.view ? (
        <AddOnsChange
          key={`add-ons:${addingOns.view.bookingId}`}
          open={addingOns.open}
          view={addingOns.view}
          addOns={onSale}
          writes={writes}
          token={token}
          seam={seam}
          clock={clock}
          onClose={() => closeFrom(addingOns, addOns !== null)}
          onPaid={() => onChanged(addingOns, addOns !== null, CHANGES.addOnsAdded)}
          onWaiting={(waiting) => onChanged(addingOns, addOns !== null, waiting, 'info')}
          onStale={refresh}
        />
      ) : null}
      {addingGuest.view ? (
        <AddGuestPopup
          key={`guest:${addingGuest.view.bookingId}`}
          open={addingGuest.open}
          view={addingGuest.view}
          writes={writes}
          token={token}
          seam={seam}
          clock={clock}
          onClose={() => closeFrom(addingGuest, addGuest !== null)}
          onPaid={() => onChanged(addingGuest, addGuest !== null, CHANGES.guestAdded)}
          onWaiting={(waiting) => onChanged(addingGuest, addGuest !== null, waiting, 'info')}
          onStale={refresh}
        />
      ) : null}
      {moving.view ? (
        <MoveChange
          key={`move:${moving.view.bookingId}`}
          open={moving.open}
          view={moving.view}
          canChoose={move !== null}
          reads={reads}
          today={today}
          writes={writes}
          token={token}
          seam={seam}
          clock={clock}
          onClose={() => closeFrom(moving, move !== null)}
          onMoved={(startsAt) => onChanged(moving, move !== null, movedToast(startsAt))}
          onWaiting={(waiting) => onChanged(moving, move !== null, waiting, 'info')}
          onStale={refresh}
        />
      ) : null}
      {paying.view ? (
        <PayBookingPopup
          key={`pay:${paying.view.bookingId}`}
          open={paying.open}
          view={paying.view}
          writes={writes}
          token={token}
          seam={seam}
          clock={clock}
          onClose={() => closeFrom(paying, pay !== null)}
          onPaid={() => onChanged(paying, pay !== null, CHANGES.bookingPaid)}
          onWaiting={(waiting) => onChanged(paying, pay !== null, waiting, 'info')}
          onStale={refresh}
        />
      ) : null}
    </div>
  )
}

type DetailProps = {
  /** How the card's picture is asked for once the booking is read (app/checkout/confirmation/actions.ts). */
  askPictures: AskPictures
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
  /** W92e: Resend waiver email's press; a story gives its own. */
  writes?: AccountWrites
}

/**
 * One session booking in the account (W92a), by its id from the address. W92l: `addOns`, the add-ons on sale, read with
 * the page (lib/book/read.ts); with none (or none that could be read) there is no Add Add-on to offer.
 */
export function AccountBooking({
  bookingId,
  askPictures,
  token,
  ask = ACCOUNT_ASKS.booking,
  writes = ACCOUNT_WRITES,
  addOns = NONE_ON_SALE,
  reads,
  today,
  seam,
  clock,
}: DetailProps & { bookingId: string; ask?: AccountAsks['booking']; addOns?: readonly BookAddOn[] } & Pick<ChangeProps, 'reads' | 'today' | 'seam' | 'clock'>) {
  const { state, retry, refresh } = useAccountRead((login) => ask(login, bookingId), `booking:${bookingId}`, token)
  const addOnsView = state.status === 'answer' && addOns.length > 0 ? addOnsOf(state.answer) : null
  const view = state.status === 'answer' ? bookingDetail(state.answer, addOnsView !== null) : null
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
      refresh={refresh}
      view={view}
      cancel={state.status === 'answer' ? bookingCancelOf(state.answer) : null}
      footnote={state.status === 'answer' ? bookingNoteOf(state.answer, ACCOUNT_PRESSES, addOnsView?.until ?? null) : null}
      addOns={addOnsView}
      onSale={addOns}
      addGuest={state.status === 'answer' ? addGuestOf(state.answer) : null}
      move={state.status === 'answer' ? moveOf(state.answer) : null}
      pay={state.status === 'answer' ? payBookingOf(state.answer) : null}
      reads={reads}
      today={today}
      seam={seam}
      clock={clock}
      askPictures={askPictures}
      token={token}
      writes={writes}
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
  writes = ACCOUNT_WRITES,
}: DetailProps & { eventBookingId: string; askIntro: AskEventIntro; ask?: AccountAsks['eventBooking'] }) {
  const { state, retry, refresh } = useAccountRead((login) => ask(login, eventBookingId), `event-booking:${eventBookingId}`, token)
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
      refresh={refresh}
      view={view}
      cancel={state.status === 'answer' ? eventCancelOf(state.answer) : null}
      footnote={state.status === 'answer' ? eventNoteOf(state.answer) : null}
      askPictures={askPictures}
      token={token}
      writes={writes}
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

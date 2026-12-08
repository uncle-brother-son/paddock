'use client'

import { Fragment, useEffect, useRef, useState } from 'react'

import { BookingDetailCard } from '@/components/components/cards/BookingDetailCard'
import { ToastHost, useToast, type ToastMessage } from '@/components/components/feedback/Toast'
import { BackLink } from '@/components/ui/navigation/BackLink'
import { TextLink, type TextLinkRoom } from '@/components/ui/TextLink'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { bookingDetail, eventBookingDetail, pictureAskOf, pictureFor, resendWaiverWords, waiverNoteWords, type BookingDetailView, type WaiverResendView } from '@/lib/account/bookings'
import { bookingCancelOf, bookingNoteOf, cancelCallsOf, cancelledToast, eventCancelOf, eventNoteOf, type CancelDoneView, type CancelView, type NoteView } from '@/lib/account/cancel'
import { SECTION_PAGES } from '@/lib/account/sections'
import { ACCOUNT_DETAILS_COPY, ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'
import { ACCOUNT_WRITES, type AccountWrites } from '@/lib/account/writes'
import type { AskPictures } from '@/lib/confirmation/pictures'

import { AddToCalendar, Fault, focusHeading, HeadingKeepsFocus, Loading, PagePress, PressLink, SecondaryLink } from './account-parts'
import { CancelPopup } from './CancelPopup'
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

/**
 * W92fg2 (WQ218): the note's words, the note's own text as before, a part with an address a link in running text (Link
 * 12 in the note's Copy 12: "contact us"), with its keyboard ring 1px out as RichText's links have (WQ189). W92y
 * (WQ218): the link reads as running text, single spaces either side ("Please contact us if"): room is added only where
 * a letter touches it (2px before; after, 4px before a full stop or comma, 2px otherwise), never beside a space, which
 * already keeps the ring off the letters.
 */
function NoteWords({ note }: { note: NoteView }) {
  return note.map((part, index) =>
    part.href ? (
      <TextLink key={`${index}:${part.words}`} href={part.href} size={12} room={noteLinkRoom(note[index - 1]?.words, note[index + 1]?.words)}>
        {part.words}
      </TextLink>
    ) : (
      <Fragment key={`${index}:${part.words}`}>{part.words}</Fragment>
    )
  )
}

/** The room beside a note's link, from the words before and after it (none at the start or end, or beside a space). */
function noteLinkRoom(before = '', after = ''): TextLinkRoom {
  const letterBefore = /\S$/.test(before)
  const letterAfter = /^\S/.test(after)
  return { before: letterBefore ? 2 : 0, after: !letterAfter ? 0 : /^[.,]/.test(after) ? 4 : 2 }
}

/** W92f: the page's Cancel press while it is offered (lib/account/cancel.ts), and the note under the card's buttons. */
type CancelProps = {
  cancel: CancelView | null
  footnote: NoteView | null
  /** Reads the booking again with the page left as it is meanwhile: after a cancel, or when the popup finds it changed. */
  refresh: () => void
}

/**
 * Figma "Booking detail" and "Event booking" (Upcoming 1060:7473 / 1061:7499, Past 1122:14962 / 1315:28218; on a phone
 * 1176:15739, 1176:15873 / 1176:16239, 1315:28460), inside AccountShell: the BackLink, 32px on the BookingDetailCard.
 * Its buttons here are Add to calendar (upcoming), Cancel (W92f) and View Order, in Figma's order; Move, Add add-ons and
 * Add Guest are drawn too and come with their own slices (W92a scope). W92e: the WaiverNote with Resend waiver email,
 * under Who's coming, and its toast. The states Figma doesn't draw (being read, not found, no answer) keep the BackLink,
 * with a heading for a screen reader. W92e4: once read, the card's heading takes the focus from that one if it had it
 * (HeadingKeepsFocus).
 *
 * W92f: Cancel opens the Cancel booking popup (CancelPopup). Once the cancel has gone through the popup closes, the
 * toast says what came back, the booking is read again (the page as it was until the answer comes: then Cancelled, with
 * what came back under Payment) and the card's heading takes the focus (the Cancel button that had it goes). The toast
 * host is outside the card, so it stays while the booking is read again. W92fg2 (WQ218): once only its cut-off stops
 * Cancel, the note in the same place says it can no longer be cancelled online, "contact us" a link to the Contact page.
 */
function DetailPage({
  words,
  state,
  retry,
  refresh,
  view,
  cancel,
  footnote,
  askPictures,
  token,
  writes,
}: PressProps &
  CancelProps & { words: DetailWords; state: AccountReadState<unknown>['status']; retry: () => void; view: BookingDetailView | null; askPictures: AskPictures }) {
  const pictures = useCardPictures(view ? pictureAskOf([view]) : null, askPictures)
  const { toast, show, close } = useToast()
  const page = useRef<HTMLDivElement>(null)

  // W92f: the cancel the popup is for, kept while it slides away (the page's own goes once the booking is cancelled).
  // The popup is drawn, shut, while the page offers Cancel, so it rises when pressed.
  const [cancelling, setCancelling] = useState<CancelView | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  const popupFor = cancelling ?? cancel
  // Once cancelled, the card's heading takes the focus: after the popup has given it back to the Cancel button (the
  // popup's own closing, an effect of the popup's: React runs those before the page's), which goes once read again. The
  // same when the popup closes after the page has stopped offering Cancel (a refusal read the booking again): the button
  // it would give the focus back to has gone.
  const [headingTurn, setHeadingTurn] = useState(0)
  useEffect(() => {
    if (headingTurn === 0) return
    const heading = page.current?.querySelector('h1')
    if (heading) focusHeading(heading)
  }, [headingTurn])
  // And when the Cancel button goes as the booking is read again (no longer offered: the popup found it changed) with
  // the focus on it, the focus goes to the card's heading rather than being lost.
  const offered = cancel !== null
  const wasOffered = useRef(offered)
  useEffect(() => {
    const went = wasOffered.current && !offered
    wasOffered.current = offered
    if (!went || (document.activeElement !== null && document.activeElement !== document.body)) return
    const heading = page.current?.querySelector('h1')
    if (heading) focusHeading(heading)
  }, [offered])
  const onCancelled = (done: CancelDoneView) => {
    setCancelOpen(false)
    setHeadingTurn((turn) => turn + 1)
    if (cancelling) show({ tone: 'success', words: cancelledToast(cancelling.kind, done) })
    refresh()
  }
  const onCloseCancel = () => {
    setCancelOpen(false)
    if (!offered) setHeadingTurn((turn) => turn + 1)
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
              people: view.waiverResends.length > 0 ? <WaiverNote resends={view.waiverResends} event={view.type === 'event'} token={token} writes={writes} show={show} /> : null,
            }}
            actions={
              view.calendar || cancel || view.order ? (
                <>
                  {view.calendar ? <AddToCalendar facts={view.calendar} /> : null}
                  {cancel ? (
                    <PagePress
                      onPress={() => {
                        setCancelling(cancel)
                        setCancelOpen(true)
                      }}
                    >
                      {cancel.button}
                    </PagePress>
                  ) : null}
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
      {popupFor ? (
        <CancelPopup
          // A popup of its own for each booking: its press keys are that booking's.
          key={`${popupFor.kind}:${popupFor.id}`}
          open={cancelOpen}
          view={popupFor}
          calls={cancelCallsOf(writes, popupFor)}
          token={token}
          onClose={onCloseCancel}
          onCancelled={onCancelled}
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

/** One session booking in the account (W92a), by its id from the address. */
export function AccountBooking({ bookingId, askPictures, token, ask = ACCOUNT_ASKS.booking, writes = ACCOUNT_WRITES }: DetailProps & { bookingId: string; ask?: AccountAsks['booking'] }) {
  const { state, retry, refresh } = useAccountRead((login) => ask(login, bookingId), `booking:${bookingId}`, token)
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
      refresh={refresh}
      view={view}
      cancel={state.status === 'answer' ? bookingCancelOf(state.answer) : null}
      footnote={state.status === 'answer' ? bookingNoteOf(state.answer) : null}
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

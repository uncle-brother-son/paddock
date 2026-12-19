'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { BookSessions } from '@/components/modules/booking/BookSessions'
import { PANEL_BELOW, PANEL_INSET, STEP_ROW } from '@/components/modules/booking/columns'
import { useDaySessions } from '@/components/modules/booking/useDaySessions'
import { Overlay } from '@/components/ui/media/Overlay'
import { usePopup } from '@/components/ui/usePopup'
import type { MoveTo, MoveView } from '@/lib/account/booking-changes'
import { ACCOUNT_BOOKING_CHANGE_COPY as WORDS } from '@/lib/account/words'
import { BOOK_READS, type BookReads } from '@/lib/book/api'
import { londonToday, monthOf } from '@/lib/book/book'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'

type ChoiceProps = {
  view: MoveView
  /** The day it opens on: the booking's own, or the day chosen when the popup is gone back from. */
  openOn: string
  /** The sessions' reads: the site's public routes, as the booking panel's; a story gives its own. */
  reads: BookReads
  onMove: (to: MoveTo) => void
  onClose: () => void
}

/**
 * What the panel holds while it is open: the calendar and the day's public sessions, read as the booking panel reads
 * them, each time a day is chosen. Nothing is asked of the customer's own account here: what moving to a session would
 * cost them, or why they can't, is the Worker's answer to the popup (MoveConfirmPopup).
 */
function MoveChoice({ view, openOn, reads, today, onMove, onClose }: ChoiceProps & { today: string }) {
  const router = useRouter()
  const [day, setDay] = useState(openOn)
  const [month, setMonth] = useState(monthOf(openOn))
  const { sessions, mostPeople } = useDaySessions(reads, day)

  // How far the calendar goes: the month of the last day sessions are made for, and never short of the day it opens on.
  const thisMonth = monthOf(today)
  const [lastMonth, setLastMonth] = useState(monthOf(openOn))
  useEffect(() => {
    const stop = new AbortController()
    void reads.days(thisMonth, stop.signal).then((answer) => {
      const last = answer?.lastDay ? monthOf(answer.lastDay) : null
      if (!stop.signal.aborted && last) setLastMonth((now) => (last > now ? last : now))
    })
    return () => stop.abort()
  }, [reads, thisMonth])

  return (
    // The booking panel's sessions step (components/modules/booking/BookingPanel.tsx): from 768px one row as tall as the
    // panel, each side scrolling by itself; on a phone one column that scrolls as a whole.
    <div data-move="choice" data-lenis-prevent="" className={`page-grid min-h-0 flex-1 content-start gap-y-32 overflow-y-auto pb-32 ${STEP_ROW}`}>
      <BookSessions
        today={today}
        month={month}
        firstMonth={thisMonth}
        lastMonth={lastMonth}
        onMonth={setMonth}
        day={day}
        onDay={setDay}
        sessions={sessions}
        mostPeople={mostPeople}
        moving={{ title: WORDS.movingTitle, words: view.notice, current: view.sessionId, people: view.people, onMove }}
        // The account bar's Log out goes home first, over an account page, as the account's own does.
        onLeave={(address) => {
          onClose()
          router.push(address, { transitionTypes: PAGE_TRANSITION_TYPES })
        }}
      />
    </div>
  )
}

/**
 * W92m: the panel Move Booking opens over the booking's own page (02 Designs - Stage 1: 1174:15819, its panel 1174:13345,
 * "BookingPanel" Step=move; on a phone 1177:20136): the booking panel's sessions step, with a card that says which booking
 * is moving and what moves with it, "Current" on the session it is on, and Move here on every other, which opens the popup
 * (MoveConfirmPopup, through MoveChange.tsx). It opens on the booking's own day, whose "Current" row says where it is now.
 * Public sessions only, without the Public / Private toggle Figma draws (WQ248).
 *
 * It opens and closes as the add-ons panel does (AddOnsPanel: up from below over the long duration with its shade, a layer
 * of its own inside the page), and by the same popup rules (usePopup): focus moves to Close, the page behind is inert and
 * doesn't scroll; Esc, Close and the shade close it; focus goes back to what opened it. It is as far inside the window's
 * edges as the booking panel is: 12px, or 24px where its rows are one line (W120, WQ410: PANEL_INSET).
 */
export function MovePanel({ open, today, reads = BOOK_READS, ...choice }: Omit<ChoiceProps, 'reads'> & { open: boolean; reads?: BookReads | undefined; today?: string | undefined }) {
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  usePopup({ open, onClose: choice.onClose, popup: panel, firstFocus: close })

  // Each opening is made afresh, with the clock's own day, and what it held stays while it slides away (state adjusted as
  // it is drawn, as the booking panel's).
  const [visit, setVisit] = useState(open ? 1 : 0)
  const [wasOpen, setWasOpen] = useState(open)
  const [now, setNow] = useState(() => today ?? londonToday())
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setVisit(visit + 1)
      setNow(today ?? londonToday())
    }
  }

  return (
    <div data-frame-popup="" data-move="host" className="pointer-events-none fixed inset-0 z-30">
      {/* The shade is drawn here; a press on it lands on the layer above it, which closes the panel as the shade would. */}
      <Overlay open={open} opening="duration-long" />
      <div data-move="layer" className={`absolute inset-0 z-30 overflow-hidden ${open ? 'pointer-events-auto' : ''}`} onClick={(event) => event.target === event.currentTarget && choice.onClose()}>
        <div
          ref={panel}
          role="dialog"
          aria-modal="true"
          aria-label={WORDS.movePanel}
          data-theme="dark"
          data-move="panel"
          // Shut, it waits just below the window; shown at once on opening, so Close can take the focus, and hidden once it has slid away.
          className={`absolute ${PANEL_INSET} flex flex-col overflow-clip rounded-s bg-surface-primary pt-64 duration-long ease-smooth md:pt-80 ${open ? 'visible translate-y-0 transition-[translate]' : `invisible ${PANEL_BELOW} transition-[translate,visibility]`}`}
        >
          {/* Its words are its name: "Close". Outside what scrolls, so it stays put. W92z2 (the W92z audit's M-a11y 7): the
              first thing in the panel, as it is the first to have the focus: Tab then goes on into the panel (it was the
              last, so Tab left the page), and a screen reader reads it first. Placed by itself, it stands where it stood. */}
          <button ref={close} type="button" onClick={choice.onClose} className={`absolute top-24 right-16 md:top-12 md:right-12 ${FRAME_BUTTON}`}>
            <Icon name="close" />
            <FrameButtonLabel>{WORDS.close}</FrameButtonLabel>
          </button>
          {visit > 0 ? <MoveChoice key={visit} {...choice} reads={reads} today={now} /> : null}
        </div>
      </div>
    </div>
  )
}

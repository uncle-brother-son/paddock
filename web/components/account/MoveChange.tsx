'use client'

import { useState } from 'react'

import { moveCallsOf, moveFrom, type MoveView } from '@/lib/account/booking-changes'
import { ACCOUNT_BOOKING_CHANGE_COPY as WORDS } from '@/lib/account/words'
import type { BookReads } from '@/lib/book/api'
import { londonDay } from '@/lib/dates'

import type { BookingChangeProps } from './AddOnsChange'
import { ChangePayPopup } from './ChangePayPopup'
import { MoveConfirmPopup } from './MoveConfirmPopup'
import { MovePanel } from './MovePanel'
import { loginToken } from './useAccountPress'

type MoveChangeProps = Omit<BookingChangeProps, 'onPaid'> & {
  view: MoveView
  /** The page still offers the move (the booking read again may not). */
  canChoose: boolean
  /** The sessions' reads and London's day: the site's, unless a story gives its own. */
  reads?: BookReads | undefined
  today?: string | undefined
  /** The booking is moved, to a session that starts then: the page closes the popup, says so and reads the booking again. */
  onMoved: (startsAt: string) => void
}

/**
 * W92m: Move Booking, from the booking page's button: Figma's panel with the sessions (MovePanel), then the popup that says
 * what moving to the one chosen comes to (MoveConfirmPopup), then, when it costs something, the pay step every change
 * shares (ChangePayPopup, WQ240). Back goes one step back each time: from paying to the popup, asked afresh, and from the
 * popup to the panel, on the day chosen. Close, from any of them, leaves the booking as it is; opened again, it starts on
 * the booking's own day.
 *
 * The three never stand open together, so the focus goes from one to the next as it does for the add-ons (AddOnsChange).
 * Both popups are there, shut, from the start, so each rises as it opens.
 */
export function MoveChange({ open, view, canChoose, reads, today, writes, token = loginToken, seam, clock, onClose, onMoved, onWaiting, onStale }: MoveChangeProps) {
  const [step, setStep] = useState<'choose' | 'confirm' | 'pay'>('choose')
  const [to, setTo] = useState(() => moveFrom(view))
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setStep('choose')
      setTo(moveFrom(view))
    }
  }
  return (
    <>
      <MovePanel
        open={open && step === 'choose'}
        view={view}
        openOn={londonDay(to.startsAt) ?? view.day}
        reads={reads}
        today={today}
        onMove={(chosen) => {
          setTo(chosen)
          setStep('confirm')
        }}
        onClose={onClose}
      />
      <MoveConfirmPopup
        open={open && step === 'confirm'}
        view={view}
        to={to}
        canChoose={canChoose}
        writes={writes}
        token={token}
        onPay={() => setStep('pay')}
        onMoved={onMoved}
        onBack={() => setStep('choose')}
        onClose={onClose}
        onStale={onStale}
      />
      <ChangePayPopup
        open={open && step === 'pay'}
        title={WORDS.moveTitle}
        change={{ note: WORDS.moveNote, confirm: WORDS.movePay }}
        calls={moveCallsOf(writes, view, to.id)}
        seam={seam}
        token={token}
        clock={clock}
        onPaid={() => onMoved(to.startsAt)}
        onWaiting={onWaiting}
        onStale={onStale}
        onClose={onClose}
        onBack={() => setStep('confirm')}
      />
    </>
  )
}

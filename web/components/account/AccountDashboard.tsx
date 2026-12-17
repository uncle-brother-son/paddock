'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

import { AttentionCard } from '@/components/components/cards/AttentionCard'
import { DetailRow } from '@/components/components/cards/DetailRow'
import { PurchaseCard } from '@/components/components/cards/PurchaseCard'
import { Stat } from '@/components/components/cards/Stat'
import { EmptyState } from '@/components/components/feedback/EmptyState'
import { ToastHost, useToast, type ToastTone } from '@/components/components/feedback/Toast'
import { useAccount } from '@/components/frame/useAccount'
import { SecondaryButton } from '@/components/ui/buttons/Button'
import { BusyNote } from '@/components/ui/Spinner'
import type { CustomerCardSaveOutput, CustomerMembership, CustomerPaymentRetryOutput } from '@/contracts/customer-account'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import type { PayBookingView } from '@/lib/account/booking-changes'
import { pictureAskOf, pictureFor } from '@/lib/account/bookings'
import { cardRecurringOf, cardSavedToast, UPDATE_CARD_ONLY, type CardPopupMode, type CardPopupTurn } from '@/lib/account/card'
import { cardPaidToast, cardPaidTone } from '@/lib/account/card-pay'
import type { ChangePayClock } from '@/lib/account/change-pay'
import { DASHBOARD_PRESSES, dashboardView, type AttentionActionView, type DashboardCardView, type DashboardPresses } from '@/lib/account/dashboard'
import { keepPressOf, membershipKeptToast } from '@/lib/account/membership-cancel'
import { ACCOUNT_BOOKING_CHANGE_COPY, ACCOUNT_BOOKINGS_COPY as BOOKINGS, ACCOUNT_MEMBERSHIP_CANCEL_COPY as CANCEL_WORDS, ACCOUNT_DASHBOARD_COPY as COPY, saidWithoutDots } from '@/lib/account/words'
import { ACCOUNT_WRITES, type AccountWrites } from '@/lib/account/writes'
import type { PaymentSeam } from '@/lib/checkout/payment-seam'
import type { PurchaseCardView } from '@/lib/confirmation/order'
import type { AskPictures, OrderPictures } from '@/lib/confirmation/pictures'
import { BOOK_ADDRESS } from '@/lib/sanity/links'

import { AddToCalendar, Fault, focusHeading, Loading, pressHasGone, SecondaryLink } from './account-parts'
import { CardPopup } from './CardPopup'
import { PayBookingPopup } from './PayBookingPopup'
import { failedToast, useAccountPress } from './useAccountPress'
import { useAccountRead, useCardPictures } from './useAccountRead'

// W92d: the account's Dashboard (Figma 02 Designs - Stage 1: Dashboard (Full) 1080:7833, on a phone 1231:25956;
// Dashboard (Sparse) 1231:27378, 1231:28363). What each part says is lib/account/dashboard.ts's, from the Worker's one
// read; this only lays it out as drawn. W92g: Membership ending's Keep my membership is sent from here, with its toast.
// W92h: a failed payment's Update card and a card expiring's Replace card open the Update card popup (CardPopup).
// W92i: each as its own press says to open it (lib/account/card.ts): a failed payment's also offers to pay the renewal.
// W92n: a Payment needed booking's Pay now opens its pay popup, the one its own page opens (PayBookingPopup).

/** W92g: Keep my membership, as the page gives it: sent at once; `busy`, the press on its way (W92e2: the others wait). */
type KeepPress = { onKeep: (membershipId: string) => void; busy: string | null }

/**
 * An AttentionCard's button: Book a Session (a link); Keep my membership (W92g), its button showing the loading ring
 * while it is on its way; Update card and Replace card (W92h), which open the page's card popup (`onCard`; W92i: as the
 * press itself says to open it); or Pay now (W92n), which opens the pay popup of the booking its item names (`onPay`).
 */
function AttentionAction({ action, keep, onCard, onPay }: { action: AttentionActionView; keep: KeepPress; onCard: (opens: CardPopupTurn) => void; onPay: (booking: PayBookingView) => void }) {
  if (action.kind === 'link') return <SecondaryLink href={action.href}>{action.label}</SecondaryLink>
  if (action.kind === 'keep') {
    const busy = keep.busy === keepPressOf(action.membershipId)
    return (
      <>
        <SecondaryButton onClick={() => keep.onKeep(action.membershipId)} loading={busy} ring disabled={keep.busy !== null && !busy}>
          {action.label}
        </SecondaryButton>
        <BusyNote busy={busy} words={CANCEL_WORDS.keeping} />
      </>
    )
  }
  // W92z2 (the W92z audit's N-screens 6): "Update card (••••1234)" is said "Update card ending 1234"; drawn as it was.
  const said = saidWithoutDots(action.label)
  return (
    <SecondaryButton onClick={() => (action.kind === 'card' ? onCard(action.opens) : onPay(action.booking))} disabled={keep.busy !== null} {...(said ? { 'aria-label': said } : {})}>
      {action.label}
    </SecondaryButton>
  )
}

/** Your next visit and Your next event: the lists' own card (PurchaseCard Summary=yes), with Add to calendar and its View button. */
function VisitCard({ card, pictures }: { card: PurchaseCardView; pictures: OrderPictures }) {
  const { calendar, account } = card
  return (
    <PurchaseCard
      summary
      titleAs="h3"
      card={card}
      picture={pictureFor(card.pictureOf, pictures)}
      actions={
        <>
          {calendar ? <AddToCalendar facts={calendar} /> : null}
          {account ? <SecondaryLink href={account.href}>{account.label}</SecondaryLink> : null}
        </>
      }
    />
  )
}

/**
 * Your Info and Your Preferences (InfoCard, PreferencesCard): on Surface/Card with 4px corners and 16px all round, its
 * parts 16px apart: the title (Label 12), the SummaryList (DetailRows 8px apart: the name at the left, the value at the
 * right) and its Edit button (Type=secondary, Big=No), which goes to the section's page. Side by side the two are one
 * height, their Edit buttons level at the foot (Figma's Full: five rows beside four).
 */
function SummaryCard({ card, name }: { card: DashboardCardView; name: 'info' | 'preferences' }) {
  const id = `dashboard-${name}`
  return (
    <section aria-labelledby={id} data-dashboard-card={name} className="flex min-w-0 flex-1 flex-col items-start gap-16 rounded-s bg-surface-card p-16">
      <h2 id={id} className="text-label-12 text-text-primary">
        {card.title}
      </h2>
      <ul data-summary-list={name} className="flex w-full flex-col gap-8">
        {card.rows.map((row) => (
          <DetailRow key={row.key} label={row.label} status={null} value={row.value} />
        ))}
      </ul>
      {card.edit ? (
        <div className="mt-auto max-w-full">
          <SecondaryLink href={card.edit.href}>{card.edit.label}</SecondaryLink>
        </div>
      ) : null}
    </section>
  )
}

/** A section of the page: its heading in Label 12, 16px on what it holds. */
function DashboardSection({ name, title, children }: { name: string; title: string; children: ReactNode }) {
  const id = `dashboard-${name}`
  return (
    <section aria-labelledby={id} data-dashboard-section={name} className="flex flex-col gap-16">
      <h2 id={id} className="text-label-12 text-text-primary">
        {title}
      </h2>
      {children}
    </section>
  )
}

const isCard = (card: PurchaseCardView | null): card is PurchaseCardView => card !== null

type DashboardProps = {
  /** How the next visit's and event's pictures are asked for once read (app/checkout/confirmation/actions.ts). */
  askPictures: AskPictures
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
  /** Which presses are built (lib/account/presses.ts); a story turns them on to show the buttons as drawn. */
  presses?: DashboardPresses
  ask?: AccountAsks['dashboard']
  /** W92g: Keep my membership's press; a story gives its own. */
  writes?: AccountWrites
  /** W92h: Stripe for the card popup (the checkout's, lib/checkout/stripe.ts), and W92n's pay popup; a story gives a fake. */
  cardSeam?: PaymentSeam
  /** W92n: the time a payment for a booking is asked about; a story gives its own. */
  clock?: ChangePayClock
}

/**
 * The Dashboard (W85; W92d), inside AccountShell, a column 24px apart: the greeting "Hey Bob" (H1); the StatList (a Stat
 * for the store credit, each running membership and each pass to use, 8px apart: a row of thirds when the page is 720
 * or wider, a column under it); Needs your attention (an AttentionCard each, 8px apart, payment problems first); Your next
 * visit (or, with nothing booked, an EmptyState with Book a session: backend log 28); Your next event; Your Info and
 * Your Preferences (side by side, halves 8px apart, from 720; one under the other under it). A section with nothing to
 * show is left out. Not drawn: the read's states.
 *
 * W92g: Membership ending's Keep my membership is sent at once: "Membership kept" in the toast and the Dashboard read
 * again (the item goes); a refusal is the Worker's words in the toast (read again: it isn't as shown), no answer the
 * page's own (pressed again, it keeps its key). When the item goes with the focus on its button, the greeting takes the
 * focus, by script only, rather than the page losing it.
 *
 * W92h: a failed payment's Update card and a card expiring's Replace card open the Update card popup (CardPopup; one for
 * the page, drawn shut while an item offers it). Once the card is saved the popup closes, the toast says so ("Card
 * replaced") and the Dashboard is read again (a card that was expiring is no longer listed). Apple Pay is told of the
 * renewal that comes soonest (lib/account/card.ts).
 *
 * W92i (WQ224): a failed payment's popup also offers to pay the renewal ("Save card and pay £45", or "Pay £45" with the
 * saved card; CardPopup). Paid, the popup closes, the toast says "Payment made. Your membership is active again." (the
 * Worker's words in its place while the payment is still being confirmed, in gold: WQ251) and the Dashboard is read again
 * (the item goes). With no card named, the popup opens as Add card ("Card added").
 *
 * W92i2 (the batch 3 review's S3): the card popup stays the page's whatever becomes of the Dashboard's read behind it.
 * A payment with no answer has the Dashboard read again; when that fails too, the page says it couldn't be read, under
 * the popup, which keeps its words, the focus and its press's key (pressed again, the Worker answers what it did).
 * Closed with the button that opened it gone, the greeting takes the focus, rather than the page losing it.
 *
 * W92n (WQ241; not drawn, G8): a Payment needed booking's Pay now opens its pay popup here, as Update card opens its own
 * (PayBookingPopup, as the booking's page has it). Paid for, the popup closes, the toast says "Booking confirmed" and the
 * Dashboard is read again (the item goes); the same while its payment is still being confirmed, in the pay step's words
 * and in gold rather than with the tick (WQ249).
 * The popup stays through a read behind it, and the focus goes to the greeting, by the card popup's own rules.
 */
export function AccountDashboard({ askPictures, token, presses = DASHBOARD_PRESSES, ask = ACCOUNT_ASKS.dashboard, writes = ACCOUNT_WRITES, cardSeam, clock }: DashboardProps) {
  const { state: account } = useAccount()
  const { state, retry, refresh } = useAccountRead(ask, 'dashboard', token)
  const view = state.status === 'answer' ? dashboardView(state.answer, presses) : null
  const pictures = useCardPictures(view ? pictureAskOf([view.nextVisit, view.nextEvent].filter(isCard)) : null, askPictures)
  const { toast, show, close } = useToast()
  const keepPress = useAccountPress(token)
  const [cardOpen, setCardOpen] = useState(false)
  const page = useRef<HTMLDivElement>(null)

  // The items needing attention, once read (null while being read).
  const items = view ? view.attention.map((item) => item.key).join(' ') : null
  const before = useRef(items)
  useEffect(() => {
    const was = before.current
    before.current = items
    // Only a change between two answers (an item gone after a press), not the first answer arriving.
    if (was === null || items === null || was === items) return
    if (document.activeElement !== null && document.activeElement !== document.body) return
    const heading = page.current?.querySelector('h1')
    if (heading) focusHeading(heading)
  }, [items])

  const keep: KeepPress = {
    busy: keepPress.busy,
    onKeep: (membershipId) =>
      void (async () => {
        const result = await keepPress.send(keepPressOf(membershipId), membershipId, (login, key) => writes.membershipKeep(login, key, membershipId))
        if (result === null) return
        if (result.kind === 'done') {
          show({ tone: 'success', words: membershipKeptToast(result.answer) })
          return refresh()
        }
        show(failedToast(result, CANCEL_WORDS.keepNoAnswer))
        if (result.kind === 'refused' || result.kind === 'stuck') refresh()
      })(),
  }

  // W92h: the card popup, while an item offers Update card or Replace card (drawn shut, so it rises when pressed); and
  // from its first opening on, so it slides away whole when the save takes the item that offered it off the page.
  const offersCard = (view?.attention ?? []).some((item) => item.action?.kind === 'card')
  const [cardUsed, setCardUsed] = useState(false)
  // W92i2 (the batch 3 review's S3): and whatever the read's state from then on. A payment with no answer has the
  // Dashboard read again behind the open popup; when that read fails too, the page's parts go and the popup stays,
  // with its words, the focus and its press's key. What Apple Pay is told of the renewals is then the last answer's
  // (kept as the page is drawn: React's way for something that follows what it is given).
  const [answered, setAnswered] = useState<CustomerMembership[] | null>(null)
  if (state.status === 'answer' && state.answer.memberships !== answered) setAnswered(state.answer.memberships)
  /** W92i: what the card popup was last opened as (the pressed item's own: Add card or Update card, and its failed renewal to pay). */
  const [cardTurn, setCardTurn] = useState<CardPopupTurn>(UPDATE_CARD_ONLY)
  /** W92i2: the press that opened the popup that is open, the card's or a booking's (what had the focus as it was pressed). */
  const opener = useRef<Element | null>(null)
  const openCard = (opens: CardPopupTurn) => {
    opener.current = document.activeElement
    setCardUsed(true)
    setCardTurn(opens)
    setCardOpen(true)
  }
  // W92i2: a popup closes. When the button that opened it has gone (the Dashboard couldn't be read again behind it, or
  // read again no longer lists its item), the greeting takes the focus, by script only, rather than the page losing it.
  // After the popup's own closing, which gives the focus back to what opened it (React runs the popup's effects before
  // the page's).
  const [greetingTurn, setGreetingTurn] = useState(0)
  useEffect(() => {
    if (greetingTurn === 0) return
    const heading = page.current?.querySelector('h1')
    if (heading) focusHeading(heading)
  }, [greetingTurn])
  const popupClosed = () => {
    const press = opener.current
    opener.current = null
    if (pressHasGone(press)) setGreetingTurn((now) => now + 1)
  }
  const closeCard = () => {
    setCardOpen(false)
    popupClosed()
  }
  // `mode`: the popup it was opened as ("Card added" from Add card, the W92h report's noticed 5).
  const onCardSaved = (saved: CustomerCardSaveOutput, mode: CardPopupMode) => {
    closeCard()
    show({ tone: 'success', words: cardSavedToast(mode, saved) })
    refresh()
  }
  // W92i: the failed renewal was paid from the popup: it closes, the toast says so, and the Dashboard is read again (the item goes).
  const onCardPaid = (paid: CustomerPaymentRetryOutput) => {
    closeCard()
    show({ tone: cardPaidTone(paid), words: cardPaidToast(paid) })
    refresh()
  }

  // W92n: the pay popups, one for each booking with a Pay now (its press keys are that booking's), each drawn shut so it
  // rises when pressed; and the last one opened, whatever becomes of its item or of the read, as the card popup is kept.
  const [payFor, setPayFor] = useState<PayBookingView | null>(null)
  const [payOpen, setPayOpen] = useState(false)
  const toPay = (view?.attention ?? []).flatMap((item) => (item.action?.kind === 'pay' ? [item.action.booking] : []))
  const payPopups = payFor === null || toPay.some((booking) => booking.bookingId === payFor.bookingId) ? toPay : [...toPay, payFor]
  const openPay = (booking: PayBookingView) => {
    opener.current = document.activeElement
    setPayFor(booking)
    setPayOpen(true)
  }
  const closePay = () => {
    setPayOpen(false)
    popupClosed()
  }
  /** The booking is paid for, or its payment is still being confirmed (`info`: WQ249): the popup closes, the toast says which, and the Dashboard is read again (the item goes). */
  const onBookingPaid = (words: string, tone: ToastTone = 'success') => {
    closePay()
    show({ tone, words })
    refresh()
  }

  if (account.status !== 'signed_in') return null
  return (
    <>
      <div ref={page} data-account="dashboard" className="@container flex flex-col gap-24">
        <h1 className="text-h1 text-text-primary">{COPY.greeting(account.me.firstName)}</h1>

        {state.status === 'loading' ? <Loading words={COPY.loading} /> : null}
        {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}

        {view ? (
          <>
            {view.stats.length > 0 ? (
              <ul data-stat-list="" className="grid grid-cols-1 gap-8 @min-[720px]:grid-cols-3">
                {view.stats.map((stat) => (
                  <li key={stat.key} data-stat-kind={stat.kind} className="min-w-0">
                    <Stat title={stat.title} value={stat.value} notes={stat.notes} action={stat.link ? <SecondaryLink href={stat.link.href}>{stat.link.label}</SecondaryLink> : null} />
                  </li>
                ))}
              </ul>
            ) : null}

            {view.attention.length > 0 ? (
              <DashboardSection name="attention" title={COPY.needsAttention}>
                <ul data-attention-list="" className="flex flex-col gap-8">
                  {view.attention.map((item) => (
                    <li key={item.key}>
                      <AttentionCard kind={item.kind} title={item.title} message={item.message} action={item.action ? <AttentionAction action={item.action} keep={keep} onCard={openCard} onPay={openPay} /> : null} />
                    </li>
                  ))}
                </ul>
              </DashboardSection>
            ) : null}

            <DashboardSection name="next-visit" title={COPY.nextVisit}>
              {view.nextVisit ? (
                <VisitCard card={view.nextVisit} pictures={pictures} />
              ) : (
                // The booking panel, wherever the customer is (W77); the Bookings page's own words for nothing upcoming.
                <EmptyState title={BOOKINGS.noUpcomingBookings} body={BOOKINGS.bookingsShowHere} action={<SecondaryLink href={BOOK_ADDRESS}>{BOOKINGS.bookASession}</SecondaryLink>} />
              )}
            </DashboardSection>

            {view.nextEvent ? (
              <DashboardSection name="next-event" title={COPY.nextEvent}>
                <VisitCard card={view.nextEvent} pictures={pictures} />
              </DashboardSection>
            ) : null}

            <div data-info-and-preferences="" className="flex flex-col gap-8 @min-[720px]:flex-row">
              <SummaryCard card={view.info} name="info" />
              <SummaryCard card={view.preferences} name="preferences" />
            </div>
          </>
        ) : null}
      </div>
      {/* Outside the page's column (fixed at the window's top right, WQ210), so the column holds only the page's parts. */}
      <ToastHost toast={toast} onClose={close} />
      {answered && (offersCard || cardUsed) ? (
        <CardPopup
          open={cardOpen}
          mode={cardTurn.mode}
          pay={cardTurn.pay}
          takes={cardTurn.takes}
          recurring={cardRecurringOf(answered, window.location.origin)}
          calls={writes}
          seam={cardSeam}
          token={token}
          onClose={closeCard}
          onSaved={onCardSaved}
          onPaid={onCardPaid}
          onStale={refresh}
        />
      ) : null}
      {payPopups.map((booking) => (
        <PayBookingPopup
          key={booking.bookingId}
          open={payOpen && payFor?.bookingId === booking.bookingId}
          view={booking}
          writes={writes}
          token={token}
          seam={cardSeam}
          clock={clock}
          onClose={closePay}
          onPaid={() => onBookingPaid(ACCOUNT_BOOKING_CHANGE_COPY.bookingPaid)}
          onWaiting={(waiting) => onBookingPaid(waiting, 'info')}
          onStale={refresh}
        />
      ))}
    </>
  )
}

/**
 * An account section whose page comes with the Account brief (W85 builds the menu and its redirects only): its name,
 * for a screen reader, so the page has its heading.
 */
export function AccountSectionToCome({ label }: { label: string }) {
  return <h1 className="sr-only">{label}</h1>
}

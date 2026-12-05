'use client'

import type { ReactNode } from 'react'

import { AttentionCard } from '@/components/components/cards/AttentionCard'
import { DetailRow } from '@/components/components/cards/DetailRow'
import { PurchaseCard } from '@/components/components/cards/PurchaseCard'
import { Stat } from '@/components/components/cards/Stat'
import { EmptyState } from '@/components/components/feedback/EmptyState'
import { useAccount } from '@/components/frame/useAccount'
import { SecondaryButton } from '@/components/ui/buttons/Button'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { pictureAskOf, pictureFor } from '@/lib/account/bookings'
import { DASHBOARD_PRESSES, dashboardView, type AttentionActionView, type DashboardCardView, type DashboardPresses } from '@/lib/account/dashboard'
import { ACCOUNT_BOOKINGS_COPY as BOOKINGS, ACCOUNT_DASHBOARD_COPY as COPY } from '@/lib/account/words'
import type { PurchaseCardView } from '@/lib/confirmation/order'
import type { AskPictures, OrderPictures } from '@/lib/confirmation/pictures'
import { BOOK_ADDRESS } from '@/lib/sanity/links'

import { AddToCalendar, Fault, Loading, SecondaryLink } from './account-parts'
import { useAccountRead, useCardPictures } from './useAccountRead'

// W92d: the account's Dashboard (Figma 02 Designs - Stage 1: Dashboard (Full) 1080:7833, on a phone 1231:25956;
// Dashboard (Sparse) 1231:27378, 1231:28363). What each part says is lib/account/dashboard.ts's, from the Worker's one
// read; this only lays it out as drawn.

/** An AttentionCard's button: Book a Session (a link), or a press, shown once built, which does nothing yet. */
function AttentionAction({ action }: { action: AttentionActionView }) {
  return action.kind === 'link' ? <SecondaryLink href={action.href}>{action.label}</SecondaryLink> : <SecondaryButton>{action.label}</SecondaryButton>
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
}

/**
 * The Dashboard (W85; W92d), inside AccountShell, a column 24px apart: the greeting "Hey Bob" (H1); the StatList (a Stat
 * for the store credit, each running membership and each pass to use, 8px apart: a row of thirds when the page is 720
 * or wider, a column under it); Needs your attention (an AttentionCard each, 8px apart, payment problems first); Your next
 * visit (or, with nothing booked, an EmptyState with Book a session: backend log 28); Your next event; Your Info and
 * Your Preferences (side by side, halves 8px apart, from 720; one under the other under it). A section with nothing to
 * show is left out. Not drawn: the read's states.
 */
export function AccountDashboard({ askPictures, token, presses = DASHBOARD_PRESSES, ask = ACCOUNT_ASKS.dashboard }: DashboardProps) {
  const { state: account } = useAccount()
  const { state, retry } = useAccountRead(ask, 'dashboard', token)
  const view = state.status === 'answer' ? dashboardView(state.answer, presses) : null
  const pictures = useCardPictures(view ? pictureAskOf([view.nextVisit, view.nextEvent].filter(isCard)) : null, askPictures)
  if (account.status !== 'signed_in') return null
  return (
    <div data-account="dashboard" className="@container flex flex-col gap-24">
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
                    <AttentionCard kind={item.kind} title={item.title} message={item.message} action={item.action ? <AttentionAction action={item.action} /> : null} />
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
  )
}

/**
 * An account section whose page comes with the Account brief (W85 builds the menu and its redirects only): its name,
 * for a screen reader, so the page has its heading.
 */
export function AccountSectionToCome({ label }: { label: string }) {
  return <h1 className="sr-only">{label}</h1>
}

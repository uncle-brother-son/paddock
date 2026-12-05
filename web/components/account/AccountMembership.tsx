'use client'

import { Fragment } from 'react'

import { DetailRow } from '@/components/components/cards/DetailRow'
import { EmptyState } from '@/components/components/feedback/EmptyState'
import { Button, ButtonLabel, SecondaryButton, SMALL_PRIMARY_BUTTON } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import { StatusTag } from '@/components/ui/tags/StatusTag'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { accountMembershipCards, membershipHeading, type MembershipActionView, type MembershipCardView, type MembershipPeriodView, type MembershipRowView } from '@/lib/account/membership'
import { MEMBERSHIP_PRESSES, type MembershipPresses } from '@/lib/account/presses'
import { ACCOUNT_MEMBERSHIP_COPY as COPY } from '@/lib/account/words'

import { Fault, Loading, SecondaryLink } from './account-parts'
import { useAccountRead } from './useAccountRead'

// W92c: the account's Membership page (Figma 02 Designs - Stage 1: Membership 1062:7645, on a phone 1090:16369; Ended
// 1185:24289, 1185:24428) and its MembershipCard (04 Components 1104:19510, seven states). What each card says is
// lib/account/membership.ts's, from the Worker's read; this only lays it out as drawn.

/**
 * Figma's CardHeader inside a card's section: its title in Label 12 Text/Primary, as wide as it can be, and its
 * StatusTag at the right, 8px from it, both centred on the line ("Session credits | 2 of 4 left").
 */
function TitleWithTag({ title, tag, level }: { title: string; tag: string; level: 'h2' | 'h3' | 'h4' }) {
  const Heading = level
  return (
    <div className="flex items-center gap-8">
      <Heading className="min-w-0 flex-1 text-label-12 text-text-primary">{title}</Heading>
      <StatusTag className="shrink-0">{tag}</StatusTag>
    </div>
  )
}

/** Figma's SummaryList: DetailRows 8px apart (the name at the left, its value at the right). */
function SummaryList({ rows, name }: { rows: MembershipRowView[]; name: string }) {
  return (
    <ul data-summary-list={name} className="flex w-full flex-col gap-8">
      {rows.map((row) => (
        <DetailRow key={row.key} label={row.label} status={null} value={row.value} />
      ))}
    </ul>
  )
}

/**
 * Session credits, its parts 16px apart: with one period (every drawn card but the Herd one), "Session credits" with its
 * tag, then the sessions its credits paid for; with more (the Herd card), "Session credits" alone, then each period's
 * days with its tag ("12 Oct - 12 Nov | 2 of 4 left") and its sessions.
 */
function SessionCredits({ periods }: { periods: MembershipPeriodView[] }) {
  const [only] = periods
  if (periods.length === 1 && only) {
    return (
      <div data-session-credits="" className="flex flex-col gap-16">
        <TitleWithTag title={COPY.sessionCredits} tag={only.tag} level="h3" />
        {only.used.length > 0 ? <SummaryList rows={only.used} name="used" /> : null}
      </div>
    )
  }
  return (
    <div data-session-credits="" className="flex flex-col gap-16">
      <h3 className="text-label-12 text-text-primary">{COPY.sessionCredits}</h3>
      {periods.map((period) => (
        <Fragment key={period.key}>
          <TitleWithTag title={period.title ?? ''} tag={period.tag} level="h4" />
          {period.used.length > 0 ? <SummaryList rows={period.used} name="used" /> : null}
        </Fragment>
      ))}
    </div>
  )
}

/**
 * Under Add-on credits: its note (Copy 12 Text/Muted Primary). W92c2a (the W92c2 review's should-fix 7), not drawn: an
 * unlimited plan's reset day ("Resets on 28 December") is its own line under it, 4px apart, as a failed payment's lines.
 */
function AddOnNotes({ note, resets }: { note: string | null; resets: string | null }) {
  if (!resets) return note ? <p className="text-copy-12 text-text-muted-primary">{note}</p> : null
  return (
    <div className="flex flex-col gap-4">
      {note ? <p className="text-copy-12 text-text-muted-primary">{note}</p> : null}
      <p data-add-on-credits-reset="" className="text-copy-12 text-text-muted-primary">
        {resets}
      </p>
    </div>
  )
}

/**
 * A press, as drawn (Button Type=primary or secondary, Big=No). Rejoin goes to the Membership cards. The others are
 * shown only once their press is built (lib/account/presses.ts: W92g, W92h), which gives each what it does.
 */
function Action({ action, rejoinAddress }: { action: MembershipActionView; rejoinAddress: string | null }) {
  if (action.kind === 'rejoin') {
    return rejoinAddress ? (
      <SiteLink href={rejoinAddress} className={SMALL_PRIMARY_BUTTON}>
        <ButtonLabel>{action.words}</ButtonLabel>
      </SiteLink>
    ) : null
  }
  return action.primary ? <Button>{action.words}</Button> : <SecondaryButton>{action.words}</SecondaryButton>
}

/**
 * A MembershipCard (1104:19510): on Surface/Card with 4px corners and 16px all round, its parts 32px apart: the title
 * (Label 12) with its StatusTag and, 16px under them, when the credits reset (Copy 12 Text/Muted Primary); a failed
 * payment's note (Copy 12, its lines 4px apart); Session credits; Add-on credits (its tag, and 16px under it its note in
 * Copy 12 Text/Muted Primary; W92c2a, not drawn: an unlimited plan's reset day 4px under the note); the summary; the
 * presses, 8px apart, the next line down when they don't fit.
 *
 * Not drawn as Figma colours it: the failed payment's note is in Text/Primary, not Text/Error (4.45:1 on the card, under
 * AA's 4.5:1), and its tag is State=default, not warning (4.13:1), as W92a's "Payment needed".
 */
export function MembershipCard({ card, rejoinAddress }: { card: MembershipCardView; rejoinAddress: string | null }) {
  return (
    <article data-membership-card={card.state} className="flex flex-col gap-32 rounded-s bg-surface-card p-16">
      <div data-card-header="" className="flex flex-col gap-16">
        <TitleWithTag title={card.title} tag={card.tag} level="h2" />
        {card.meta ? <p className="text-copy-12 text-text-muted-primary">{card.meta}</p> : null}
      </div>

      {card.failedNote.length > 0 ? (
        <div data-payment-failed-note="" className="flex flex-col gap-4">
          {card.failedNote.map((line) => (
            <p key={line} className="text-copy-12 text-text-primary">
              {line}
            </p>
          ))}
        </div>
      ) : null}

      {card.periods.length > 0 ? <SessionCredits periods={card.periods} /> : null}

      {card.addOnCredits ? (
        <div data-add-on-credits="" className="flex flex-col gap-16">
          <TitleWithTag title={COPY.addOnCredits} tag={card.addOnCredits.tag} level="h3" />
          <AddOnNotes note={card.addOnCredits.note} resets={card.addOnCredits.resets ?? null} />
        </div>
      ) : null}

      <SummaryList rows={card.rows} name="summary" />

      {card.actions.length > 0 ? (
        <div data-membership-actions="" className="flex flex-wrap gap-8">
          {card.actions.map((action) => (
            <Action key={action.kind} action={action} rejoinAddress={rejoinAddress} />
          ))}
        </div>
      ) : null}
    </article>
  )
}

type ReadProps = {
  /** The login's token (Supabase's); a story gives its own. */
  token?: () => Promise<string | null>
}

/**
 * The account's Membership (W92c), inside AccountShell, a column 16px apart: the heading "Your membership" in Label 12,
 * then a MembershipCard for each membership, 8px apart (not drawn: more than one, "Your memberships"; the running ones
 * first, then the ended, the latest to end first). Rejoin, on the latest to end when none is running, goes to the
 * Membership cards (`rejoinAddress`: the page that holds them; not drawn while no page does). The presses not built yet
 * stay hidden (`presses`, lib/account/presses.ts; a story turns them on to show them as drawn). Not drawn: no
 * membership (an EmptyState), and the read's states.
 */
export function AccountMembership({
  token,
  rejoinAddress,
  presses = MEMBERSHIP_PRESSES,
  ask = ACCOUNT_ASKS.memberships,
}: ReadProps & { rejoinAddress: string | null; presses?: MembershipPresses; ask?: AccountAsks['memberships'] }) {
  const { state, retry } = useAccountRead(ask, 'memberships', token)
  const cards = state.status === 'answer' ? accountMembershipCards(state.answer.memberships, presses, rejoinAddress) : null
  return (
    <div data-account-list="membership" className="flex flex-col items-start gap-16">
      <h1 className="text-label-12 text-text-primary">{membershipHeading(cards?.length ?? 1)}</h1>

      {state.status === 'loading' ? <Loading words={COPY.loading} /> : null}
      {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}

      {cards && cards.length > 0 ? (
        <ul data-membership-list="" className="flex w-full flex-col gap-8">
          {cards.map((card) => (
            <li key={card.key}>
              <MembershipCard card={card} rejoinAddress={rejoinAddress} />
            </li>
          ))}
        </ul>
      ) : null}
      {cards && cards.length === 0 ? (
        <EmptyState title={COPY.noMembership} body={COPY.membershipShowsHere} action={rejoinAddress ? <SecondaryLink href={rejoinAddress}>{COPY.seeMemberships}</SecondaryLink> : null} />
      ) : null}
    </div>
  )
}

'use client'

import { Fragment, useEffect, useRef, useState } from 'react'

import { DetailRow } from '@/components/components/cards/DetailRow'
import { EmptyState } from '@/components/components/feedback/EmptyState'
import { ToastHost, useToast } from '@/components/components/feedback/Toast'
import { Button, ButtonLabel, SecondaryButton, SMALL_PRIMARY_BUTTON } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import { BusyNote } from '@/components/ui/Spinner'
import { StatusTag } from '@/components/ui/tags/StatusTag'
import type { CustomerCardSaveOutput, CustomerMembership, CustomerMembershipCancelOutput, CustomerPaymentRetryOutput } from '@/contracts/customer-account'
import { ACCOUNT_ASKS, type AccountAsks } from '@/lib/account/api'
import { cardRecurringOf, cardSavedToast, cardTurnOf, UPDATE_CARD_ONLY, type CardPopupMode, type CardPopupTurn } from '@/lib/account/card'
import { cardPaidToast, cardPaidTone } from '@/lib/account/card-pay'
import { accountMembershipCards, membershipHeading, type MembershipActionView, type MembershipCardView, type MembershipPeriodView, type MembershipRowView } from '@/lib/account/membership'
import { firstPaymentDueOf, keepPlanPressOf, planChangeCallsOf, planChangedToast, planKeptToast } from '@/lib/account/plan-change'
import { keepPressOf, membershipCancelCallsOf, membershipCancelledToast, membershipKeptToast } from '@/lib/account/membership-cancel'
import { MEMBERSHIP_PRESSES, type MembershipPresses } from '@/lib/account/presses'
import { ACCOUNT_MEMBERSHIP_CANCEL_COPY as CANCEL_WORDS, ACCOUNT_MEMBERSHIP_COPY as COPY, ACCOUNT_PLAN_CHANGE_COPY as PLAN_WORDS, saidWithoutDots } from '@/lib/account/words'
import { ACCOUNT_WRITES, type AccountWrites } from '@/lib/account/writes'
import type { PlanChangeOutput } from '@/contracts/plan-change'
import type { PaymentSeam } from '@/lib/checkout/payment-seam'

import { Fault, focusHeading, Loading, pressHasGone, SecondaryLink } from './account-parts'
import { CardPopup } from './CardPopup'
import { MembershipCancelPopup } from './MembershipCancelPopup'
import { MembershipPayments } from './MembershipPayments'
import { PlanChangePopup } from './PlanChangePopup'
import { failedToast, useAccountPress } from './useAccountPress'
import { useAccountRead } from './useAccountRead'

// W92c: the account's Membership page (Figma 02 Designs - Stage 1: Membership 1062:7645, on a phone 1090:16369; Ended
// 1185:24289, 1185:24428) and its MembershipCard (04 Components 1104:19510, seven states). What each card says is
// lib/account/membership.ts's, from the Worker's read; this only lays it out as drawn.
//
// W92g: Cancel membership opens the Cancel membership popup (MembershipCancelPopup); Keep my membership is sent at once
// (lib/account/membership-cancel.ts). Each says what it did in a toast, and the page reads the memberships again.
//
// W92h: Update card opens the Update card popup (CardPopup): the customer has one card, which every live membership
// renews on, so the page has one popup whichever card's button was pressed.
//
// W92i: each card's Update card says which popup it opens (lib/account/card.ts, `cardTurnOf`): Add card when the read
// names no card for the membership, and, on a failed payment, the popup that also offers to pay the renewal (WQ224).
//
// W92i2 (the batch 3 review's S3): once used, the card popup is the page's whatever becomes of the page's read, as the
// cancel popup is: a read again that fails behind it takes the cards away, never the popup.
//
// W96 (not drawn): Change plan opens the Change plan popup (PlanChangePopup); with a change still to come, the summary says
// what it changes to and when, and Keep current plan undoes it at once, as Keep my membership.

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
 * W92g: what a card's presses do, given by the page: Cancel membership opens its popup; Keep my membership is sent at
 * once. `busy`: the press on its way (`keep:<membership>`), whose button shows the loading ring; while one is, the
 * card's other presses can't be pressed (W92e2). W92h: Update card opens the page's card popup; W92i: as the card's
 * own press says to open it (`opens`: Add card or Update card, and its failed renewal to pay). W92i2: and it says
 * which membership's card was pressed (where the focus goes if that button has gone when the popup closes).
 */
export type MembershipCardPresses = {
  onCancel: (membershipId: string) => void
  onKeep: (membershipId: string) => void
  onUpdateCard: (opens: CardPopupTurn, membershipId: string) => void
  /** W96. */
  onChangePlan: (membershipId: string) => void
  onKeepPlan: (membershipId: string, changeId: string) => void
  busy: string | null
}

/**
 * A press, as drawn (Button Type=primary or secondary, Big=No). Rejoin goes to the Membership cards. The others are
 * shown only once their press is built (lib/account/presses.ts: W92g, W92h), which gives each what it does (`presses`):
 * W92g's Cancel membership and Keep my membership, W92h's Update card (primary on a failed payment, as drawn). A card
 * drawn with no presses given (a story's) shows its buttons as drawn, doing nothing.
 */
function Action({ action, membershipId, rejoinAddress, presses }: { action: MembershipActionView; membershipId: string; rejoinAddress: string | null; presses: MembershipCardPresses | null }) {
  if (action.kind === 'rejoin') {
    return rejoinAddress ? (
      <SiteLink href={rejoinAddress} className={SMALL_PRIMARY_BUTTON}>
        <ButtonLabel>{action.words}</ButtonLabel>
      </SiteLink>
    ) : null
  }
  if (presses && action.kind === 'cancel') {
    return (
      <SecondaryButton onClick={() => presses.onCancel(membershipId)} disabled={presses.busy !== null}>
        {action.words}
      </SecondaryButton>
    )
  }
  if (presses && action.kind === 'keep') {
    const busy = presses.busy === keepPressOf(membershipId)
    return (
      <>
        <SecondaryButton onClick={() => presses.onKeep(membershipId)} loading={busy} ring disabled={presses.busy !== null && !busy}>
          {action.words}
        </SecondaryButton>
        <BusyNote busy={busy} words={CANCEL_WORDS.keeping} />
      </>
    )
  }
  if (presses && action.kind === 'change_plan') {
    return (
      <SecondaryButton onClick={() => presses.onChangePlan(membershipId)} disabled={presses.busy !== null}>
        {action.words}
      </SecondaryButton>
    )
  }
  if (presses && action.kind === 'keep_plan') {
    const busy = presses.busy === keepPlanPressOf(membershipId)
    return (
      <>
        <SecondaryButton onClick={() => presses.onKeepPlan(membershipId, action.changeId)} loading={busy} ring disabled={presses.busy !== null && !busy}>
          {action.words}
        </SecondaryButton>
        <BusyNote busy={busy} words={PLAN_WORDS.keeping} />
      </>
    )
  }
  const Drawn = action.primary ? Button : SecondaryButton
  // W92z2 (the W92z audit's N-screens 6): "Update card (••••1234)" is said "Update card ending 1234"; drawn as it was.
  const said = saidWithoutDots(action.words)
  const name = said ? { 'aria-label': said } : {}
  if (presses && action.kind === 'update_card') {
    return (
      <Drawn onClick={() => presses.onUpdateCard(action.opens, membershipId)} disabled={presses.busy !== null} {...name}>
        {action.words}
      </Drawn>
    )
  }
  return <Drawn {...name}>{action.words}</Drawn>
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
 *
 * W92g: a press that goes as the membership is read again with the focus on it (Cancel membership once it is set to end,
 * the popup having given the focus back to it; Keep my membership once kept) gives the focus to the card's title, by
 * script only, rather than the page losing it.
 */
export function MembershipCard({ card, rejoinAddress, presses = null }: { card: MembershipCardView; rejoinAddress: string | null; presses?: MembershipCardPresses | null }) {
  const article = useRef<HTMLElement>(null)
  const actions = card.actions.map((action) => action.kind).join(' ')
  const before = useRef(actions)
  useEffect(() => {
    const changed = before.current !== actions
    before.current = actions
    if (!changed || (document.activeElement !== null && document.activeElement !== document.body)) return
    const heading = article.current?.querySelector('h2')
    if (heading) focusHeading(heading)
  }, [actions])
  return (
    <article ref={article} data-membership-card={card.state} data-membership-key={card.key} className="flex flex-col gap-32 rounded-s bg-surface-card p-16">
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
            <Action key={action.kind} action={action} membershipId={card.key} rejoinAddress={rejoinAddress} presses={presses} />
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
 *
 * W92g: Cancel membership opens the Cancel membership popup for its membership; once the cancel has gone through the
 * popup closes, the toast says when it ends ("Membership cancelled. It ends on 12 November 2026") and the memberships are
 * read again (the page as it was until the answer comes: then the cancelling card, with Keep my membership). Keep my
 * membership is sent at once, its button showing the loading ring: "Membership kept", and read again; a refusal is the
 * Worker's words in the toast (the page reads it again: it isn't as shown), no answer the page's own (pressed again, it
 * keeps its key). Stripe's answer not clear, the Worker's words follow the toast's. The toast host is outside the cards,
 * so it stays while they are read again. Each membership offering Cancel has its popup drawn, shut, so it rises when
 * pressed; the one pressed is kept while it slides away.
 *
 * W92h: Update card opens the Update card popup (CardPopup; one for the page, drawn shut while a card offers the
 * press). Once the card is saved the popup closes, the toast says so ("Card replaced"; with the Worker's words after it
 * while a membership's renewals are still being moved to the card) and the memberships are read again, each card's
 * button then naming the new card. Apple Pay is told of the renewal that comes soonest (lib/account/card.ts).
 *
 * W92i (WQ224): on a card whose payment failed, the popup Update card opens also offers to pay the renewal ("Save card
 * and pay £45", or "Pay £45" with the saved card; CardPopup). Paid, the popup closes, the toast says "Payment made. Your
 * membership is active again." (the Worker's words in its place while the payment is still being confirmed, in gold
 * rather than with the tick: WQ251) and the memberships are read again. A card with no card named opens the popup as Add
 * card ("Card added").
 *
 * W92i2 (the batch 3 review's S3): the card popup stays the page's whatever becomes of the page's read behind it. A
 * payment with no answer has the memberships read again; when that fails too, the page says it couldn't be read, under
 * the popup, which keeps its words, the focus and its press's key (pressed again, the Worker answers what it did).
 * Closed with the button that opened it gone, the card's title takes the focus (the page's heading while no card is
 * drawn), rather than the page losing it.
 *
 * W94a (WQ255): under the cards, the payments taken for them, each with its receipt (MembershipPayments: its own read,
 * Stripe's, so it can come after the cards). Not drawn. Read again once a failed renewal is paid from the card popup.
 */
export function AccountMembership({
  token,
  rejoinAddress,
  presses = MEMBERSHIP_PRESSES,
  ask = ACCOUNT_ASKS.memberships,
  askPayments = ACCOUNT_ASKS.membershipPayments,
  writes = ACCOUNT_WRITES,
  cardSeam,
}: ReadProps & {
  rejoinAddress: string | null
  presses?: MembershipPresses
  ask?: AccountAsks['memberships']
  /** W94a: the payments' read; a story gives its own. */
  askPayments?: AccountAsks['membershipPayments']
  writes?: AccountWrites
  /** W92h: Stripe for the card popup (the checkout's, lib/checkout/stripe.ts); a story gives a fake. */
  cardSeam?: PaymentSeam
}) {
  const { state, retry, refresh } = useAccountRead(ask, 'memberships', token)
  /** W94a: how many times the payments have been read again (a renewal paid from the card popup). */
  const [paymentsTurn, setPaymentsTurn] = useState(0)
  const cards = state.status === 'answer' ? accountMembershipCards(state.answer.memberships, presses, rejoinAddress) : null
  const { toast, show, close } = useToast()
  const keepPress = useAccountPress(token)
  const [cancelling, setCancelling] = useState<string | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cardOpen, setCardOpen] = useState(false)
  /** W92i: what the card popup was last opened as (the pressed card's own: Add card or Update card, and its failed renewal to pay). */
  const [cardTurn, setCardTurn] = useState<CardPopupTurn>(UPDATE_CARD_ONLY)
  const page = useRef<HTMLDivElement>(null)

  const offering = (cards ?? []).filter((card) => card.actions.some((action) => action.kind === 'cancel')).map((card) => card.key)
  const popups = cancelling !== null && !offering.includes(cancelling) ? [...offering, cancelling] : offering

  // When the popup closes after its card has stopped offering Cancel membership (a refusal read it again: already set to
  // end...), the button it would give the focus back to has gone: the card's title takes it (the page's heading if the
  // card has gone too). After the popup's own closing, an effect of the popup's: React runs those before the page's.
  const [titleTurn, setTitleTurn] = useState<{ membershipId: string; turn: number } | null>(null)
  useEffect(() => {
    if (!titleTurn) return
    const title = page.current?.querySelector(`[data-membership-key="${CSS.escape(titleTurn.membershipId)}"] h2`) ?? page.current?.querySelector('h1')
    if (title instanceof HTMLElement) focusHeading(title)
  }, [titleTurn])
  const onCloseCancel = (membershipId: string) => {
    setCancelOpen(false)
    if (!offering.includes(membershipId)) setTitleTurn((now) => ({ membershipId, turn: (now?.turn ?? 0) + 1 }))
  }

  const onCancelled = (done: CustomerMembershipCancelOutput) => {
    setCancelOpen(false)
    show({ tone: 'success', words: membershipCancelledToast(done) })
    refresh()
  }
  const keep = async (membershipId: string) => {
    const result = await keepPress.send(keepPressOf(membershipId), membershipId, (login, key) => writes.membershipKeep(login, key, membershipId))
    if (result === null) return
    if (result.kind === 'done') {
      show({ tone: 'success', words: membershipKeptToast(result.answer) })
      return refresh()
    }
    show(failedToast(result, CANCEL_WORDS.keepNoAnswer))
    // A refusal, or a press the Worker gave up on: the page shows the membership as it now is.
    if (result.kind === 'refused' || result.kind === 'stuck') refresh()
  }
  // W96: the Change plan popup, one for each membership offering it, kept as the cancel popup is.
  const [planOf, setPlanOf] = useState<string | null>(null)
  const [planOpen, setPlanOpen] = useState(false)
  /** The Change plan button that opened it: where the card popup's focus goes back to when that follows. */
  const planOpener = useRef<Element | null>(null)
  const offeringPlans = (cards ?? []).filter((card) => card.actions.some((action) => action.kind === 'change_plan')).map((card) => card.key)
  const planPopups = planOf !== null && !offeringPlans.includes(planOf) ? [...offeringPlans, planOf] : offeringPlans
  const onClosePlan = (membershipId: string) => {
    setPlanOpen(false)
    if (!offeringPlans.includes(membershipId)) setTitleTurn((now) => ({ membershipId, turn: (now?.turn ?? 0) + 1 }))
  }
  const onPlanChanged = (done: PlanChangeOutput, firstPaymentDue: boolean) => {
    setPlanOpen(false)
    show({ tone: 'success', words: planChangedToast(done, firstPaymentDue) })
    refresh()
    // A dearer plan's difference is a payment of its own, with its receipt.
    if (done.kind === 'upgrade') setPaymentsTurn((turn) => turn + 1)
  }
  const keepPlan = async (membershipId: string, changeId: string) => {
    const result = await keepPress.send(keepPlanPressOf(membershipId), changeId, (login, key) => writes.planChangeUndo(login, key, membershipId, changeId))
    if (result === null) return
    if (result.kind === 'done') {
      show({ tone: 'success', words: planKeptToast(result.answer) })
      return refresh()
    }
    show(failedToast(result, PLAN_WORDS.keepNoAnswer))
    if (result.kind === 'refused' || result.kind === 'stuck') refresh()
  }
  const membershipOf = (membershipId: string): CustomerMembership | undefined => answered?.find((membership) => membership.membershipId === membershipId)
  /** Add card or Update card, from the Change plan popup: that one goes and the card's opens, as the card's own button would. */
  const planNeedsCard = (membershipId: string) => {
    const membership = membershipOf(membershipId)
    setPlanOpen(false)
    cardOpener.current = { press: planOpener.current, membershipId }
    setCardUsed(true)
    setCardTurn(membership ? cardTurnOf(membership, presses) : UPDATE_CARD_ONLY)
    setCardOpen(true)
  }
  // W92h: the card popup, while a card offers Update card (drawn shut, so it rises when pressed); and from its first
  // opening on, so it slides away whole if the memberships read again no longer offer the press.
  const offersCard = (cards ?? []).some((card) => card.actions.some((action) => action.kind === 'update_card'))
  const [cardUsed, setCardUsed] = useState(false)
  // W92i2 (the batch 3 review's S3): and whatever the read's state from then on, as the cancel popup is. A payment
  // with no answer has the page read again behind the open popup; when that read fails too, the cards go and the popup
  // stays, with its words, the focus and its press's key. What Apple Pay is told of the renewals is then the last
  // answer's (kept as the page is drawn: React's way for something that follows what it is given).
  const [answered, setAnswered] = useState<CustomerMembership[] | null>(null)
  if (state.status === 'answer' && state.answer.memberships !== answered) setAnswered(state.answer.memberships)
  /** W92i2: the press that opened the card popup (what had the focus as it was pressed), and its membership. */
  const cardOpener = useRef<{ press: Element | null; membershipId: string } | null>(null)
  // The card popup closes. When the button that opened it has gone (the page couldn't be read again behind it, or drew
  // its cards again), the card's title takes the focus, the page's heading if the card has gone too, as after the
  // cancel popup (`titleTurn`).
  const closeCard = () => {
    setCardOpen(false)
    const opener = cardOpener.current
    cardOpener.current = null
    if (opener && pressHasGone(opener.press)) setTitleTurn((now) => ({ membershipId: opener.membershipId, turn: (now?.turn ?? 0) + 1 }))
  }
  // `mode`: the popup it was opened as ("Card added" from Add card, the W92h report's noticed 5).
  const onCardSaved = (saved: CustomerCardSaveOutput, mode: CardPopupMode) => {
    closeCard()
    show({ tone: 'success', words: cardSavedToast(mode, saved) })
    refresh()
  }
  // W92i: the failed renewal was paid from the popup: it closes, the toast says so, and the memberships are read again.
  const onCardPaid = (paid: CustomerPaymentRetryOutput) => {
    closeCard()
    show({ tone: cardPaidTone(paid), words: cardPaidToast(paid) })
    refresh()
    setPaymentsTurn((turn) => turn + 1)
  }
  const cardPresses: MembershipCardPresses = {
    onCancel: (membershipId) => {
      setCancelling(membershipId)
      setCancelOpen(true)
    },
    onKeep: (membershipId) => void keep(membershipId),
    onUpdateCard: (opens, membershipId) => {
      cardOpener.current = { press: document.activeElement, membershipId }
      setCardUsed(true)
      setCardTurn(opens)
      setCardOpen(true)
    },
    onChangePlan: (membershipId) => {
      planOpener.current = document.activeElement
      setPlanOf(membershipId)
      setPlanOpen(true)
    },
    onKeepPlan: (membershipId, changeId) => void keepPlan(membershipId, changeId),
    busy: keepPress.busy,
  }

  return (
    <>
      <div ref={page} data-account-list="membership" className="flex flex-col items-start gap-16">
        <h1 className="text-label-12 text-text-primary">{membershipHeading(cards?.length ?? 1)}</h1>

        {state.status === 'loading' ? <Loading words={COPY.loading} /> : null}
        {state.status === 'fault' || state.status === 'not_found' ? <Fault onRetry={retry} /> : null}

        {cards && cards.length > 0 ? (
          <ul data-membership-list="" className="flex w-full flex-col gap-8">
            {cards.map((card) => (
              <li key={card.key}>
                <MembershipCard card={card} rejoinAddress={rejoinAddress} presses={cardPresses} />
              </li>
            ))}
          </ul>
        ) : null}
        {cards && cards.length > 0 ? <MembershipPayments key={paymentsTurn} token={token} ask={askPayments} /> : null}
        {cards && cards.length === 0 ? (
          <EmptyState title={COPY.noMembership} body={COPY.membershipShowsHere} action={rejoinAddress ? <SecondaryLink href={rejoinAddress}>{COPY.seeMemberships}</SecondaryLink> : null} />
        ) : null}
        <ToastHost toast={toast} onClose={close} />
        {popups.map((membershipId) => (
          <MembershipCancelPopup
            // A popup of its own for each membership: its press keys are that membership's.
            key={membershipId}
            open={cancelOpen && cancelling === membershipId}
            membershipId={membershipId}
            calls={membershipCancelCallsOf(writes, membershipId)}
            token={token}
            onClose={() => onCloseCancel(membershipId)}
            onCancelled={onCancelled}
            onStale={refresh}
          />
        ))}
        {planPopups.map((membershipId) => {
          const membership = membershipOf(membershipId)
          const firstPaymentDue = membership ? firstPaymentDueOf(membership) : false
          return (
            <PlanChangePopup
              key={membershipId}
              open={planOpen && planOf === membershipId}
              membershipId={membershipId}
              firstPaymentDue={firstPaymentDue}
              calls={planChangeCallsOf(writes, membershipId)}
              token={token}
              onClose={() => onClosePlan(membershipId)}
              onChanged={(done) => onPlanChanged(done, firstPaymentDue)}
              onCard={() => planNeedsCard(membershipId)}
              onStale={refresh}
            />
          )
        })}
      </div>
      {/* W92i2 (the batch 3 review's S3): outside the page's column, as the Dashboard's. An open popup makes what is
          beside it inert as it opens (usePopup); beside the column, that is the whole column, so what the page draws
          in it later (its "couldn't load" words and Try again, when a read behind the popup fails) is out of reach too. */}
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
    </>
  )
}

import type { CustomerAttention, CustomerDashboardOutput, CustomerMembership, CustomerPass } from '@/contracts/customer-account'
import type { AccountSection } from '@/contracts/sign-in'
import { cardWords, type PurchaseCardView } from '@/lib/confirmation/order'
import { dayMonthLine, MONTHS, whenLine, yearDayLine } from '@/lib/dates'
import { BOOK_ADDRESS } from '@/lib/sanity/links'
import { pounds } from '@/lib/shop/money'

import { payBookingView, type PayBookingView } from './booking-changes'
import { bookingCard, eventBookingCard } from './bookings'
import { cardTurnOf, UPDATE_CARD_ONLY, type CardPopupTurn } from './card'
import { failedPaymentLines, membershipAddOnCredits, membershipTag, membershipTitle, periodTag } from './membership'
import { ACCOUNT_PRESSES, MEMBERSHIP_PRESSES, type AccountPresses, type MembershipPresses } from './presses'
import { SECTION_PAGES } from './sections'
import { ACCOUNT_DASHBOARD_COPY as COPY, ACCOUNT_MEMBERSHIP_COPY as MEMBERSHIP, ACCOUNT_MONEY_COPY as MONEY } from './words'

// W92d: what the account's Dashboard draws (Figma 02 Designs - Stage 1: Dashboard (Full) 1080:7833, on a phone
// 1231:25956; Dashboard (Sparse) 1231:27378, 1231:28363; Stat 1138:11298; AttentionCard 1236:4120), made from the
// Worker's one read (GET /api/v1/customer/dashboard, contracts/customer-account.ts) and nothing else. Words only: every
// figure, day and count is the Worker's (the next visit's days away too), written the site's one way, and a card the
// Dashboard shares with a section's page says what that page says (lib/account/bookings.ts, membership.ts, orders.ts).
// What needs attention comes in the Worker's order (L-A14: payment problems first); a section with nothing to show is
// left out (backend log 28), but the next visit, which prompts Book a session.

/** A button into a section's page, or to the booking panel. */
export type DashboardLink = { label: string; href: string }

/**
 * Figma's Stat (1138:11298): its title (Label 12), its figure (H1), its notes under it (Copy 12, one line each) and its
 * button into the section ("History", "Manage Membership", "Manage passes").
 */
export type StatView = { key: string; kind: 'store_credit' | 'membership' | 'pass'; title: string; value: string; notes: string[]; link: DashboardLink | null }

/**
 * An AttentionCard's button: a link (Book a Session), or a press, shown only once its slice has built it (WQ198). W92g:
 * Keep my membership (`keep`, for its membership) is built. W92h: a failed payment's Update card and a card expiring's
 * Replace card (`card`) open the Update card popup. W92i: a `card` press says which popup it opens (`opens`,
 * lib/account/card.ts): a failed payment's, the one that also offers to pay the renewal (WQ224), as Add card when the read
 * names no card for the membership (the W92h report's noticed 5); a card expiring's, Update card alone. W92n: a Payment
 * needed booking's Pay now (`pay`) opens the popup its page opens, for the booking the item names.
 */
export type AttentionActionView =
  | { kind: 'link'; label: string; href: string }
  | { kind: 'keep'; label: string; membershipId: string }
  | { kind: 'card'; label: string; opens: CardPopupTurn }
  | { kind: 'pay'; label: string; booking: PayBookingView }

/** Figma's AttentionCard (1236:4120): its title (Label 12), its message (Copy 12) and one button. */
export type AttentionCardView = { key: string; kind: CustomerAttention['kind']; title: string; message: string; action: AttentionActionView | null }

/** A line of Your Info or Your Preferences: its name at the left, its value at the right (DetailRow). */
export type DashboardRowView = { key: string; label: string; value: string }

/** Your Info and Your Preferences: the title, the rows and the Edit button (to the section's page). */
export type DashboardCardView = { title: string; rows: DashboardRowView[]; edit: DashboardLink | null }

export type DashboardView = {
  stats: StatView[]
  attention: AttentionCardView[]
  /** Null: nothing booked (the page prompts Book a session). */
  nextVisit: PurchaseCardView | null
  /** Null: no event booked (the section is left out). */
  nextEvent: PurchaseCardView | null
  info: DashboardCardView
  preferences: DashboardCardView
}

/** Which presses are built (lib/account/presses.ts); a story gives its own to show the buttons as drawn. */
export type DashboardPresses = { account: AccountPresses; membership: MembershipPresses }

export const DASHBOARD_PRESSES: DashboardPresses = { account: ACCOUNT_PRESSES, membership: MEMBERSHIP_PRESSES }

/** A section's page, only when the customer's menu has it (W85a's who am I): never a link that goes back to /account. */
const sectionLink = (sections: readonly AccountSection[], section: AccountSection, label: string): DashboardLink | null =>
  sections.includes(section) ? { label, href: SECTION_PAGES[section].path } : null

const isText = (line: string | null): line is string => line !== null

// ---------------------------------------------------------------------------------------------------------------------
// Stats

/**
 * Under a Herd member's membership (not drawn; the brief, after W92c2a): the Membership card's add-on count ("1 of 1
 * left + 2 bonus") and, on an unlimited plan, when they reset. Before the Herd they can't be spent, and while a payment
 * has failed nothing can: the stat leaves them to the Membership page.
 */
function addOnNotes(membership: CustomerMembership): string[] {
  const credits = membershipAddOnCredits(membership)
  if (!credits || !membership.herd?.member || membership.status === 'payment_failed') return []
  const resetsOn = membership.addOnCredits?.resetsOn
  return [COPY.addOnCredits(credits.tag), ...(resetsOn ? [COPY.addOnsResetOn(dayMonthLine(resetsOn))] : [])]
}

/**
 * A membership's stat: its title ("Core - 4 Sessions - Monthly"), the credit period running now ("2 of 4 left",
 * "Unlimited"; the read lists the periods ending today or later, the running one first), "Renews on 12 November 2026".
 * Not drawn: while a payment has failed, "Payment failed" (no credits are given); cancelling, "Ends on …"; with no period
 * running, the card's own tag ("Active").
 */
function membershipStat(membership: CustomerMembership, sections: readonly AccountSection[]): StatView {
  const running = membership.sessionCredits[0]
  const next = membership.nextPayment
  const notes = [
    membership.status === 'active' && next ? COPY.renewsOn(yearDayLine(next.on)) : null,
    membership.status === 'cancelling' && membership.endsOn ? COPY.endsOn(yearDayLine(membership.endsOn)) : null,
    ...addOnNotes(membership),
  ]
  return {
    key: `membership-${membership.membershipId}`,
    kind: 'membership',
    title: membershipTitle(membership),
    value: membership.status !== 'payment_failed' && running ? periodTag(running) : membershipTag(membership),
    notes: notes.filter(isText),
    link: sectionLink(sections, 'membership', COPY.manageMembership),
  }
}

/** A pass's stat, as its Passes card counts it: "All-Access - 5 Session Pass", "3 of 5 left", "Expires 12 January 2027". */
const passStat = (pass: CustomerPass, sections: readonly AccountSection[]): StatView => ({
  key: `pass-${pass.passId}`,
  kind: 'pass',
  title: pass.name,
  value: MONEY.left(pass.sessionsLeft, pass.sessions),
  notes: [MONEY.expires(yearDayLine(pass.expiresOn))],
  link: sectionLink(sections, 'passes', COPY.managePasses),
})

/** The store credit to spend ("£30", WQ123), when there is some. */
const storeCreditStats = (storeCredit: string | null, sections: readonly AccountSection[]): StatView[] =>
  storeCredit
    ? [{ key: 'store-credit', kind: 'store_credit', title: COPY.storeCredit, value: pounds(storeCredit), notes: [COPY.useAtCheckout], link: sectionLink(sections, 'store_credit', COPY.history) }]
    : []

// ---------------------------------------------------------------------------------------------------------------------
// Needs your attention

/** "Visa •••• 1234". */
const cardName = (card: { brand: string | null; last4: string }): string => cardWords(card) ?? COPY.yourCard

export function attentionCard(item: CustomerAttention, presses: DashboardPresses): AttentionCardView {
  /** W92h: a press that opens the card popup; W92i: as `opens` says. */
  const cardPress = (built: boolean, label: string, opens: CardPopupTurn): AttentionActionView | null => (built ? { kind: 'card', label, opens } : null)
  switch (item.kind) {
    case 'payment_failed': {
      const opens = cardTurnOf(item, presses.membership)
      return {
        key: `payment-failed-${item.membershipId}`,
        kind: item.kind,
        // W96 (W111): one from Wix with no card yet had nothing tried, so nothing failed: the Membership card's "Card needed".
        title: item.paymentFailed.noCardYet ? MEMBERSHIP.cardNeeded : COPY.membershipPaymentFailed,
        // The Membership card's first line (what wasn't taken, Stripe's next try); its bookings to pay are items of their own.
        message: failedPaymentLines(item.paymentFailed, presses.membership, opens.mode)[0] ?? '',
        // WQ230 (W92i3), the Membership card's rule (WQ228): the button reads what its press opens: "Add card" when no
        // card is saved, "Update card (••••1234)" when one is.
        action: cardPress(presses.membership.updateCard, opens.mode === 'add' ? MEMBERSHIP.addCard : MEMBERSHIP.updateCard(item.card?.last4 ?? null), opens),
      }
    }
    case 'payment_needed':
      return {
        key: `payment-needed-${item.bookingId}`,
        kind: item.kind,
        title: COPY.paymentNeeded,
        message: COPY.bookingNeedsPaying(item.name, whenLine(item.startsAt), item.payBy ? whenLine(item.payBy) : null),
        action: presses.account.payBooking ? { kind: 'pay', label: COPY.payNow, booking: payBookingView(item) } : null,
      }
    case 'card_expiring': {
      const month = MONTHS[item.expMonth - 1] ?? null
      return {
        key: 'card-expiring',
        kind: item.kind,
        title: item.expired ? COPY.cardExpired : COPY.cardExpiring,
        message: item.expired ? COPY.cardExpiredAt(cardName(item), month) : COPY.cardExpires(cardName(item), month),
        action: cardPress(presses.membership.updateCard, COPY.replaceCard, UPDATE_CARD_ONLY),
      }
    }
    case 'pass_expiring':
      return {
        key: `pass-expiring-${item.passId}`,
        kind: item.kind,
        title: COPY.passExpiring,
        message: COPY.passExpires(yearDayLine(item.expiresOn)),
        // The booking panel, wherever the customer is (W77).
        action: { kind: 'link', label: COPY.bookASession, href: BOOK_ADDRESS },
      }
    case 'membership_cancelling':
      return {
        key: `cancelling-${item.membershipId}`,
        kind: item.kind,
        title: COPY.membershipEnding,
        message: COPY.membershipEnds(item.name, yearDayLine(item.endsOn)),
        // W92g: Keep my membership, sent at once (as on the Membership page's cancelling card).
        action: presses.membership.keepMembership ? { kind: 'keep', label: MEMBERSHIP.keepMembership, membershipId: item.membershipId } : null,
      }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The next visit, Your Info, Your Preferences

/**
 * The next visit: the Bookings list's card, its tag how far away it is ("In 2 days"; not drawn: "Today", "Tomorrow"),
 * or "Payment needed" while it waits for a payment.
 */
function nextVisitCard(next: NonNullable<CustomerDashboardOutput['nextVisit']>): PurchaseCardView {
  const card = bookingCard(next)
  return next.tag === 'upcoming' ? { ...card, tag: COPY.daysAway(next.daysAway) } : card
}

/** Your Info: Name and Email always; Phone, Delivery address ("12 Market Street, HX7 6AA", as drawn) and Saved card when kept. */
function infoCard(info: CustomerDashboardOutput['info'], sections: readonly AccountSection[]): DashboardCardView {
  const rows: Array<DashboardRowView | null> = [
    { key: 'name', label: COPY.name, value: [info.firstName, info.lastName].filter(Boolean).join(' ') },
    { key: 'email', label: COPY.email, value: info.email },
    info.phone ? { key: 'phone', label: COPY.phone, value: info.phone } : null,
    info.address ? { key: 'address', label: COPY.deliveryAddress, value: [info.address.line1, info.address.postcode].filter(Boolean).join(', ') } : null,
    info.card ? { key: 'card', label: COPY.savedCard, value: cardName(info.card) } : null,
  ]
  return { title: COPY.yourInfo, rows: rows.filter((row): row is DashboardRowView => row !== null), edit: sectionLink(sections, 'details', COPY.editInfo) }
}

const yesOrNo = (on: boolean): string => (on ? COPY.yes : COPY.no)

/** Your Preferences: Yes or No for each; Birthday treat only with a date of birth (G16). */
function preferencesCard(preferences: CustomerDashboardOutput['preferences'], sections: readonly AccountSection[]): DashboardCardView {
  const birthday = preferences.birthdayTreat
  const rows: DashboardRowView[] = [
    { key: 'email-news', label: COPY.emailNews, value: yesOrNo(preferences.emailNews) },
    { key: 'text-messages', label: COPY.textMessages, value: yesOrNo(preferences.textMessages) },
    ...(birthday === null ? [] : [{ key: 'birthday-treat', label: COPY.birthdayTreat, value: yesOrNo(birthday) }]),
    { key: 'booking-reminders', label: COPY.bookingReminders, value: yesOrNo(preferences.bookingReminders) },
  ]
  return { title: COPY.yourPreferences, rows, edit: sectionLink(sections, 'preferences', COPY.editPreferences) }
}

/** The whole Dashboard: the stats (store credit, each membership, each pass), what needs attention, the next visit and event, Your Info and Your Preferences. */
export function dashboardView(answer: CustomerDashboardOutput, presses: DashboardPresses = DASHBOARD_PRESSES): DashboardView {
  const { sections } = answer
  return {
    stats: [...storeCreditStats(answer.storeCredit, sections), ...answer.memberships.map((one) => membershipStat(one, sections)), ...answer.passes.map((one) => passStat(one, sections))],
    attention: answer.attention.map((item) => attentionCard(item, presses)),
    nextVisit: answer.nextVisit ? nextVisitCard(answer.nextVisit) : null,
    nextEvent: answer.nextEvent ? eventBookingCard(answer.nextEvent) : null,
    info: infoCard(answer.info, sections),
    preferences: preferencesCard(answer.preferences, sections),
  }
}

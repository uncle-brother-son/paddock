import {
  accountCloseQuoteSchema,
  type AccountCloseBlocker,
  type AccountCloseCodeOutput,
  type AccountCloseConfirmed,
  type AccountCloseMembership,
  type AccountClosePass,
  type AccountCloseQuote,
  type AccountExportState,
} from '@/contracts/account-close'
import { dayLine, inLondon, londonDay, whenLine, yearDayLine } from '@/lib/dates'
import { pounds } from '@/lib/shop/money'

import { bookingAddress, joined, listed, orderAddress } from './bookings'
import { orderItemLine } from './orders'
import { SECTION_PAGES } from './sections'
import { ACCOUNT_CLOSE_COPY as COPY } from './words'
import type { AccountWrite } from './writes'

// W92o: Close my account (Figma 02 Designs - Stage 1: blocked 1067:7981, confirm 1067:8100, enter code 1086:13933, closed
// 1067:8329) and Preferences' Your data, as words, from the Worker's answers (contracts/account-close.ts) and nothing
// else. What is in the way, how each membership ends, the payments still to take and the sessions lost are all the
// Worker's (server/rules/customer/close.ts): the page makes no sum, decides nothing, and sends back with the code what it
// showed, as it came (Q18). What the customer doesn't have isn't said (G13).

/** Something to sort out first: its title, what it is about, what to do, and the button that goes there. */
export type CloseBlockerRow = { key: string; title: string; lines: string[]; note: string; link: { href: string; words: string } }

/** A titled sentence: what becomes of a membership or a pass, and on the last page what was. */
export type ClosePart = { key: string; title: string; body: string }

/** The last page (Figma's "Your account is closed"): drawn once the account has gone, so it is worked out before. */
export type ClosedView = { intro: string; parts: ClosePart[] }

export type CloseView =
  | { kind: 'blocked'; title: string; intro: string; rows: CloseBlockerRow[] }
  | {
      kind: 'confirm'
      title: string
      /** G13: none for a customer with no membership and no pass. */
      intro: string | null
      happens: ClosePart[]
      /** What we keep. */
      keep: string
      /** The tick's words; G13: none, and no tick, for a customer with no membership and no pass. */
      tick: string | null
      /** Where the code goes. */
      email: string
      /** What the close sends back, as the quote gave it (Q18). */
      confirmed: AccountCloseConfirmed
      closed: ClosedView
    }

// ---------------------------------------------------------------------------------------------------------------------
// What has to be sorted out first

type CloseBooking = Extract<AccountCloseBlocker, { kind: 'bookings' }>['bookings'][number]
type CloseOrder = Extract<AccountCloseBlocker, { kind: 'orders' }>['orders'][number]

/** "Contrast Therapy - 08:00 - Thursday 12 November" (WQ69). */
const bookingLine = (booking: CloseBooking): string => joined([booking.name, whenLine(booking.startsAt)])

/** "Aufguss Session with Henry - Saturday 21 November", its London day as drawn; one with no date yet is its name alone. */
function eventLine(event: { name: string; startsAt: string | null }): string {
  const day = event.startsAt ? londonDay(event.startsAt) : null
  return joined([event.name, day ? dayLine(day) : null])
}

const CONTACT = { href: COPY.contactAddress, words: COPY.contactUs }
const MEMBERSHIP = { href: SECTION_PAGES.membership.path, words: COPY.viewMembership }

/** Orders to collect, or to be sent (none: no row): one goes to its own page, several to the list. */
function orderRow(key: string, orders: CloseOrder[], title: (many: boolean) => string, note: (many: boolean) => string): CloseBlockerRow[] {
  const [first] = orders
  if (!first) return []
  const many = orders.length > 1
  return [
    {
      key,
      title: title(many),
      lines: orders.map((order) => COPY.orderLine(order.orderNumber, order.items.map(orderItemLine).join(', '))),
      note: note(many),
      link: many ? { href: SECTION_PAGES.orders.path, words: COPY.viewOrders } : { href: orderAddress(first.orderId), words: COPY.viewOrder },
    },
  ]
}

function rowsOf(blocker: AccountCloseBlocker): CloseBlockerRow[] {
  switch (blocker.kind) {
    case 'bookings': {
      const many = blocker.bookings.length > 1
      return [{ key: blocker.kind, title: COPY.upcomingBookings(many), lines: blocker.bookings.map(bookingLine), note: COPY.attendFirst(many), link: { href: SECTION_PAGES.bookings.path, words: COPY.viewBookings } }]
    }
    case 'bookings_to_pay': {
      const [first] = blocker.bookings
      const many = blocker.bookings.length > 1
      const link = first && !many ? { href: bookingAddress(first.bookingId), words: COPY.viewBooking } : { href: SECTION_PAGES.bookings.path, words: COPY.viewBookings }
      return [{ key: blocker.kind, title: COPY.paymentNeeded, lines: blocker.bookings.map(bookingLine), note: COPY.payForFirst(many), link }]
    }
    case 'events': {
      const many = blocker.events.length > 1
      return [{ key: blocker.kind, title: COPY.upcomingEvents(many), lines: blocker.events.map(eventLine), note: COPY.attendFirst(many), link: { href: SECTION_PAGES.events.path, words: COPY.viewEvents } }]
    }
    case 'orders':
      return [
        ...orderRow('orders:collect', blocker.orders.filter((order) => !order.toPost), COPY.toCollect, COPY.collectFirst),
        ...orderRow('orders:send', blocker.orders.filter((order) => order.toPost), COPY.toSend, COPY.onceSent),
      ]
    case 'store_credit':
      return [{ key: blocker.kind, title: COPY.storeCredit(pounds(blocker.amount)), lines: [], note: COPY.storeCreditFirst, link: CONTACT }]
    case 'memberships_to_pay': {
      const many = blocker.memberships.length > 1
      return [{ key: blocker.kind, title: COPY.paymentFailed(many), lines: blocker.memberships.map((membership) => membership.name), note: COPY.payFirst(many), link: MEMBERSHIP }]
    }
    case 'membership':
      // Why it can't be cancelled just now, in the Worker's words (the Membership page's).
      return [{ key: `membership:${blocker.membershipId}`, title: COPY.yourMembership(blocker.name), lines: [], note: blocker.message, link: MEMBERSHIP }]
    case 'owed_to_you':
      return [{ key: blocker.kind, title: COPY.weOweYou(pounds(blocker.amount)), lines: [], note: COPY.contactUsFirst, link: CONTACT }]
    case 'refund_open':
      return [{ key: blocker.kind, title: COPY.refundOnItsWay, lines: [], note: COPY.onceRefunded, link: CONTACT }]
    case 'payment_open':
      return [{ key: blocker.kind, title: COPY.paymentOnItsWay, lines: [], note: COPY.oncePaid, link: CONTACT }]
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// What closing does

/** The payments' one amount, when they are all the same (the Worker gives the plan's price for each); null when not. */
function oneAmount(payments: AccountCloseMembership['paymentsLeft']): string | null {
  const [first] = payments
  return first && payments.every((payment) => payment.amount === first.amount) ? pounds(first.amount) : null
}

const daysOf = (payments: AccountCloseMembership['paymentsLeft']): string => listed(payments.map((payment) => yearDayLine(payment.on)))
/** "£45 on 12 November 2026 and £50 on 12 December 2026". */
const eachOf = (payments: AccountCloseMembership['paymentsLeft']): string => listed(payments.map((payment) => COPY.paymentOn(pounds(payment.amount), yearDayLine(payment.on))))

function chargedWords({ inMinimumTerm, paymentsLeft }: AccountCloseMembership): string {
  if (paymentsLeft.length === 0) return COPY.noMorePayments
  const amount = oneAmount(paymentsLeft)
  if (amount === null) return COPY.chargedEach(inMinimumTerm, paymentsLeft.length, eachOf(paymentsLeft))
  return paymentsLeft.length === 1 ? COPY.chargedLast(inMinimumTerm, amount, daysOf(paymentsLeft)) : COPY.chargedSeveral(inMinimumTerm, paymentsLeft.length, amount, daysOf(paymentsLeft))
}

const membershipPart = (membership: AccountCloseMembership): ClosePart => ({
  key: `membership:${membership.membershipId}`,
  title: membership.cancels ? COPY.willBeCancelled(membership.name) : COPY.alreadyEnding(membership.name),
  body: `${chargedWords(membership)} ${COPY.endsButNoBooking(yearDayLine(membership.endsOn))}`,
})

const passPart = (pass: AccountClosePass): ClosePart => ({ key: `pass:${pass.passId}`, title: COPY.losePass(pass.sessionsLeft, pass.name), body: COPY.unusedSessions })

/** The days the memberships end, each once, in the order given. */
const endDays = (memberships: readonly AccountCloseMembership[]): string => listed([...new Set(memberships.map((membership) => yearDayLine(membership.endsOn)))])

// ---------------------------------------------------------------------------------------------------------------------
// The account closed

function takenWords({ paymentsLeft, endsOn }: AccountCloseMembership): string {
  const ends = yearDayLine(endsOn)
  if (paymentsLeft.length === 0) return COPY.noMorePaymentsEnds(ends)
  const amount = oneAmount(paymentsLeft)
  if (amount === null) return COPY.lastPaymentsEach(eachOf(paymentsLeft), ends)
  return paymentsLeft.length === 1 ? COPY.lastPaymentTaken(amount, daysOf(paymentsLeft), ends) : COPY.lastPaymentsTaken(amount, daysOf(paymentsLeft), ends)
}

/** Their name, email and card go after the last payment of them all: said under the membership that payment is for. */
function receiptWords({ paymentsLeft }: AccountCloseMembership, keptUntil: string | null): string | null {
  if (paymentsLeft.length === 0) return null
  const many = paymentsLeft.length > 1
  return paymentsLeft.some((payment) => payment.on === keptUntil) ? COPY.receiptThenRemove(many) : COPY.receiptOnly(many)
}

function closedView(quote: AccountCloseQuote): ClosedView {
  const { memberships, detailsKeptUntil } = quote
  const many = memberships.length > 1
  return {
    intro: COPY.closedIntro(quote.email),
    parts: [
      ...memberships.map((membership) => {
        const receipt = receiptWords(membership, detailsKeptUntil)
        return {
          key: `membership:${membership.membershipId}`,
          title: many ? COPY.yourMembership(membership.name) : COPY.yourOneMembership,
          body: receipt ? `${takenWords(membership)} ${receipt}` : takenWords(membership),
        }
      }),
      {
        key: 'changed-your-mind',
        title: COPY.changedYourMind,
        body: detailsKeptUntil !== null ? COPY.welcomeBackOrKeep(yearDayLine(detailsKeptUntil), many) : COPY.welcomeBack,
      },
    ],
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/** What the page shows for the Worker's quote: the list to sort out first, or what closing does. */
export function closeView(quote: AccountCloseQuote): CloseView {
  if (!quote.canClose) {
    const rows = quote.blockers.flatMap(rowsOf)
    return { kind: 'blocked', title: COPY.blockedTitle, intro: rows.length === 1 ? COPY.blockedIntroOne : COPY.blockedIntro, rows }
  }
  const { memberships, passes, detailsKeptUntil } = quote
  const something = memberships.length > 0 || passes.length > 0
  return {
    kind: 'confirm',
    title: COPY.confirmTitle,
    intro: something ? COPY.whatHappensTo(memberships.length, passes.length > 0) : null,
    happens: [...memberships.map(membershipPart), ...passes.map(passPart)],
    keep: detailsKeptUntil !== null ? `${COPY.weKeep} ${COPY.keptUntil(yearDayLine(detailsKeptUntil))}` : COPY.weKeep,
    tick: something ? COPY.understand(passes.length > 0, memberships.length, endDays(memberships)) : null,
    email: quote.email,
    confirmed: {
      memberships: memberships.map(({ membershipId, endsOn, paymentsLeft }) => ({ membershipId, endsOn, paymentsLeft })),
      passes: passes.map(({ passId, sessionsLeft }) => ({ passId, sessionsLeft })),
    },
    closed: closedView(quote),
  }
}

/** The reasons that give the quote as it now stands (`details.quote`): the page shows that one in place of its own. */
const SHOWN_AGAIN: ReadonlySet<string> = new Set(['blocked', 'figures_changed'])

/** The quote a refusal gives, checked by its contract; null for any other refusal, or one that gave none it can read (the page then asks again). */
export function refusedQuoteOf(result: AccountWrite<unknown>): AccountCloseQuote | null {
  if (result.kind !== 'refused' || result.reason === null || !SHOWN_AGAIN.has(result.reason)) return null
  const quote = accountCloseQuoteSchema.safeParse(result.quote)
  return quote.success ? quote.data : null
}

/** Whether a refusal changes what the page shows: something to sort out, or figures no longer as they were confirmed. */
export const showsAgain = (result: AccountWrite<unknown>): boolean => result.kind === 'refused' && result.reason !== null && SHOWN_AGAIN.has(result.reason)

/** Whether the last code this page had sent can still be used (ten minutes, by the Worker's own `expiresAt`). `sent`: null when none was, or it can't be. */
export const codeStillStands = (sent: Pick<AccountCloseCodeOutput, 'expiresAt'> | null, now: number = Date.now()): boolean => sent !== null && Date.parse(sent.expiresAt) > now

// ---------------------------------------------------------------------------------------------------------------------
// Your data

/**
 * Under Preferences' Download my data (not drawn): a copy still to go, then that it has gone and when another can be
 * asked for; nothing before one was asked for, or once another can be (`againAt` null), as the page is drawn.
 */
export function dataCopyNote({ latest, againAt }: AccountExportState, email: string): string | null {
  if (!latest) return null
  if (!latest.sent) return COPY.copyOnItsWay(email)
  const again = againAt !== null ? inLondon(againAt) : null
  return again ? COPY.copySent(again.time) : null
}

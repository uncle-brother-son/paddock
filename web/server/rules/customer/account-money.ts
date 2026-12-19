// Brief W92b (the W92 account plan, 5.2 "W92b"; lead call L-A11; risks R1, R12; WQ103): the customer account's
// Passes and Store credit pages, as two reads (contracts/customer-account.ts). Nothing is written.
//
// Whose: the customer is always the token's (the route passes `customer.customerId`, never anything sent), and every
// statement is limited to that customer's rows.
//
// WQ103 (sign-in.ts's rules, so the menu's sections and these pages agree): a pass that an unpaid order sold (a
// checkout still being paid, or whose payment failed) is listed nowhere, nor is a store credit movement on such an
// order. While a checkout is being paid the store credit it uses is already held, so the balance is lower than the
// listed movements add up to until it is paid (its "Used on order" row appears) or given back (undo removes its row).
//
// L-A11: a store credit movement is said in what it means to the customer, from its reason and what it points at
// (its order, booking, event booking or gift card), never from the staff's note, and never who made it. Its balance
// after is not shown either: the page shows the balance now, and each movement.
import 'server-only'
import type { CustomerPassesOutput, CustomerStoreCreditMovement, CustomerStoreCreditOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { sessionNameSql } from '@/server/rules/sessions/session-name'
import { LONDON_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { PASS_NOT_UNPAID_SQL, UNPAID_ORDER_SQL } from './sign-in'

// ---------------------------------------------------------------------------------------------------------------------
// Passes

/** A pass (`p`) with sessions left whose expiry day hasn't gone by (London's date), as booking with a pass tests it. */
const PASS_ACTIVE_SQL = `(p.sessions_remaining > 0 AND p.expiry_date >= ${LONDON_NOW_SQL}::date)`

/**
 * Every pass of the customer's but the ones an unpaid order sold (WQ103): the ones still to use first, soonest to
 * expire first; then the used up and the expired, newest bought first. Used up: none left (whatever its date), on the
 * London day its last session was booked (the latest booking that used it; the day the pass last changed if none
 * did). Expired: sessions left, but its expiry day has gone by.
 */
const PASSES_SQL = `
SELECT p.id, pt.name, pt.level, to_char(p.purchase_date, 'YYYY-MM-DD') AS bought_on, to_char(p.expiry_date, 'YYYY-MM-DD') AS expires_on,
       COALESCE(pt.sessions_included, 0) AS sessions, p.sessions_remaining,
       CASE WHEN p.sessions_remaining <= 0 THEN
         COALESCE((SELECT to_char(max(b.created_at) AT TIME ZONE 'Europe/London', 'YYYY-MM-DD') FROM bookings b WHERE b.redeemed_session_pass_id = p.id),
                  to_char(p.updated_at AT TIME ZONE 'Europe/London', 'YYYY-MM-DD'))
       END AS used_up_on,
       CASE WHEN p.sessions_remaining <= 0 THEN 'used' WHEN ${PASS_ACTIVE_SQL} THEN 'active' ELSE 'expired' END AS state
  FROM customer_session_passes p
  JOIN session_pass_types pt ON pt.id = p.pass_type_id
 WHERE p.customer_id = $1::uuid AND ${PASS_NOT_UNPAID_SQL}
 ORDER BY ${PASS_ACTIVE_SQL} DESC, CASE WHEN ${PASS_ACTIVE_SQL} THEN p.expiry_date END, p.purchase_date DESC, p.created_at DESC, p.id`

interface PassRow {
  id: string
  name: string
  level: string | null
  bought_on: string
  expires_on: string
  sessions: number
  sessions_remaining: number
  used_up_on: string | null
  state: 'active' | 'used' | 'expired'
}

/** GET /api/v1/customer/passes: every session pass of the customer's (WQ103: not one an unpaid order sold). */
export async function listCustomerPasses(db: Queryable, customerId: string): Promise<CustomerPassesOutput> {
  const rows = await db.query<PassRow>(PASSES_SQL, [customerId])
  return {
    passes: rows.map((row) => ({
      passId: row.id,
      name: row.name,
      level: row.level === 'core' || row.level === 'all_access' ? row.level : null,
      boughtOn: row.bought_on,
      expiresOn: row.expires_on,
      sessions: row.sessions,
      sessionsLeft: Math.max(row.sessions_remaining, 0),
      usedUpOn: row.used_up_on,
      state: row.state,
    })),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Store credit

/**
 * Every store credit movement of the customer's, newest first, but one on an unpaid order (WQ103), said by its reason
 * (L-A11). A refund is for a cancelled booking or event booking when it was given at or after that cancel (the cancel's
 * own refund is written in its transaction; one given before it, for a guest taken off or a cheaper move, is a refund).
 * Money taken back from a returned payment (a negative reversal) was spent, as the refund figures count it
 * (bookings/money-left.ts). Session and event dates are their stored London wall-clock days.
 */
const MOVEMENTS_SQL = `
SELECT to_char(s.created_at AT TIME ZONE 'Europe/London', 'YYYY-MM-DD') AS on_day, s.amount::text AS amount,
       CASE WHEN s.reason = 'redemption' OR (s.reason = 'redemption_reversal' AND s.amount < 0) THEN 'used'
            WHEN s.reason = 'redemption_reversal' THEN 'returned'
            WHEN s.reason = 'manual_adjustment' AND s.amount > 0 THEN 'added'
            WHEN s.reason = 'manual_adjustment' THEN 'taken_off'
            WHEN s.reason = 'migrated_from_gift_card' THEN 'gift_card_moved'
            WHEN b.status = 'cancelled' AND s.created_at >= b.cancelled_at THEN 'booking_cancelled'
            WHEN eb.status = 'cancelled' AND s.created_at >= eb.cancelled_at THEN 'event_booking_cancelled'
            ELSE 'refund' END AS kind,
       CASE WHEN uo.id IS NOT NULL THEN 'PAD-' || uo.order_number END AS order_number,
       CASE WHEN b.id IS NOT NULL THEN 'session' WHEN eb.id IS NOT NULL THEN 'event' END AS booking_kind,
       CASE WHEN b.id IS NOT NULL THEN ${sessionNameSql('ses', 'st')} ELSE e.name END AS booking_name,
       CASE WHEN b.id IS NOT NULL THEN to_char(ses.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD')
            WHEN eb.id IS NOT NULL THEN to_char(e.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') END AS booking_on,
       CASE WHEN s.reason = 'migrated_from_gift_card' THEN right(gc.code, 4) END AS gift_card_last4
  FROM store_credit_transactions s
  LEFT JOIN orders uo ON uo.id = s.order_id
  LEFT JOIN bookings b ON b.id = s.booking_id
  LEFT JOIN sessions ses ON ses.id = b.session_id
  LEFT JOIN service_types st ON st.id = ses.service_type_id
  LEFT JOIN event_bookings eb ON eb.id = s.event_booking_id
  LEFT JOIN events e ON e.id = eb.event_id
  LEFT JOIN gift_cards gc ON gc.id = s.gift_card_id
 WHERE s.customer_id = $1::uuid AND NOT COALESCE(${UNPAID_ORDER_SQL}, false)
 ORDER BY s.created_at DESC, s.id DESC`

interface MovementRow {
  on_day: string
  amount: string
  kind: CustomerStoreCreditMovement['kind']
  order_number: string | null
  booking_kind: 'session' | 'event' | null
  booking_name: string | null
  booking_on: string | null
  gift_card_last4: string | null
}

/** GET /api/v1/customer/store-credit: the balance now, and every movement of it (L-A11). */
export async function readCustomerStoreCredit(db: Queryable, customerId: string): Promise<CustomerStoreCreditOutput> {
  const [customer] = await db.query<{ balance: string }>('SELECT COALESCE(store_credit_balance, 0)::numeric(10,2)::text AS balance FROM customers WHERE id = $1::uuid', [customerId])
  const rows = await db.query<MovementRow>(MOVEMENTS_SQL, [customerId])
  return {
    balance: customer?.balance ?? '0.00',
    movements: rows.map((row) => ({
      on: row.on_day,
      amount: row.amount,
      kind: row.kind,
      orderNumber: row.order_number,
      booking: row.booking_kind && row.booking_name !== null ? { kind: row.booking_kind, name: row.booking_name, on: row.booking_on } : null,
      giftCardLast4: row.gift_card_last4,
    })),
  }
}

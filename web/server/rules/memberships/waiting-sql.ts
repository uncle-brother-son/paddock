// Brief W110: how the database tells a membership that is waiting for a card (waiting-for-card.ts has the whole rule), as
// SQL for the reads that show it. Imports nothing: the cancel, the account and the staff's lists all read from here, and some
// of them are what waiting-for-card.ts itself imports. `m` is the membership's name in the statement.

export const FIRST_PAYMENT_ACTION = 'membership.first_payment'

/** The audit row of a renewal that came with no card: the three days start at its moment. */
export const NO_CARD_ACTION = 'membership.no_card'
/** How long after that it ends: as long as Stripe tries a renewal that fails. */
export const NO_CARD_DAYS = 3
/** When `m`'s three days started; null when they haven't. */
export const NO_CARD_SINCE_SQL = (m: string): string =>
  `(SELECT max(nc.at) FROM audit_log nc WHERE nc.action = '${NO_CARD_ACTION}' AND nc.entity_type = 'membership' AND nc.entity_id = ${m}.id::text)`
/**
 * W110b: the last whole day a card added keeps a membership whose three days start at `since`, as a London date: the one
 * before it ends, so "Add one by 22 December" is true all that day. Null while `since` is.
 */
export const CARD_BY_SQL = (since: string): string => `(((${since} + interval '${NO_CARD_DAYS} days') AT TIME ZONE 'Europe/London')::date - 1)`

/** Noon in London on the membership's renewal date, as a moment. */
export const RENEWAL_MOMENT = (m: string): string => `((${m}.next_renewal_date + time '12:00') AT TIME ZONE 'Europe/London')`

/** Membership `m` is waiting for a card: imported, no subscription, still running with no last day. */
export const WAITING_SQL = (m: string): string =>
  `(${m}.wix_order_id IS NOT NULL AND COALESCE(${m}.stripe_subscription_id, '') = '' AND ${m}.subscription_status IN ('active', 'past_due') AND ${m}.cancel_effective_date IS NULL)`

export const RECORDS = (m: string, a: string): string => `${a}.action = '${FIRST_PAYMENT_ACTION}' AND ${a}.entity_type = 'membership' AND ${a}.entity_id = ${m}.id::text`
const ENDED = `('made', 'declined', 'refused', 'replaced')`
export const STILL_OPEN = (m: string, s: string): string => `(${RECORDS(m, s)} AND ${s}.details->>'state' = 'started'
     AND NOT EXISTS (SELECT 1 FROM audit_log fe WHERE ${RECORDS(m, 'fe')} AND fe.details->>'startId' = ${s}.details->>'startId' AND fe.details->>'state' IN ${ENDED}))`
/**
 * W96 (WQ366): no payment has been taken here for `m` yet, so its plan can change for free: it is waiting for a card, or it has
 * its subscription and that subscription's first payment is still to come (its record ended `made` with nothing charged, and
 * the renewal it was for is still the next one, or is it moved on by exactly the days of the payment date changes made
 * since: a payment moves it on a month with no such record). Always true or false.
 */
export const BEFORE_FIRST_PAYMENT_SQL = (m: string): string => `(${WAITING_SQL(m)} OR EXISTS (SELECT 1 FROM audit_log bm JOIN audit_log bs ON ${RECORDS(m, 'bs')}
     AND bs.details->>'state' = 'started' AND bs.details->>'startId' = bm.details->>'startId'
   WHERE ${RECORDS(m, 'bm')} AND bm.details->>'state' = 'made' AND bm.details->>'charge' = 'later' AND bm.details->>'subscriptionId' = ${m}.stripe_subscription_id
     AND bs.details->>'renewal' = (${m}.next_renewal_date - COALESCE((SELECT sum(bp.extra_days) FROM membership_payment_date_changes bp
          WHERE bp.membership_id = ${m}.id AND bp.status = 'done' AND bp.created_at >= bm.at), 0)::int)::text))`
/** A card is being set up for `m`: its record is open. */
export const OPEN_SQL = (m: string): string => `EXISTS (SELECT 1 FROM audit_log fs WHERE ${STILL_OPEN(m, 'fs')})`
/** How `m`'s newest ended record ended. */
const LAST_END_SQL = (m: string, value: 'state' | 'message'): string =>
  `(SELECT fl.details->>'${value}' FROM audit_log fl WHERE ${RECORDS(m, 'fl')} AND fl.details->>'state' IN ${ENDED} AND fl.details->>'state' <> 'replaced' ORDER BY fl.at DESC LIMIT 1)`
/**
 * The membership has a card and Stripe is still to take it: it neither misses its renewal nor ends, and can't be cancelled.
 * Always true or false, never null: one with no record at all (nobody has added a card) is false, as `NOT` this is asked.
 */
export const CARD_BEING_SET_UP_SQL = (m: string): string => `(${WAITING_SQL(m)} AND (${OPEN_SQL(m)} OR COALESCE(${LAST_END_SQL(m, 'state')} = 'refused', false)))`

/**
 * What staff are told of a waiting membership's card, as JSON: `problem` is null while there is nothing to say. Null for a
 * membership that isn't waiting.
 */
export const WAITING_FOR_CARD_SQL = (m: string): string => `CASE WHEN ${WAITING_SQL(m)} THEN jsonb_build_object(
         'renewal', ${m}.next_renewal_date::text,
         'problem', CASE WHEN ${OPEN_SQL(m)} THEN 'confirming' ELSE NULLIF(${LAST_END_SQL(m, 'state')}, 'made') END,
         'message', CASE WHEN ${OPEN_SQL(m)} THEN NULL ELSE ${LAST_END_SQL(m, 'message')} END) END`

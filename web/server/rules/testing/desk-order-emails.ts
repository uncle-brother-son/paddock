/**
 * Brief W103 (WQ315), for tests only: an order placed at the desk owes its own emails (email/desk-orders.test.ts holds
 * them). Most email tests start by placing one, to have something to cancel, move or add to, and are about what comes
 * after. This is a WHERE condition on `email_outbox` (by its own name) that leaves that first order's own emails out:
 * the kinds a paid order owes, for an order staff placed. Anything else, a change's own order included, is still read.
 */
export const NOT_THE_DESK_ORDERS_OWN = `NOT (
  email_outbox.kind IN ('order_confirmation', 'guest_waiver', 'gift_card', 'membership_welcome', 'staff_new_order')
  AND EXISTS (SELECT 1 FROM audit_log made WHERE made.action = 'order.create' AND made.actor_type = 'staff' AND made.entity_type = 'order' AND made.entity_id = email_outbox.order_id::text))`

/** The transactions that wrote the emails, the desk order's own left out. */
export const OUTBOX_WRITTEN_BY_SQL = `SELECT xmin::text AS txn FROM email_outbox WHERE ${NOT_THE_DESK_ORDERS_OWN}`

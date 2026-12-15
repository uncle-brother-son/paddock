// What the outbox's statements share (outbox.ts, cancel-emails.ts; W92g: membership-emails.ts; W92lmn: change-emails.ts;
// W92p: reminders.ts, and an event's calendar revision, which orders/order-view.ts reads from here). No imports:
// cancel-emails.ts is imported by the cancels, which events/attendance.ts's own imports reach, so nothing it needs may
// import attendance.ts back (W92f).

/** Not blank: an address someone typed. `column` is a column expression. */
export const EMAIL_GIVEN = (column: string): string => `COALESCE(btrim(${column}), '') <> ''`

/**
 * A guest's own address is told of a change to the booking unless it is the booker's, who has their own email: compared
 * trimmed and in any case, as sign-in compares addresses. `guest` and `booker` are column expressions. (W92f's; W92lmn:
 * here from cancel-emails.ts, since a move tells the guests too.)
 */
export const NOT_THE_BOOKERS = (guest: string, booker: string): string => `lower(btrim(${guest})) IS DISTINCT FROM lower(${booker})`

/**
 * W92z2 (M-cal-uid): a place whose calendar files are an entry of its own (`place-<id>`, lib/calendar/ics.ts): a guest's
 * or an attendee's, with an address that isn't the booker's. They are exactly the places a booking's guest emails go to
 * (the cancel, the move, the reminder: the three conditions each of those statements asks), so the page and the signed
 * copy a guest is given are the entry those emails later move or take off. Any other place's page and signed copy keep
 * the booking's own entry, which the booker's emails change. `type`, `email` and `booker` are column expressions.
 */
export const OWN_CALENDAR_ENTRY = (type: string, email: string, booker: string): string =>
  `(${type} <> 'account_holder' AND ${EMAIL_GIVEN(email)} AND ${NOT_THE_BOOKERS(email, booker)})`

/**
 * W92lmn: whether the outbox's check names a kind yet (a migration adds it). A row of a kind it doesn't name is refused,
 * and a refused row ends the transaction it is written in, the customer's change with it, so a statement that writes a new
 * kind asks this first. `kind` is fixed text.
 */
export const KIND_LIVE = (kind: string): string => `EXISTS (
     SELECT 1 FROM pg_constraint
      WHERE conname = 'email_outbox_kind_check' AND conrelid = 'public.email_outbox'::regclass
        AND pg_get_constraintdef(oid) LIKE '%''${kind}''%')`

/** The row an edit of an event's details writes (catalog/events.ts, setEventDetails: adminWrite's `before` and `after`). */
export const EVENT_DETAILS_SET = 'event.details_set'

/**
 * W92p (item 4): an event's calendar revision, the .ics SEQUENCE of every event booking's file: the times staff have
 * changed its start or its end, one `event.details_set` row each whose before and after differ there (catalog/events.ts
 * writes both with `iso`, so the same moment reads the same). An edit of only its places, prices or cut-off counts
 * nothing. The rows are never taken out, so the count only goes up. `event`: the event's id, as SQL. Here, beside the
 * queue that keys an event's moved emails by it (change-emails.ts), as orders/order-view.ts's calendar files read it.
 */
export const eventRevisionSql = (event: string): string =>
  `(SELECT count(*) FROM audit_log rev WHERE rev.action = '${EVENT_DETAILS_SET}' AND rev.entity_type = 'event' AND rev.entity_id = ${event}::text
      AND ((rev.details->'before'->>'starts_at') IS DISTINCT FROM (rev.details->'after'->>'starts_at')
        OR (rev.details->'before'->>'ends_at') IS DISTINCT FROM (rev.details->'after'->>'ends_at')))::int`

/**
 * W92z2 (M-two-moves): how many times a session booking has been moved, one `booking.move` row each: the count
 * orders/order-view.ts's calendarRevisionSql makes (the .ics SEQUENCE), written out here because this file imports
 * nothing (move-emails.test.ts holds the two to one text). Counted when a move's emails are owed, under the booking's
 * lock and after the move's own row, it says which move of the booking they are (change-emails.ts). `booking`: its id, as SQL.
 */
export const bookingMovesSql = (booking: string): string =>
  `(SELECT count(*) FROM audit_log rev WHERE rev.action = 'booking.move' AND rev.entity_type = 'booking' AND rev.entity_id = ${booking}::text)::int`

/**
 * W92z2 (M-two-moves, N-emails 7): a cheaper move's refund claim on the booking with no finished row yet: its card part
 * was sent, and the refund is still to be recorded (R2, by the press or by reconcile) or the move undone. Until then the
 * booking is on its new session with no `booking.move` row and no moved email. The claim's rows are refunds/pipeline.ts's
 * (BOOKING_CLAIMS: `booking.refund_claimed`, `booking.refund_finished`), named here as text for the reason above.
 * `booking`: its id, as SQL.
 */
export const MOVE_CLAIM_OPEN = (booking: string): string => `EXISTS (
     SELECT 1 FROM audit_log claimed
      WHERE claimed.action = 'booking.refund_claimed' AND claimed.entity_type = 'booking' AND claimed.entity_id = ${booking}::text
        AND claimed.details->>'worker' = 'true' AND claimed.details->>'kind' = 'move'
        AND NOT EXISTS (
          SELECT 1 FROM audit_log finished
           WHERE finished.action = 'booking.refund_finished' AND finished.entity_type = 'booking' AND finished.entity_id = claimed.entity_id
             AND finished.details->>'claimId' = claimed.id::text))`

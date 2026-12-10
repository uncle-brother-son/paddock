// What the outbox's statements share (outbox.ts, cancel-emails.ts; W92g: membership-emails.ts; W92lmn: change-emails.ts). No imports:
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
 * W92lmn: whether the outbox's check names a kind yet (a migration adds it). A row of a kind it doesn't name is refused,
 * and a refused row ends the transaction it is written in, the customer's change with it, so a statement that writes a new
 * kind asks this first. `kind` is fixed text.
 */
export const KIND_LIVE = (kind: string): string => `EXISTS (
     SELECT 1 FROM pg_constraint
      WHERE conname = 'email_outbox_kind_check' AND conrelid = 'public.email_outbox'::regclass
        AND pg_get_constraintdef(oid) LIKE '%''${kind}''%')`

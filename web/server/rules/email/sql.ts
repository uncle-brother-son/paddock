// What the outbox's statements share (outbox.ts, cancel-emails.ts; W92g: membership-emails.ts). No imports:
// cancel-emails.ts is imported by the cancels, which events/attendance.ts's own imports reach, so nothing it needs may
// import attendance.ts back (W92f).

/** Not blank: an address someone typed. `column` is a column expression. */
export const EMAIL_GIVEN = (column: string): string => `COALESCE(btrim(${column}), '') <> ''`

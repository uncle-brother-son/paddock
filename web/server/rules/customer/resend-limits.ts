// Brief W92e (the W92 account plan's lead call L-A10; risk R11): the limits on the emails a customer sends from their
// account, so the buttons can't be used to pester anyone. A guest's waiver email: once in any 10 minutes, and 5 in a
// London day; a gift card: 3 in a London day. Each counts every email of that kind already queued for that place or
// that card (the order's own, staff's by hand, the customer's), so a guest just booked isn't sent a second one straight
// after the first. Asked under the place's or the card's own row lock (two presses at once queue, and the second sees
// the first's row), leaving out the press's own key (the same press sent again is still the one email, never refused
// by itself). Only to the address already on the place or the card: the rules never take an address from the press.
import 'server-only'
import type { Tx } from '@/server/db'

export const RESEND_LIMITS = {
  /** A guest's waiver email: at most one in this many minutes. */
  waiverEveryMinutes: 10,
  /** A guest's waiver emails in one London day. */
  waiverPerDay: 5,
  /** A gift card's emails in one London day. */
  giftCardPerDay: 3,
} as const

/**
 * The emails of one kind (`$1`) to one place or card (`$2`), but for this press's own key (`$3`): in the last `$4`
 * minutes, and since London's midnight today.
 */
const SENT_LATELY_SQL = `
SELECT count(*) FILTER (WHERE created_at > now() - make_interval(mins => $4::int))::int AS recent,
       count(*) FILTER (WHERE created_at >= (((now() AT TIME ZONE 'Europe/London')::date)::timestamp AT TIME ZONE 'Europe/London'))::int AS today
  FROM email_outbox
 WHERE kind = $1::text AND subject_id = $2::uuid AND key <> $3::text`

export async function sentLately(tx: Tx, kind: 'guest_waiver' | 'gift_card', subjectId: string, ownKey: string, minutes: number): Promise<{ recent: number; today: number }> {
  const [row] = await tx.query<{ recent: number; today: number }>(SENT_LATELY_SQL, [kind, subjectId, ownKey, minutes])
  return { recent: row?.recent ?? 0, today: row?.today ?? 0 }
}

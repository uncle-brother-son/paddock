import { reminderStopInputSchema, reminderStopOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { remindersLinkFits } from '@/server/http/link-token'
import { stopReminders } from '@/server/rules/email/reminders'

/**
 * Brief W92p (WQ261): "Don't send me reminders" on a guest's reminders page (/reminders/stop#<link>), opened by the link
 * at the foot of their booking reminder (in the body, never the address). It adds only the address of the one place its
 * link opens to the addresses that get no reminders (server/rules/email/reminders.ts, stopReminders). A public write with
 * no press key (server/api-allowlist.test.ts names it and its guard): safe twice, as an address is held once. A link that
 * doesn't fit writes nothing and answers "no longer valid", as a place that is gone does. Off unless ORDER_SWITCH names
 * `booking_reminders`.
 */
export const POST = defineRoute({ auth: 'public', input: reminderStopInputSchema, output: reminderStopOutputSchema }, async ({ db, input }) => {
  const place = await remindersLinkFits(input.link)
  if (!place) return { state: 'no_longer_valid' as const }
  return { state: await stopReminders(db, place, { orderSwitch: process.env.ORDER_SWITCH ?? null }) }
})

import { z } from 'zod'

// Brief W92p (WQ261): a guest's "Don't send me reminders", the link at the foot of their booking reminder.
//
//   POST /api/v1/shop/reminders/stop    the address of the place the link opens asks for no more reminders (a write)
//
// The link is the guest's own, signed, never stored (server/http/link-token.ts: `reminders:<guest|attendee>:<place>`), and
// goes in the request's body, never its address: the page (/reminders/stop#<link>) reads it after `#`, as the waiver page
// does. It names the place, not the address: the address is read from the place when the press is made, so nothing in
// the link is the guest's email. Pressed twice it answers the same. A link that doesn't fit (changed, ended, another
// place's), a place since removed, and one with no address left all answer `no_longer_valid`, in the same words, so it
// never says which. With `booking_reminders` off it is refused (`off`) and nothing is written. Every object is strict. In
// its own file, exported last from index.ts, so the staff app's generated types keep every earlier order.

export const reminderStopInputSchema = z.strictObject({ link: z.string().max(200) })
export type ReminderStopInput = z.infer<typeof reminderStopInputSchema>

/** `stopped`: that address gets no more booking reminders (already so counts). */
export const REMINDER_STOP_STATES = ['stopped', 'no_longer_valid', 'off'] as const

export const reminderStopOutputSchema = z.strictObject({ state: z.enum(REMINDER_STOP_STATES) })
export type ReminderStopOutput = z.infer<typeof reminderStopOutputSchema>

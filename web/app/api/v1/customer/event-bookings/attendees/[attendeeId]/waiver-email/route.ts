import { customerAttendeeWaiverEmailInputSchema, customerResendOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { customerDetailsGate } from '@/server/rules/customer/account-switch'
import { sendWaiverEmailByHand } from '@/server/rules/waivers/staff-waiver-email'

/**
 * Brief W92e (the W92 account plan, 5.2; L-A10): the account's Resend waiver email on a guest at one of the customer's
 * own event bookings. Staff's Send waiver email (W90d5) on the customer channel (waivers/staff-waiver-email.ts): the
 * same email to the guest's own address while a waiver of the event is still to sign and the event hasn't ended; once
 * in 10 minutes and 5 in a London day; anything else refused in the website's words. Idempotent: a second press sends a
 * second email, the same press again does not. Off unless ORDER_SWITCH names `customer_details` (the gate, before the
 * key is claimed). The email is sent after commit (the 5-minute schedule sends it if this can't).
 */
export const POST = defineRoute(
  { auth: 'customer', input: customerAttendeeWaiverEmailInputSchema, output: customerResendOutputSchema, idempotent: true, gate: customerDetailsGate },
  async ({ db, input, customer, requestId, idempotencyKey }) => {
    const { queued } = await sendWaiverEmailByHand(db, { kind: 'attendee', rowId: input.attendeeId }, { channel: 'customer', customerId: customer.customerId, requestId, pressKey: idempotencyKey })
    if (queued) await sendOwedEmailsNow(db, { key: queued })
    return { status: 'sent' as const }
  }
)

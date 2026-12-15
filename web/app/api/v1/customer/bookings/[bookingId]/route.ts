import { customerBookingDetailSchema, customerBookingInputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readCustomerBooking } from '@/server/rules/customer/account-bookings'

/**
 * Brief W92a (the W92 account plan, 5.2; L-A1, L-A3, L-A19, WQ103): one of the signed-in customer's own session
 * bookings, for its page: its places, add-ons, payments, cut-offs and what the page may offer. A booking that isn't
 * theirs is not found, in the same words as one that doesn't exist. A read.
 * W92z2 (N-screens 1): each guest's place also says whether a reminder is still to be written for it (`reminderToCome`),
 * which is nobody's while ORDER_SWITCH does not name `booking_reminders`.
 */
export const GET = defineRoute({ auth: 'customer', input: customerBookingInputSchema, output: customerBookingDetailSchema }, async ({ db, input, customer }) =>
  readCustomerBooking(db, input.bookingId, customer.customerId, { orderSwitch: process.env.ORDER_SWITCH })
)

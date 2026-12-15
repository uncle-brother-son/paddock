import { customerEventBookingDetailSchema, customerEventBookingInputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { readCustomerEventBooking } from '@/server/rules/customer/account-bookings'

/**
 * Brief W92a (the W92 account plan, 5.2; L-A1, Q43, WQ103, WQ196): one of the signed-in customer's own event bookings,
 * for its page: its places and both waivers, its payments, the event's cancel cut-off and whether the page may offer
 * the cancel (whole booking only). One that isn't theirs is not found, in the same words as one that doesn't exist.
 * A read.
 * W92z2 (N-screens 1): each guest's place also says whether a reminder is still to be written for it (`reminderToCome`),
 * which is nobody's while ORDER_SWITCH does not name `booking_reminders`.
 */
export const GET = defineRoute({ auth: 'customer', input: customerEventBookingInputSchema, output: customerEventBookingDetailSchema }, async ({ db, input, customer }) =>
  readCustomerEventBooking(db, input.eventBookingId, customer.customerId, { orderSwitch: process.env.ORDER_SWITCH })
)

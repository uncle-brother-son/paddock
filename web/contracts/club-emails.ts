import { z } from 'zod'

// Brief W104: what the staff app sends and reads for the new emails. In its own file, exported last from index.ts, so the
// staff app's generated types keep the order of every earlier union.

/**
 * Item 9: `POST /api/v1/staff/orders/:orderId/ready`, Ready to collect on an order with something to hand over at the
 * club. Any active staff member, idempotent, once for each order: the customer is emailed once. The body is empty.
 */
export const orderReadyRouteInputSchema = z.object({ orderId: z.string() })
export type OrderReadyRouteInput = z.infer<typeof orderReadyRouteInputSchema>
export const orderReadyRouteOutputSchema = z.object({
  order_id: z.string(),
  /** When it was marked ready. */
  ready_at: z.string(),
  /** What staff are told: that the customer will be emailed, or that they can't be. */
  message: z.string(),
})
export type OrderReadyRouteOutput = z.infer<typeof orderReadyRouteOutputSchema>

/**
 * Item 17: `GET` and `POST /api/v1/staff/email-settings`: whether the club is emailed about each new private hire and
 * event booking. Read by any active staff member; changed with Manage pricing. One switch, so a press writes only what
 * was pressed and no stamp is sent.
 */
export const emailSettingsRouteInputSchema = z.object({ newBookingEmails: z.boolean() })
export type EmailSettingsRouteInput = z.infer<typeof emailSettingsRouteInputSchema>
export const emailSettingsRouteOutputSchema = z.object({ newBookingEmails: z.boolean() })
export type EmailSettingsRouteOutput = z.infer<typeof emailSettingsRouteOutputSchema>

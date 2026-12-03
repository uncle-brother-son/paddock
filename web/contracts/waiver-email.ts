import { z } from 'zod'

// Brief W90d5 item 2 (WQ187): Send waiver email, the staff press that sends a guest the waiver invite by hand (the
// one a website order sends when it is paid): a session guest's place on the booking window, an event attendee's on
// the attendee list. In its own file, exported last from index.ts, so the staff app's generated types keep the order
// of every earlier union.
//
// `POST /api/v1/staff/bookings/guests/:guestId/waiver-email` and `POST /api/v1/staff/events/attendees/:attendeeId/waiver-email`:
// any active staff member, idempotent (each press its own key: a second press sends a second email, the same press sent
// again does not). The body is empty: the place is the path. Refused: a place that isn't there (`guest_not_found`,
// `attendee_not_found`) and the booker's own place (`account_holder`), as adminRefusalDetailsSchema.

/** A session guest's place (`booking_guests`). */
export const guestWaiverEmailRouteInputSchema = z.object({ guestId: z.string() })
export type GuestWaiverEmailRouteInput = z.infer<typeof guestWaiverEmailRouteInputSchema>

/** An event attendee's place (`event_attendees`). */
export const attendeeWaiverEmailRouteInputSchema = z.object({ attendeeId: z.string() })
export type AttendeeWaiverEmailRouteInput = z.infer<typeof attendeeWaiverEmailRouteInputSchema>

/**
 * What a press did, as data:
 *  - `sent`: the invite is on its way to the place's own email;
 *  - `nothing_to_sign`: the place owes no waiver (signed, its event asks for none, or it is cancelled): nothing sent;
 *  - `no_email`: the place has no email: nothing sent (they sign at the desk);
 *  - `ended`: its session or event has ended, so the waiver can no longer be signed online: nothing sent.
 */
export const WAIVER_EMAIL_OUTCOMES = ['sent', 'nothing_to_sign', 'no_email', 'ended'] as const
export const waiverEmailOutcomeSchema = z.enum(WAIVER_EMAIL_OUTCOMES)
export type WaiverEmailOutcome = z.infer<typeof waiverEmailOutcomeSchema>

export const waiverEmailRouteOutputSchema = z.object({
  outcome: waiverEmailOutcomeSchema,
  /** What staff are told, in the Worker's words. */
  message: z.string(),
  /** `sent`: the place's own email it goes to. Null otherwise. */
  email: z.string().nullable(),
})
export type WaiverEmailRouteOutput = z.infer<typeof waiverEmailRouteOutputSchema>

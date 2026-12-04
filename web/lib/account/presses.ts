// WQ198 (4 Dec, a W92a follow-up): which of the account's change presses are built. Until a press is, the words that
// offer it stay hidden: the Bookings intro ("Move or cancel a booking up to 24 hours before it starts.") and the Events
// intro's cancel sentence ("Cancel before each event’s cut-off for store credit."). W92f (cancel online, bookings and
// events) turns `cancel` on; W92m (move a booking), after it, `move`. The words follow (lib/account/words.ts); each
// press itself is still its slice's to build.

export type AccountPresses = { cancel: boolean; move: boolean }

export const ACCOUNT_PRESSES: AccountPresses = { cancel: false, move: false }

/**
 * W92c: the Membership page's presses, drawn on MembershipCard (1104:19510) and built later: Cancel membership and Keep
 * my membership (W92g), Update card (W92h). Until a press is built it isn't offered (lib/account/membership.ts gives
 * no button for it), nor are the words that send the customer to it: a failed payment's "Update your card to keep your
 * membership." waits for `updateCard`.
 *
 * `payNow` is W92i's (pay a failed renewal now): not drawn (G7), and nothing reads it yet. Q-A3 decides whether it is
 * Update card's words on a failed payment ("Save card and pay £45", the plan's recommendation) or a press of its own.
 */
export type MembershipPresses = { updateCard: boolean; cancelMembership: boolean; keepMembership: boolean; payNow: boolean }

export const MEMBERSHIP_PRESSES: MembershipPresses = { updateCard: false, cancelMembership: false, keepMembership: false, payNow: false }

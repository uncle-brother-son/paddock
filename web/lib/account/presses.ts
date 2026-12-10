// WQ198 (4 Dec, a W92a follow-up): which of the account's change presses are built. Until a press is, the words that
// offer it stay hidden: the Bookings intro ("Move or cancel a booking up to 24 hours before it starts.") and the Events
// intro's cancel sentence ("Cancel before each event’s cut-off for store credit."). W92f (cancel online, bookings and
// events) turned `cancel` on, and W92m (move a booking) `move`. The words follow (lib/account/words.ts); each press
// itself is still its slice's to build.
//
// W92d: the Dashboard's AttentionCards follow the same rule (each card shows its words; its button only once its press
// is built): a Payment needed booking's Pay now goes by `payBooking` (W92n: built); Replace card (a card expiring) and a
// failed payment's Update card by MEMBERSHIP_PRESSES.updateCard (W92h: built); Keep my membership (a membership
// cancelling) by `keepMembership` (W92g: built). A pass expiring has Book a Session, a link that is there now.

export type AccountPresses = { cancel: boolean; move: boolean; payBooking: boolean; addOns: boolean; addGuest: boolean }

/**
 * W92f: cancel is built (bookings and event bookings, whole booking; the Worker's `customer_cancels` kind still decides).
 * W92lmn: Add Add-on (W92l), Add Guest (WQ195) and Move Booking (W92m) are built, on the booking's own page, and Pay now
 * for a Payment needed booking (W92n), there and on the Dashboard; the Worker's `website_flows` kind, with staff's
 * `booking_changes`, still decides: switched off, the Worker says so in its words when one is opened.
 */
export const ACCOUNT_PRESSES: AccountPresses = { cancel: true, move: true, payBooking: true, addOns: true, addGuest: true }

/**
 * W92c: the Membership page's presses, drawn on MembershipCard (1104:19510) and built later: Cancel membership and Keep
 * my membership (W92g), Update card (W92h). Until a press is built it isn't offered (lib/account/membership.ts gives
 * no button for it), nor are the words that send the customer to it: a failed payment's "Update your card to keep your
 * membership." waits for `updateCard`.
 *
 * W92g: Cancel membership (its popup, lib/account/membership-cancel.ts) and Keep my membership (on the cancelling card
 * and the Dashboard's Membership ending) are built; the Worker's `customer_memberships` kind, with staff's
 * `membership_changes`, still decides (switched off, the Worker says so in its words).
 *
 * W92h: Update card is built (the card popup, components/account/CardPopup.tsx: on the Membership card, and on the
 * Dashboard's failed payment and card expiring items), with a failed payment's "Update your card to keep your
 * membership."; the Worker's `customer_cards` kind, with staff's `card_moves`, still decides (switched off, the Worker
 * says so in its words when Save card is pressed).
 *
 * W92i: `payNow` is built (pay a failed renewal now; Q-A3, WQ224; not drawn, G7). It has no button of its own: on a
 * failed payment, Update card's popup (the Membership card's, the Dashboard's failed payment's) also offers to pay the
 * renewal, its button reading "Save card and pay £45", or "Pay £45" with the saved card (lib/account/card.ts,
 * `cardTurnOf`; lib/account/card-pay.ts). The Worker's `customer_payments` kind, with staff's `payment_retries`, still
 * decides: switched off, the popup only saves a card, as before.
 */
export type MembershipPresses = { updateCard: boolean; cancelMembership: boolean; keepMembership: boolean; payNow: boolean }

export const MEMBERSHIP_PRESSES: MembershipPresses = { updateCard: true, cancelMembership: true, keepMembership: true, payNow: true }

/**
 * W92e: the words on Personal info that offer presses built later, hidden with them (WQ198): the email's note ("If you
 * change your email, we’ll send a 6-digit code…"), until Change email (W92j), the email showing as a field that can't
 * be changed until then. Save details and Save address are built (W92e). Preferences' Your data (Download my data,
 * Close my account) is W92o's, built: the Worker's `customer_close` kind, with staff's `membership_changes` for the close,
 * still decides (switched off, the Worker says so in its words when either is pressed or opened).
 *
 * W92h: Replace card is built, and with it Add card (only when there is no card, G14) and "Replace it at any time."
 * after the card's note (`replaceCard` is all three); the Worker's `customer_cards` kind still decides, as above.
 *
 * W92j: Change email is built (Q-A6 / WQ238): the email, with its note, is the press that opens the popup
 * (components/account/EmailChangePopup.tsx: the new address, then the 6-digit code Supabase sends to it). The Worker's
 * `customer_email` kind still decides: switched off, the popup's Send code is refused in the Worker's words before any
 * code is sent.
 */
export type DetailsPresses = { replaceCard: boolean; changeEmail: boolean }

export const DETAILS_PRESSES: DetailsPresses = { replaceCard: true, changeEmail: true }

/**
 * W92e: whether the guests' waiver reminders are sent (W92p, L-A13). Until they are, the WaiverNote over Resend waiver
 * email promises none (its first sentence, "We’ll remind Jim before your session.", waits: lib/account/words.ts).
 */
export const GUEST_WAIVER_REMINDERS = false

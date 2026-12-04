// WQ198 (4 Dec, a W92a follow-up): which of the account's change presses are built. Until a press is, the words that
// offer it stay hidden: the Bookings intro ("Move or cancel a booking up to 24 hours before it starts.") and the Events
// intro's cancel sentence ("Cancel before each event’s cut-off for store credit."). W92f (cancel online, bookings and
// events) turns `cancel` on; W92m (move a booking), after it, `move`. The words follow (lib/account/words.ts); each
// press itself is still its slice's to build.

export type AccountPresses = { cancel: boolean; move: boolean }

export const ACCOUNT_PRESSES: AccountPresses = { cancel: false, move: false }

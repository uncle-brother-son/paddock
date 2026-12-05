import type { CustomerResendOutput } from '@/contracts/customer-account'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'

// W92e: the account's presses as a story gives them (lib/account/writes.ts, `AccountWrites`): each answers at once.

/** A resend that went: the Worker's answer. */
export const SENT: AccountWrite<CustomerResendOutput> = { kind: 'done', answer: { status: 'sent' } }

/** A refusal in the Worker's words, with its reason and the field it names (none: null). */
export const refused = (message: string, reason: string, field: string | null = null): { kind: 'refused'; message: string; reason: string; field: string | null } => ({ kind: 'refused', message, reason, field })

/** The words the Worker gives while `customer_details` is off (server/rules/customer/account-words.ts). */
export const SWITCHED_OFF = refused("Sorry, we can't make this change online right now. Please try again later.", 'switched_off')

const NO_ANSWER = async () => ({ kind: 'no_answer' }) as const

/** Every press with no answer: a story gives the ones it presses. */
export const NO_WRITES: AccountWrites = {
  details: NO_ANSWER,
  address: NO_ANSWER,
  preferences: NO_ANSWER,
  guestWaiver: NO_ANSWER,
  attendeeWaiver: NO_ANSWER,
  giftCard: NO_ANSWER,
}

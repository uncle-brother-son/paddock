// Brief W89b (W89a plan 2.3 and 4; backend log 17): what the website's checkout says about a code it can't use and a
// field it can't go ahead without. The customer's words, never staff's. Drafted here; the lead and Wayne settle them on
// the preview (WQ139).
import 'server-only'
import type { CheckoutCodeReason, CheckoutFieldReason } from '@/contracts'

/** "Discount code or gift card" (log 17's errors; DiscountGiftCardField's "We don't recognise this code"). */
export const CODE_WORDS = {
  not_recognised: "We don't recognise this code.",
  expired: 'This code has expired.',
  already_used: "You've already used this discount code.",
  not_valid_for_bag: "This discount code isn't valid for the items in your bag.",
  minimum_spend: "Your bag doesn't reach this discount code's minimum spend.",
  limit_reached: 'This discount code has been used as many times as it can be.',
  one_discount_only: 'Only one discount code can be used per order.',
  no_balance: 'There is no balance left on this gift card.',
  not_needed: "This gift card isn't needed: the order is already paid for.",
  too_many_tries: 'Too many tries. Wait a minute and try again.',
} as const satisfies Record<CheckoutCodeReason, string>

/** A field's words, by what is wrong and which field it is. */
export const FIELD_WORDS = {
  required: {
    name: 'Enter a name.',
    firstName: 'Enter a first name.',
    lastName: 'Enter a last name.',
    email: 'Enter an email address.',
    dateOfBirth: 'Enter a date of birth.',
    line1: 'Enter the first line of the address.',
    city: 'Enter a town or city.',
    postcode: 'Enter a postcode.',
    address: 'Enter a delivery address.',
    people: "Enter everyone's details.",
  },
  invalid: {
    email: 'Enter a valid email address.',
    dateOfBirth: 'Enter a date of birth as DD/MM/YYYY.',
    postcode: 'Enter a UK postcode.',
    storeCredit: 'Enter the store credit in pounds and pence.',
  },
  under_18: 'Everyone must be 18 or over.',
  not_confirmed: 'Please confirm everyone else is 18 or over.',
} as const

export type RequiredField = keyof typeof FIELD_WORDS.required
export type InvalidField = keyof typeof FIELD_WORDS.invalid

/** The words for a field problem (`field` is the last part of its path's name). */
export function fieldWords(reason: CheckoutFieldReason, field: string): string {
  if (reason === 'required') return FIELD_WORDS.required[field as RequiredField] ?? FIELD_WORDS.required.people
  if (reason === 'invalid') return FIELD_WORDS.invalid[field as InvalidField] ?? "This isn't valid."
  return FIELD_WORDS[reason]
}

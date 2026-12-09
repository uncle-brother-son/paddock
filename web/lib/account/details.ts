import type { CustomerDetailsOutput } from '@/contracts/checkout'
import type { CustomerAddressSaveInput, CustomerDetailsSaveInput, CustomerPreferences, CustomerPreferencesSaveInput } from '@/contracts/customer-account'
import { londonToday } from '@/lib/book/book'
import { cardWords } from '@/lib/confirmation/order'

import type { NoteView } from './cancel'
import { ACCOUNT_DETAILS_COPY as COPY, ACCOUNT_EMAIL_COPY as EMAIL } from './words'

// W92e: what Personal info and Preferences show and send, from the Worker's reads (the details read the checkout uses,
// contracts/checkout.ts; the preferences read). Every word comes from lib/account/words.ts; nothing here asks anything.

// ---------------------------------------------------------------------------------------------------------------------
// Personal info: PersonalDetailsForm (05 Modules, 1080:11245)

/** The form as typed: the names and the mobile. The email and the date of birth are shown, never sent. */
export type DetailsForm = { firstName: string; lastName: string; phone: string }

export const detailsFormOf = (details: CustomerDetailsOutput): DetailsForm => ({ firstName: details.firstName, lastName: details.lastName, phone: details.phone ?? '' })

/**
 * Save details' input: the fields as typed (the Worker trims them, and says which it can't take), and `seen`, the fields
 * as the form last had them from the Worker (its read, or its last save's answer). W92e4: the Worker writes only the
 * fields changed since, so a change made elsewhere meanwhile is never undone.
 */
export const detailsInputOf = (form: DetailsForm, seen: DetailsForm): CustomerDetailsSaveInput => ({
  firstName: form.firstName,
  lastName: form.lastName,
  phone: form.phone,
  seen: { firstName: seen.firstName, lastName: seen.lastName, phone: seen.phone },
})

/**
 * W92j2 (WQ246, the W92j review's S1): the note under the email while the email change is stuck (the details read's
 * `emailChangeStuck`: the sign-in has an address another customer's record holds, which only the club can put right),
 * "We couldn’t finish changing your email. Please contact us.", "contact us" a link to the Contact page; null while it
 * isn't (the record and the sign-in agree again).
 */
export function emailStuckNote(details: Pick<CustomerDetailsOutput, 'emailChangeStuck'>): NoteView | null {
  if (!details.emailChangeStuck) return null
  return [
    { words: EMAIL.stuck.before, href: null },
    { words: EMAIL.stuck.link, href: EMAIL.contactAddress },
    { words: EMAIL.stuck.after, href: null },
  ]
}

/** "1990-01-01" as the field shows it, "01/01/1990"; empty with none held. */
export function dateOfBirthWords(dateOfBirth: string | null): string {
  const [year, month, day] = dateOfBirth?.split('-') ?? []
  return year && month && day ? `${day}/${month}/${year}` : ''
}

// ---------------------------------------------------------------------------------------------------------------------
// Personal info: AddressForm (05 Modules, 1080:11265)

export type AddressForm = { line1: string; line2: string; city: string; postcode: string }

export const NO_ADDRESS: AddressForm = { line1: '', line2: '', city: '', postcode: '' }

export const addressFormOf = (details: CustomerDetailsOutput): AddressForm =>
  details.address ? { line1: details.address.line1, line2: details.address.line2 ?? '', city: details.address.city, postcode: details.address.postcode } : NO_ADDRESS

/** Save address's input: the fields as typed. Remove's is `{ address: null }`. */
export const addressInputOf = (form: AddressForm): CustomerAddressSaveInput => ({ address: { line1: form.line1, line2: form.line2, city: form.city, postcode: form.postcode } })

/**
 * The field a refusal names, as the form knows it: the Worker names a field by its path in the input ("firstName",
 * "address.postcode"); the form by its own name ("postcode"). Null for none, or one the form doesn't show.
 */
export function formFieldOf<Form extends object>(field: string | null, form: Form): keyof Form | null {
  const name = field?.slice(field.lastIndexOf('.') + 1) ?? null
  return name !== null && Object.hasOwn(form, name) ? (name as keyof Form) : null
}

// ---------------------------------------------------------------------------------------------------------------------
// Personal info: SavedCard (04 Components, 1080:11873)

/**
 * The one saved card: its mark (`brand`: Stripe's, as PaymentMark takes it), "Visa •••• 1234", "Expires 08/28" (none
 * until the card's expiry is known: not drawn), and its StatusTag: "Expires soon" from the first day of its last month
 * (drawn), "Expired" from the first day after it (not drawn), by London's date, as the Dashboard's card item is
 * (server/rules/customer/account-dashboard.ts).
 */
export type SavedCardView = { brand: string; name: string; expires: string | null; tag: string | null }

const two = (number: number): string => String(number).padStart(2, '0')

/** The first day of a month as London's dates are written ("2028-08-01"), and of the month after it. */
const firstOf = (year: number, month: number): string => `${year}-${two(month)}-01`
const firstAfter = (year: number, month: number): string => (month === 12 ? firstOf(year + 1, 1) : firstOf(year, month + 1))

export function savedCardView(card: CustomerDetailsOutput['savedCard'], today: string = londonToday()): SavedCardView | null {
  if (!card) return null
  const { expMonth, expYear } = card
  const known = expMonth !== null && expYear !== null && expMonth >= 1 && expMonth <= 12
  const tag = known ? (today >= firstAfter(expYear, expMonth) ? COPY.expired : today >= firstOf(expYear, expMonth) ? COPY.expiresSoon : null) : null
  return {
    brand: card.brand ?? '',
    name: cardWords({ brand: card.brand, last4: card.last4 }) ?? card.last4,
    expires: known ? COPY.expires(expMonth, expYear) : null,
    tag,
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Preferences

/** The switches as they stand on the page. `birthdayTreat` null: no date of birth held, so not shown (G16). */
export type PreferencesForm = CustomerPreferences

/**
 * Save preferences' input: each switch as it stands; Birthday treat only when it is shown (left out, it is kept); and
 * `seen`, the switches as the page last had them from the Worker (its read, or its last save's answer). W92e2: the Worker
 * writes only the switches changed since, so a change made elsewhere meanwhile is never undone.
 */
export const preferencesInputOf = (form: PreferencesForm, seen: CustomerPreferences): CustomerPreferencesSaveInput => ({
  emailNews: form.emailNews,
  textMessages: form.textMessages,
  bookingReminders: form.bookingReminders,
  ...(form.birthdayTreat !== null ? { birthdayTreat: form.birthdayTreat } : {}),
  seen,
})

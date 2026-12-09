import { describe, expect, it } from 'vitest'

import type { CustomerDetailsOutput } from '@/contracts/checkout'

import {
  addressFormOf,
  addressInputOf,
  dateOfBirthWords,
  detailsFormOf,
  detailsInputOf,
  emailStuckNote,
  formFieldOf,
  NO_ADDRESS,
  preferencesInputOf,
  savedCardView,
  type AddressForm,
  type DetailsForm,
} from './details'

// W92e: what Personal info and Preferences show and send (lib/account/details.ts), with Figma's sample (Personal info
// 1062:7950): Bob Test, bob@gmail.com, 07700 900123, born 01/01/1990, 12 Market Street, Hebden Bridge, HX7 6AA,
// Visa •••• 1234 expiring 08/28.

const DETAILS: CustomerDetailsOutput = {
  firstName: 'Bob',
  lastName: 'Test',
  email: 'bob@gmail.com',
  phone: '07700 900123',
  dateOfBirth: '1990-01-01',
  address: { line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA' },
  savedCard: { brand: 'visa', last4: '1234', expMonth: 8, expYear: 2028 },
  storeCredit: '0.00',
  emailChangeStuck: false,
}

describe('PersonalDetailsForm', () => {
  it('W92j2 (WQ246): a stuck email change has its note under the email, "contact us" a link to the Contact page; none while it isn’t', () => {
    expect(emailStuckNote(DETAILS)).toBeNull()
    expect(emailStuckNote({ ...DETAILS, emailChangeStuck: true })).toEqual([
      { words: 'We couldn’t finish changing your email. Please ', href: null },
      { words: 'contact us', href: '/contact' },
      { words: '.', href: null },
    ])
  })

  it('the names and the mobile as typed, sent as typed (the Worker trims), with what the form showed (W92e4: `seen`); the email and the date of birth shown, never sent', () => {
    expect(detailsFormOf(DETAILS)).toEqual({ firstName: 'Bob', lastName: 'Test', phone: '07700 900123' })
    expect(detailsFormOf({ ...DETAILS, phone: null }).phone).toBe('')
    const seen = detailsFormOf(DETAILS)
    expect(detailsInputOf({ firstName: ' Rob ', lastName: 'Test', phone: '' }, seen)).toEqual({
      firstName: ' Rob ',
      lastName: 'Test',
      phone: '',
      seen: { firstName: 'Bob', lastName: 'Test', phone: '07700 900123' },
    })
    expect([dateOfBirthWords('1990-01-01'), dateOfBirthWords('2001-12-31'), dateOfBirthWords(null)]).toEqual(['01/01/1990', '31/12/2001', ''])
  })
})

describe('AddressForm', () => {
  it('the saved address in its fields (an empty second line as empty), none as empty fields; Save address sends them as typed', () => {
    expect(addressFormOf(DETAILS)).toEqual({ line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: 'HX7 6AA' })
    expect(addressFormOf({ ...DETAILS, address: null })).toEqual(NO_ADDRESS)
    expect(addressInputOf({ line1: '1 A Street', line2: 'Flat 2', city: 'Leeds', postcode: 'ls1 1aa' })).toEqual({ address: { line1: '1 A Street', line2: 'Flat 2', city: 'Leeds', postcode: 'ls1 1aa' } })
  })
})

describe('a refusal under the field it names', () => {
  it('by the last part of the Worker’s path, only for a field the form shows', () => {
    const details: DetailsForm = { firstName: '', lastName: '', phone: '' }
    expect([formFieldOf('firstName', details), formFieldOf('phone', details), formFieldOf('address.postcode', NO_ADDRESS)]).toEqual(['firstName', 'phone', 'postcode'])
    expect([formFieldOf('birthdayTreat', details), formFieldOf('email', details), formFieldOf('address', NO_ADDRESS), formFieldOf(null, details)]).toEqual([null, null, null, null])
    // Never a key every object has.
    expect(formFieldOf<AddressForm>('constructor', NO_ADDRESS)).toBeNull()
  })
})

describe('SavedCard', () => {
  const card = (expMonth: number | null, expYear: number | null, brand: string | null = 'mastercard') => ({ brand, last4: '9876', expMonth, expYear })

  it('as drawn (1080:11873): "Visa •••• 1234", "Expires 08/28", no tag before its last month', () => {
    expect(savedCardView(DETAILS.savedCard, '2026-12-05')).toEqual({ brand: 'visa', name: 'Visa •••• 1234', expires: 'Expires 08/28', tag: null })
    expect(savedCardView(null, '2026-12-05')).toBeNull()
  })

  it('"Expires soon" from the first day of its last month by London’s date, "Expired" from the first day after it (as the Dashboard)', () => {
    const march = card(3, 2027)
    expect(['2027-02-28', '2027-03-01', '2027-03-31', '2027-04-01', '2028-01-01'].map((today) => savedCardView(march, today)?.tag ?? null)).toEqual([
      null,
      'Expires soon',
      'Expires soon',
      'Expired',
      'Expired',
    ])
    // December: the month after it is next year's January.
    const december = card(12, 2026)
    expect(['2026-11-30', '2026-12-01', '2026-12-31', '2027-01-01'].map((today) => savedCardView(december, today)?.tag ?? null)).toEqual([null, 'Expires soon', 'Expires soon', 'Expired'])
    expect(savedCardView(card(1, 2027), '2026-12-05')?.expires).toBe('Expires 01/27')
  })

  it('an expiry not known (saved before 043) or not a month: no Expires line and no tag; no brand: "Card •••• 9876"', () => {
    for (const [month, year] of [
      [null, null],
      [3, null],
      [null, 2027],
      [13, 2027],
      [0, 2027],
    ] as const)
      expect(savedCardView(card(month, year), '2027-03-15')).toMatchObject({ expires: null, tag: null })
    expect(savedCardView(card(3, 2030, null), '2026-12-05')).toEqual({ brand: '', name: 'Card •••• 9876', expires: 'Expires 03/30', tag: null })
  })
})

describe('Preferences', () => {
  it('Save preferences sends each switch as it stands, Birthday treat only when shown (left out, the Worker keeps it), and what the page showed (W92e2: `seen`)', () => {
    const seen = { emailNews: false, textMessages: false, birthdayTreat: false, bookingReminders: true }
    expect(preferencesInputOf({ emailNews: true, textMessages: false, birthdayTreat: true, bookingReminders: false }, seen)).toEqual({
      emailNews: true,
      textMessages: false,
      birthdayTreat: true,
      bookingReminders: false,
      seen,
    })
    const noBirthday = { emailNews: false, textMessages: false, birthdayTreat: null, bookingReminders: true }
    expect(preferencesInputOf({ emailNews: false, textMessages: true, birthdayTreat: null, bookingReminders: true }, noBirthday)).toEqual({
      emailNews: false,
      textMessages: true,
      bookingReminders: true,
      seen: noBirthday,
    })
  })
})

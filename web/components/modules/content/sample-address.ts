import { addressDetails, type AddressContent, type AddressSettings } from '@/lib/contact/address'

// For the Address module's stories (W116): Site settings as Figma's sample has them (2296:40667), so the stories show
// what the module makes of them.

/** Figma's hours and address: Wednesday is in no entry, and so is Closed. */
export const SAMPLE_ADDRESS_SETTINGS: AddressSettings = {
  siteName: 'The Paddock Wellness Club',
  address: { line1: 'The Paddock', line2: 'Old Town', town: 'Hebden Bridge', county: null, postcode: 'HX7 8SW' },
  openingHours: [
    { days: ['Monday', 'Thursday', 'Friday', 'Saturday'], opens: '07:00', closes: '20:15' },
    { days: ['Tuesday'], opens: '11:30', closes: '17:30' },
    { days: ['Sunday'], opens: '07:00', closes: '19:15' },
  ],
}

export const SAMPLE_ADDRESS: AddressContent = { ...addressDetails(SAMPLE_ADDRESS_SETTINGS), heading: null, theme: null, sectionId: null }

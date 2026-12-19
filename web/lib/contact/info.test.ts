import { describe, expect, it } from 'vitest'

import { contactInfo, type ContactSettings } from './info'

// Brief W102: the email, phone and address under the Contact form, from Site settings.

const SETTINGS: ContactSettings = {
  email: 'info@thepaddockwellnessclub.co.uk',
  phone: '07484754422',
  address: { line1: 'The Paddock', line2: 'Old Town', town: 'Hebden Bridge', county: null, postcode: 'HX7 8SW' },
  mapsLink: null,
}

describe('the info under the form', () => {
  it('is Site settings’ email, phone and address, the address on Figma’s two lines', () => {
    expect(contactInfo(SETTINGS)).toEqual({
      email: 'info@thepaddockwellnessclub.co.uk',
      phone: { text: '07484754422', href: 'tel:07484754422' },
      address: {
        lines: ['The Paddock, Old Town,', 'Hebden Bridge, HX7 8SW'],
        href: 'https://www.google.com/maps/dir/?api=1&destination=The%20Paddock%2C%20Old%20Town%2C%20Hebden%20Bridge%2C%20HX7%208SW&destination_place_id=ChIJH9aN9bvre0gR3kba6QGx0ew',
      },
    })
  })

  it('a Maps link in Site settings is used in place of the directions', () => {
    expect(contactInfo({ ...SETTINGS, mapsLink: ' https://maps.app.goo.gl/abc ' }).address?.href).toBe('https://maps.app.goo.gl/abc')
    expect(contactInfo({ ...SETTINGS, mapsLink: '  ' }).address?.href).toContain('https://www.google.com/maps/dir/')
  })

  it('a phone typed with spaces is shown as typed and dialled without them', () => {
    expect(contactInfo({ ...SETTINGS, phone: ' +44 (0)1422 000 000 ' }).phone).toEqual({ text: '+44 (0)1422 000 000', href: 'tel:+441422000000' })
  })

  it('what Site settings leaves empty is left out', () => {
    const empty = { email: null, phone: null, address: null }
    expect(contactInfo(null)).toEqual(empty)
    expect(contactInfo({ email: ' ', phone: ' ', address: { line1: null, line2: ' ', town: null, county: null, postcode: null }, mapsLink: 'https://maps.app.goo.gl/abc' })).toEqual(empty)
    expect(contactInfo({ ...SETTINGS, address: { line1: 'The Paddock', line2: null, town: null, county: null, postcode: null } }).address?.lines).toEqual(['The Paddock'])
    expect(contactInfo({ ...SETTINGS, address: { line1: null, line2: null, town: 'Hebden Bridge', county: 'West Yorkshire', postcode: 'HX7 8SW' } }).address?.lines).toEqual(['Hebden Bridge, West Yorkshire, HX7 8SW'])
  })
})

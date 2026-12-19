import { describe, expect, it } from 'vitest'

import { addressDetails, CLOSED, openingDays, type AddressSettings } from './address'

// W116 (WQ393): the Address module's words are Site settings': the opening hours, a line a day, and the address, which
// goes to directions on Google Maps.

const hours = (days: string[], opens: string, closes: string) => ({ key: `${days[0]}-${opens}`, days, opens, closes })

/** Site settings as they are in Sanity (18 Dec): no entry names Wednesday. */
const LIVE: AddressSettings = {
  siteName: 'The Paddock Wellness Club',
  address: { line1: 'The Paddock', line2: 'Old Town', town: 'Hebden Bridge', county: null, postcode: 'HX7 8SW' },
  openingHours: [hours(['Monday', 'Thursday', 'Friday', 'Saturday'], '07:00', '20:15'), hours(['Tuesday'], '11:30', '17:30'), hours(['Sunday'], '07:00', '19:15')],
}

describe('the opening hours, a line for each day', () => {
  it("lists the week from Monday, with the times as Figma writes them, and a day in no entry Closed", () => {
    expect(openingDays(LIVE.openingHours)).toEqual([
      { day: 'Monday', hours: '7:00 - 20:15' },
      { day: 'Tuesday', hours: '11:30 - 17:30' },
      { day: 'Wednesday', hours: CLOSED },
      { day: 'Thursday', hours: '7:00 - 20:15' },
      { day: 'Friday', hours: '7:00 - 20:15' },
      { day: 'Saturday', hours: '7:00 - 20:15' },
      { day: 'Sunday', hours: '7:00 - 19:15' },
    ])
  })

  it('a day open twice has both, the earlier first, whichever was typed first', () => {
    const days = openingDays([hours(['Monday'], '17:00', '21:00'), hours(['Monday'], '7:00', '11:00')])
    expect(days[0]).toEqual({ day: 'Monday', hours: '7:00 - 11:00, 17:00 - 21:00' })
  })

  it('an entry with no days or half its times is left out, and with nothing left there are no lines at all', () => {
    expect(openingDays([])).toEqual([])
    expect(openingDays([hours([], '07:00', '20:00'), hours(['Monday'], '', '20:00'), hours(['Tuesday'], '07:00', ' ')])).toEqual([])
    expect(openingDays([hours(['Monday'], '', '20:00'), hours(['Tuesday'], '10:00', '12:00')]).map((one) => one.hours)).toEqual([CLOSED, '10:00 - 12:00', CLOSED, CLOSED, CLOSED, CLOSED, CLOSED])
  })
})

describe("the address and where it goes", () => {
  it("is on Figma's two lines (the footer's own), and goes to directions to the club by name, the name said once", () => {
    const details = addressDetails(LIVE)
    expect(details.address?.lines).toEqual(['The Paddock, Old Town,', 'Hebden Bridge, HX7 8SW'])
    expect(decodeURIComponent(details.address!.href)).toBe('https://www.google.com/maps/dir/?api=1&destination=The Paddock Wellness Club, Old Town, Hebden Bridge, HX7 8SW&destination_place_id=ChIJH9aN9bvre0gR3kba6QGx0ew')
    expect(details.directions).toBe(details.address!.href)
    expect(details.place).toBe('The Paddock Wellness Club')
  })

  it("keeps a first line that is not the club's name", () => {
    const details = addressDetails({ ...LIVE, address: { ...LIVE.address!, line1: '1 Mill Lane' } })
    expect(decodeURIComponent(details.directions)).toContain('destination=The Paddock Wellness Club, 1 Mill Lane, Old Town, Hebden Bridge, HX7 8SW')
  })

  it('with no address typed there is no address to show, and the directions are to the pin itself', () => {
    for (const settings of [{ ...LIVE, address: null }, { ...LIVE, address: { line1: ' ', line2: null, town: null, county: null, postcode: null } }]) {
      const details = addressDetails(settings)
      expect(details.address).toBeNull()
      expect(decodeURIComponent(details.directions)).toBe('https://www.google.com/maps/dir/?api=1&destination=53.7524552,-2.0023936&destination_place_id=ChIJH9aN9bvre0gR3kba6QGx0ew')
      expect(details.hours).toHaveLength(7)
    }
  })

  it('with Site settings not there to read, the map stands alone', () => {
    expect(addressDetails(null)).toEqual({ hours: [], address: null, place: 'The Paddock', directions: 'https://www.google.com/maps/dir/?api=1&destination=53.7524552%2C-2.0023936&destination_place_id=ChIJH9aN9bvre0gR3kba6QGx0ew' })
  })
})

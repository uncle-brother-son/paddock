import { WEEKDAYS } from '@/lib/dates'
import { directionsLink, PADDOCK } from '@/lib/map/place'
import type { SectionSettings } from '@/lib/modules/section'
import type { SiteSettings } from '@/lib/sanity/schemas'

import { contactInfo } from './info'

// Brief W116 (WQ391, WQ393): what the Address module says beside its map (Figma "Address", 2296:40715): the club's
// opening hours, a line for each day of the week, and its address, which goes to directions on Google Maps. All of it
// is Site settings' (Opening Hours, Address): an editor changes it in one place. What is empty there is left out here.

/** The week as the module lists it, Monday first: the site's one list of the days' names, which are the Studio's Opening Hours' too. */
export const WEEK = [...WEEKDAYS.slice(1), WEEKDAYS[0]]

/** What a day with no opening times says. */
export const CLOSED = 'Closed'

/** One line of the hours: "Monday", "7:00 - 20:15". */
export type OpeningDay = { day: string; hours: string }

/** A time as Figma writes it: "07:00" is "7:00"; "11:30" is as it is. */
const clock = (time: string): string => time.trim().replace(/^0(?=\d:)/, '')

/**
 * Every day of the week with its hours, Monday first. A day in no entry of Site settings' Opening Hours is Closed; one
 * in two (a morning and an evening) has both, the earlier first. With no opening hours at all there are no lines.
 */
export function openingDays(openingHours: SiteSettings['openingHours']): OpeningDay[] {
  const times = openingHours.filter((one) => one.opens.trim() !== '' && one.closes.trim() !== '' && one.days.length > 0)
  if (times.length === 0) return []
  return WEEK.map((day) => {
    const open = times
      .filter((one) => one.days.includes(day))
      .sort((a, b) => a.opens.trim().padStart(5, '0').localeCompare(b.opens.trim().padStart(5, '0')))
      .map((one) => `${clock(one.opens)} - ${clock(one.closes)}`)
    return { day, hours: open.length > 0 ? open.join(', ') : CLOSED }
  })
}

export type AddressSettings = Pick<SiteSettings, 'siteName' | 'address' | 'openingHours'>

export type AddressDetails = {
  hours: OpeningDay[]
  /** The address on its one or two lines, and the directions its link opens. */
  address: { lines: string[]; href: string } | null
  /** What the map's pin is called: the club's name. */
  place: string
  /** Directions to the club, for the card that stands in for a map that could not be drawn: to its address, or with none to the pin itself. */
  directions: string
}

const typed = (value: string | null | undefined): string | null => value?.trim() || null

/**
 * What Google Maps is asked the way to: the club's name and its address, on one line. Where the address's first line
 * is the start of the club's name ("The Paddock" of "The Paddock Wellness Club") it is not said twice.
 */
function destination(settings: AddressSettings): string | null {
  const address = settings.address
  if (!address) return null
  const name = typed(settings.siteName)
  const first = typed(address.line1)
  const parts = [name, first && name?.toLowerCase().startsWith(first.toLowerCase()) ? null : first, typed(address.line2), typed(address.town), typed(address.county), typed(address.postcode)]
  const rest = parts.slice(1).filter((part) => part !== null)
  return rest.length > 0 ? parts.filter((part) => part !== null).join(', ') : null
}

/** The module's words, from Site settings (null: Site settings could not be read; the map then stands alone). */
export function addressDetails(settings: AddressSettings | null): AddressDetails {
  const lines = settings ? (contactInfo({ email: null, phone: null, address: settings.address, mapsLink: null }).address?.lines ?? []) : []
  const to = settings ? destination(settings) : null
  const href = directionsLink(to ?? `${PADDOCK.lat},${PADDOCK.lng}`)
  return {
    hours: settings ? openingDays(settings.openingHours) : [],
    address: lines.length > 0 ? { lines, href } : null,
    place: typed(settings?.siteName) ?? 'The Paddock',
    directions: href,
  }
}

/** What the Address module is given: its section, its heading (for screen readers) and its words. */
export type AddressContent = SectionSettings & AddressDetails & { heading: string | null }

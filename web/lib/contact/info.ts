import type { SiteSettings } from '@/lib/sanity/schemas'

// Brief W102: the club's email, phone and address under the Contact form (Figma "Info", 1497:35560), from Site settings:
// an editor changes them in one place. What is empty there is left out here.

export type ContactSettings = Pick<SiteSettings, 'email' | 'phone' | 'address' | 'mapsLink'>

export type ContactInfo = {
  email: string | null
  phone: { text: string; href: string } | null
  /** The address on its one or two lines, and where its link goes. */
  address: { lines: string[]; href: string } | null
}

const typed = (value: string | null | undefined): string | null => value?.trim() || null
const joined = (parts: readonly (string | null)[]): string => parts.map(typed).filter((part) => part !== null).join(', ')

/** The club on Google Maps by its address, when Site settings has no Maps link. */
const mapSearch = (address: string): string => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`

export function contactInfo(settings: ContactSettings | null): ContactInfo {
  const phone = typed(settings?.phone)
  const address = settings?.address ?? null
  // Figma's two lines: the place and its road, then the town and the postcode.
  const lines = address ? [joined([address.line1, address.line2]), joined([address.town, address.county, address.postcode])].filter((line) => line !== '') : []
  return {
    email: typed(settings?.email),
    // "+44 (0)1422 ..." is dialled without the (0), which is only dialled inside the country.
    phone: phone ? { text: phone, href: `tel:${phone.replace(/\(0\)/g, '').replace(/[^\d+]/g, '')}` } : null,
    address:
      lines.length > 0
        ? { lines: lines.map((line, index) => (index < lines.length - 1 ? `${line},` : line)), href: typed(settings?.mapsLink) ?? mapSearch(lines.join(', ')) }
        : null,
  }
}

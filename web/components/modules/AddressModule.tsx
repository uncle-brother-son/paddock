import { Address } from '@/components/modules/content/Address'
import { addressDetails } from '@/lib/contact/address'
import { readSiteSettings } from '@/lib/frame/read'
import type { SectionSettings } from '@/lib/modules/section'

/**
 * The Address module (brief W116, WQ393): Site settings' opening hours and address beside the site's own map. With Site
 * settings not there to read, the map still stands, alone.
 */
export async function AddressModule({ heading, theme, sectionId }: SectionSettings & { heading: string | null }) {
  return <Address {...addressDetails(await readSiteSettings())} heading={heading} theme={theme} sectionId={sectionId} />
}

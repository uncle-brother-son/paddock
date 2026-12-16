import { ContactForm } from '@/components/modules/content/ContactForm'
import { contactInfo } from '@/lib/contact/info'
import { readSiteSettings } from '@/lib/frame/read'
import type { SectionSettings } from '@/lib/modules/section'

/**
 * The Contact Form module (brief W102): the form with Site settings' email, phone and address under it. With Site settings
 * not there to read, the form still stands, with nothing under it.
 */
export async function ContactFormModule({ theme, sectionId }: SectionSettings) {
  return <ContactForm {...contactInfo(await readSiteSettings())} theme={theme} sectionId={sectionId} />
}

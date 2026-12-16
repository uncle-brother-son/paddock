import { defineType } from 'sanity'
import { EnvelopeIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: the contact form, with the club's email, phone and address under it (brief W102). An editor only places
 * it: its fields, subjects and words are the site's own, the three lines under it are Site Settings' Email, Phone and
 * Address, and a message goes to Site Settings' Email. A link to the Contact page can pick the form's subject
 * (./linkTo.ts, Contact Form Subject).
 */
export const contactForm = defineType({
  name: 'contactForm',
  title: 'Contact Form',
  type: 'object',
  icon: EnvelopeIcon,
  description: "The form, with Site Settings' email, phone and address under it. Messages are sent to Site Settings' email",
  fieldsets: [sectionFieldset],
  fields: [...sectionFields()],
  preview: {
    prepare: () => ({ title: 'Contact Form', subtitle: "With Site Settings' email, phone and address" }),
  },
})

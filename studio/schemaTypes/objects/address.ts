import { defineField, defineType } from 'sanity'
import { PinIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: Address (W116, WQ393; Figma "Address"): the opening hours and the address beside a map with a pin on
 * the club. An editor only places it: the hours and the address are Site Settings' Opening Hours and Address, the
 * address goes to directions on Google Maps, and the map is the site's own (nothing is loaded from a map company).
 */
export const addressModule = defineType({
  name: 'address',
  title: 'Address and Map',
  type: 'object',
  icon: PinIcon,
  description: "Site Settings' opening hours and address, beside a map of where the club is",
  fieldsets: [sectionFieldset],
  fields: [
    defineField({
      name: 'heading',
      title: 'Heading',
      type: 'string',
      description: 'Optional. It is not shown on the page: it names this section for screen readers and search engines. Left empty it is "Opening hours and how to find us"',
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { heading: 'heading' },
    prepare({ heading }) {
      return { title: 'Address and Map', subtitle: heading || "Site Settings' opening hours and address, with the map" }
    },
  },
})

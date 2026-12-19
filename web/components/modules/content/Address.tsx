import { Fragment, useId } from 'react'

import { Icon } from '@/components/brand/Icon'
import { TextLink } from '@/components/ui/TextLink'
import type { AddressContent } from '@/lib/contact/address'

import { AddressMap, type MapLoader } from './AddressMap'
import { ModuleSection } from './ModuleSection'

/** The module's name for a screen reader when an editor gives it none. */
export const ADDRESS_HEADING = 'Opening hours and how to find us'

/** Figma's two small headings. */
export const ADDRESS_WORDS = { hours: 'Opening Hours:', address: 'Find us at:' } as const

type AddressProps = AddressContent & {
  /** For Storybook and tests: what brings the map (AddressMap.tsx). */
  loader?: MapLoader
  /** For Storybook and tests: reduced motion on (nothing stays in the window), whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * Where the hours and the address stay in the window from 768px, for a visitor who has not asked for less motion:
 * Figma's 275px down a window of 900px; on a shorter window a little above its middle; always clear of a header that stays.
 */
const HELD = 'md:motion-safe:sticky md:motion-safe:top-[max(calc(var(--header-room)_+_24px),min(275px,calc(50svh_-_150px)))]'

/**
 * Address (W116, WQ391, WQ393; Figma "Address", 2296:40715: desktop 2296:40667, mobile 2296:40714): the club's opening
 * hours and address beside the site's own map with a pin on The Paddock. The hours and the address are Site settings'
 * (lib/contact/address.ts): a line for each day of the week, and the address as the Contact page writes it, which opens
 * directions on Google Maps in a new tab. W118 (WQ407): they have no ground of their own and no space round them.
 *
 * From 768px the module is 900px tall with 80px above and below: the hours and the address on six of the grid's 24
 * columns and the map on the other eighteen, both the module's whole height. The hours and the address start level with the map's top and then
 * stay in the window while the map scrolls past them, as Figma's StikyGroup holds them (275px down a window of 900px;
 * on a shorter window a little above its middle, and always clear of a header that stays), until they are 24px above the
 * map's foot (the StikyGroup's own 24px). With reduced motion they stay level with the map's top.
 *
 * Below 768px they are the window's width, with the map 64px under them, 500px tall.
 *
 * With no hours and no address in Site settings the map stands alone, across the module's whole width.
 */
export function Address({ heading, hours, address, place, directions, theme, sectionId, loader, reducedMotion }: AddressProps) {
  const id = useId()
  const headingId = `${id}-heading`
  const hoursId = `${id}-hours`
  const info = hours.length > 0 || address !== null
  return (
    <ModuleSection module="address" theme={theme} sectionId={sectionId} aria-labelledby={headingId} className="flex flex-col gap-64 px-16 py-40 md:page-grid md:h-[900px] md:py-80">
      <h2 id={headingId} className="sr-only">
        {heading ?? ADDRESS_HEADING}
      </h2>
      {info ? (
        <div data-address="info" className="md:col-span-6">
          <div data-address="details" className={`flex flex-col gap-64 md:pb-24 ${reducedMotion === true ? '' : HELD}`}>
            {hours.length > 0 ? (
              <div data-address="hours" className="flex flex-col gap-16">
                <h3 id={hoursId} className="text-label-12 text-text-primary">
                  {ADDRESS_WORDS.hours}
                </h3>
                {/* Each word is trimmed to its capitals, so the room between two lines is a line's height and Figma's 4px, less the capitals. */}
                <dl aria-labelledby={hoursId} className="grid grid-cols-[auto_1fr] gap-x-32 gap-y-[calc(1.4em_+_4px_-_1cap)] text-copy-14 text-text-primary">
                  {hours.map((one) => (
                    <Fragment key={one.day}>
                      <dt className="text-copy-14">{one.day}</dt>
                      <dd className="text-copy-14">{one.hours}</dd>
                    </Fragment>
                  ))}
                </dl>
              </div>
            ) : null}
            {address ? (
              <div data-address="address" className="flex flex-col gap-16">
                <h3 className="text-label-12 text-text-primary">{ADDRESS_WORDS.address}</h3>
                <div className="flex items-end gap-4 text-text-muted-primary">
                  <TextLink href={address.href} newTab className="block">
                    {address.lines.map((line, index) => (
                      // The words are one address for a screen reader: each line after the first starts with a space.
                      <span key={index} className={`block ${index > 0 ? 'mt-4' : ''}`}>
                        {index > 0 ? ' ' : ''}
                        {line}
                      </span>
                    ))}
                  </TextLink>
                  <Icon name="arrow" className="-rotate-45" />
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      <AddressMap place={place} directions={directions} {...(loader ? { loader } : {})} className={`h-[500px] md:h-auto ${info ? 'md:col-span-18' : 'md:col-span-full'}`} />
    </ModuleSection>
  )
}

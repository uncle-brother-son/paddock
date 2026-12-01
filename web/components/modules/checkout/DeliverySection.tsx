'use client'

import { Icon } from '@/components/brand/Icon'
import { Toggle } from '@/components/ui/form-controls/Toggle'
import { TextLink } from '@/components/ui/TextLink'
import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'

import { AddressFields, type AddressFieldsProps } from './AddressFields'
import { Note, SectionTitle } from './parts'
import { ShippingMethod, type ShippingMethodProps } from './ShippingMethod'

/** Where "The Paddock, Old Town, ..." goes: not designed (W90a report); the map of that address, in a new tab. */
export const CLUB_MAP = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(COPY.clubAddress)}`

export type DeliverySectionProps = {
  /** Collect or Deliver can be chosen (something in the order can go either way: the Worker's `delivery.choice`). */
  choice: boolean
  method: 'collect' | 'deliver'
  onMethod: (method: 'collect' | 'deliver') => void
  /** Something is posted (`delivery.posted`): the address and the shipping method. */
  posted: boolean
  /** Something is collected (`delivery.collected`): where to pick it up. */
  collected: boolean
  address: AddressFieldsProps
  shipping: ShippingMethodProps
}

/**
 * Figma "DeliverySection" (05 Modules > Checkout, 947:4303). State=Collect: the title, "Your products can be delivered
 * or collected from The Paddock.", the Deliver / Collect Toggle (WQ155), and where to pick it up, its address as a Link 12 with
 * the arrow pointing out. State=Delivery: the title, the note, the Toggle, AddressFields, then ShippingMethod 64px
 * below. Shown only when something is posted or collected; the Toggle only when something can go either way, and the
 * pick-up words whenever something is collected (a collect-only product beside a posted one).
 */
export function DeliverySection({ choice, method, onMethod, posted, collected, address, shipping }: DeliverySectionProps) {
  return (
    <section aria-labelledby="checkout-delivery" data-checkout-section="delivery" className="flex flex-col gap-64">
      <div className="flex flex-col gap-16">
        <SectionTitle id="checkout-delivery">{COPY.delivery}</SectionTitle>
        {choice ? (
          <>
            <Note>{COPY.deliveryNote}</Note>
            <Toggle
              label={COPY.delivery}
              name="checkout-delivery-method"
              value={method}
              // WQ155 (Wayne, 1 Dec): Deliver on the left, Collect on the right (Deliver is still what a checkout opens on).
              options={[
                { value: 'deliver', label: COPY.deliver },
                { value: 'collect', label: COPY.collect },
              ]}
              onChange={onMethod}
              className="self-start"
            />
          </>
        ) : null}
        {collected ? (
          <>
            <Note>{COPY.pickUpFrom}</Note>
            <p className="flex items-center gap-4 text-copy-12 text-text-muted-primary">
              <TextLink href={CLUB_MAP} size={12} newTab>
                {COPY.clubAddress}
              </TextLink>
              <Icon name="arrow" className="-rotate-45" />
            </p>
          </>
        ) : null}
        {posted ? <AddressFields {...address} /> : null}
      </div>
      {posted ? <ShippingMethod {...shipping} /> : null}
    </section>
  )
}

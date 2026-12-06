'use client'

import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { TextInput } from '@/components/ui/form-controls/Field'
import { fieldIdOf } from '@/lib/checkout/check'
import type { AddressFields as Address } from '@/lib/checkout/form'
import { CHECKOUT_COPY as COPY, INFO_NOTES } from '@/lib/checkout/words'

export type AddressFieldsProps = {
  address: Address
  onAddress: (change: Partial<Address>) => void
  phone: string
  onPhone: (phone: string) => void
  textNews: boolean
  onTextNews: (on: boolean) => void
  /** The words under each field (the Worker's, by `delivery.address.<field>`), or none. */
  errors?: Partial<Record<keyof Address, string | null>>
}

/**
 * Figma "AddressFields" (05 Modules > Checkout, 956:17656), the address typed in (WQ95: no lookup, so the Address
 * field has no search icon): First name and Last name side by side, Address, "Apartment, suite, etc. (optional)",
 * Town or city and Postcode side by side, "United Kingdom" fixed (Input, State=disabled: UK only) with its ⓘ ("We
 * deliver in the UK only.", WQ205), "Mobile number (optional)" with its ⓘ, 8px apart; then "Text me with news and
 * offers", 12px below. A saved address fills the fields (W89a plan 5), and they can still be changed.
 */
export function AddressFields({ address, onAddress, phone, onPhone, textNews, onTextNews, errors = {} }: AddressFieldsProps) {
  const field = (key: keyof Address) => ({ id: fieldIdOf(`delivery.address.${key}`), error: errors[key] ?? null })
  return (
    <div data-checkout-address="" className="flex flex-col gap-12">
      <div className="flex flex-col gap-8">
        <div className="flex items-start gap-8">
          <TextInput className="min-w-0 flex-1" label={COPY.addressFirstName} autoComplete="shipping given-name" maxLength={100} value={address.firstName} onValue={(firstName) => onAddress({ firstName })} {...field('firstName')} />
          <TextInput className="min-w-0 flex-1" label={COPY.addressLastName} autoComplete="shipping family-name" maxLength={100} value={address.lastName} onValue={(lastName) => onAddress({ lastName })} {...field('lastName')} />
        </div>
        <TextInput label={COPY.addressLine1} autoComplete="shipping address-line1" maxLength={200} value={address.line1} onValue={(line1) => onAddress({ line1 })} {...field('line1')} />
        <TextInput label={COPY.addressLine2} autoComplete="shipping address-line2" maxLength={200} value={address.line2} onValue={(line2) => onAddress({ line2 })} {...field('line2')} />
        <div className="flex items-start gap-8">
          <TextInput className="min-w-0 flex-1" label={COPY.city} autoComplete="shipping address-level2" maxLength={100} value={address.city} onValue={(city) => onAddress({ city })} {...field('city')} />
          <TextInput className="min-w-0 flex-1" label={COPY.postcode} autoComplete="shipping postal-code" autoCapitalize="characters" maxLength={12} value={address.postcode} onValue={(postcode) => onAddress({ postcode })} {...field('postcode')} />
        </div>
        <TextInput label={COPY.countryLabel} value={COPY.country} onValue={() => {}} disabled icon="info" iconNote={INFO_NOTES.country} />
        <TextInput label={COPY.mobile} type="tel" autoComplete="tel" maxLength={40} icon="info" iconNote={INFO_NOTES.mobile} value={phone} onValue={onPhone} id={fieldIdOf('contact.phone')} />
      </div>
      <Checkbox checked={textNews} onChange={onTextNews}>
        {COPY.textNews}
      </Checkbox>
    </div>
  )
}

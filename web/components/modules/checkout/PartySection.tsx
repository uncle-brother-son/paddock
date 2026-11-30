'use client'

import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { TextInput } from '@/components/ui/form-controls/Field'
import { SecondaryButton } from '@/components/ui/buttons/Button'
import { fieldIdOf } from '@/lib/checkout/check'
import { DATE_LENGTH } from '@/lib/checkout/dates'
import type { PersonFields } from '@/lib/checkout/form'
import { CHECKOUT_COPY as COPY, INFO_NOTES } from '@/lib/checkout/words'

import { LinkButton, SectionTitle } from './parts'

/** What the account holder's own fields show when their account holds them (W89b's details): disabled, never sent back. */
export type HolderShown = { firstName: string | null; lastName: string | null; email: string | null; dateOfBirth: string | null }

export type PartySectionProps = {
  /** A session booking (SessionBookingSection, with the message) or an event (EventBookingSection). */
  kind: 'session' | 'event'
  /** Its place in the checkout quote: "bookings.0", "events.1" (the fields' ids and the Worker's paths). */
  path: string
  title: string
  /** "08:00 - Thursday 12 November - Public - 2 people". */
  line: string
  attending: boolean
  onAttending: (attending: boolean) => void
  /** One a place, the account holder first when attending. */
  people: readonly PersonFields[]
  onPerson: (index: number, change: Partial<PersonFields>) => void
  /** What the account holder's fields show filled in and disabled (signed in; a guest's email from Contact). */
  holder: HolderShown
  onRemove: (index: number) => void
  /** "Add a guest" / "Add an attendee": while another place can be had. */
  canAdd: boolean
  onAdd: () => void
  over18: boolean
  onOver18: (confirmed: boolean) => void
  /** The words under a field, by its path ("bookings.0.guests.1.email"), or none. */
  errorAt: (path: string) => string | null
  /** A session's message (Figma "Message"); none for an event. */
  message?: { include: boolean; onInclude: (include: boolean) => void; text: string; onText: (text: string) => void } | null
}

/**
 * Figma "SessionBookingSection" (948:10779) and "EventBookingSection" (948:10826), 05 Modules > Checkout: the same
 * layout. The title and its line; "I'm attending" (on at first); then one block a place, 8px inside: "You" (First name,
 * Last name, Email, Date of birth (DD/MM/YYYY) with its ⓘ) and "Guest 1"... with "Remove guest" (First name, Last
 * name, Email with its ⓘ); not attending, "Attendee 1"... and "Remove attendee", no date of birth (backend log 15b: only
 * the account holder gives one); the 18+ tick, wrapped, whenever anyone but the account holder comes (the Worker asks
 * for it then: `guestsOver18Confirmed`); 16px between them. 32px below: "Add a guest" (Button Type=secondary), while
 * there is room, then a session's Message ("Include a message to your booking" and its field).
 *
 * Signed in, the account holder's name and email are the account's, shown disabled, and their date of birth too when the
 * account holds one (backend log 10): never typed again, never sent back but the name.
 */
export function PartySection(props: PartySectionProps) {
  const { kind, path, title, line, attending, onAttending, people, onPerson, holder, onRemove, canAdd, onAdd, over18, onOver18, errorAt, message } = props
  const list = kind === 'session' ? 'guests' : 'attendees'
  const at = (index: number, field: string) => `${path}.${list}.${index}.${field}`
  const field = (index: number, name: string) => ({ id: fieldIdOf(at(index, name)), error: errorAt(at(index, name)) })
  const asksOver18 = !attending || people.length > 1
  const titleId = fieldIdOf(`${path}.title`)

  return (
    <section aria-labelledby={titleId} data-checkout-section={kind} className="flex flex-col gap-32">
      <div className="flex flex-col gap-16">
        <div className="flex flex-col gap-8">
          <SectionTitle id={titleId}>{title}</SectionTitle>
          <p className="text-copy-12 text-text-muted-primary">{line}</p>
        </div>
        <Checkbox checked={attending} onChange={onAttending}>
          {COPY.attending}
        </Checkbox>
        {people.map((person, index) => {
          const isHolder = attending && index === 0
          const label = isHolder ? COPY.you : attending ? COPY.guest(index) : COPY.attendee(index + 1)
          const removable = !isHolder && people.length > 1 && (attending || index > 0)
          return (
            <div key={index} data-checkout-person={index} className="flex flex-col gap-8">
              <div className="flex items-start justify-end gap-8">
                <p className="min-w-0 flex-1 text-copy-12 text-text-primary">{label}</p>
                {removable ? <LinkButton onClick={() => onRemove(index)}>{attending ? COPY.removeGuest : COPY.removeAttendee}</LinkButton> : null}
              </div>
              <div className="flex items-start gap-8">
                <TextInput
                  className="min-w-0 flex-1"
                  label={COPY.firstName}
                  autoComplete={isHolder ? 'given-name' : 'off'}
                  maxLength={100}
                  value={isHolder && holder.firstName !== null ? holder.firstName : person.firstName}
                  onValue={(firstName) => onPerson(index, { firstName })}
                  disabled={isHolder && holder.firstName !== null}
                  {...field(index, 'firstName')}
                />
                <TextInput
                  className="min-w-0 flex-1"
                  label={COPY.lastName}
                  autoComplete={isHolder ? 'family-name' : 'off'}
                  maxLength={100}
                  value={isHolder && holder.lastName !== null ? holder.lastName : person.lastName}
                  onValue={(lastName) => onPerson(index, { lastName })}
                  disabled={isHolder && holder.lastName !== null}
                  {...field(index, 'lastName')}
                />
              </div>
              {isHolder ? (
                <>
                  {/* The account holder's email is Contact's (the order's own): shown here as drawn, never typed twice. */}
                  <TextInput label={COPY.email} type="email" value={holder.email ?? ''} onValue={() => {}} disabled />
                  <TextInput
                    label={COPY.dateOfBirth}
                    inputMode="numeric"
                    autoComplete="bday"
                    maxLength={DATE_LENGTH}
                    icon="info"
                    iconNote={INFO_NOTES.dateOfBirth}
                    value={holder.dateOfBirth ?? person.dateOfBirth}
                    onValue={(dateOfBirth) => onPerson(index, { dateOfBirth })}
                    disabled={holder.dateOfBirth !== null}
                    {...field(index, 'dateOfBirth')}
                  />
                </>
              ) : (
                <TextInput label={COPY.email} type="email" autoComplete="off" maxLength={320} icon={index > 0 ? 'info' : null} iconNote={index > 0 ? INFO_NOTES.guestEmail : null} value={person.email} onValue={(email) => onPerson(index, { email })} {...field(index, 'email')} />
              )}
            </div>
          )
        })}
        {asksOver18 ? (
          <Checkbox wrapped checked={over18} onChange={onOver18} error={errorAt(`${path}.guestsOver18Confirmed`)} inputId={fieldIdOf(`${path}.guestsOver18Confirmed`)}>
            {kind === 'session' ? COPY.over18Booking : COPY.over18Event}
          </Checkbox>
        ) : null}
      </div>
      {canAdd ? (
        <SecondaryButton onClick={onAdd} className="self-start">
          {attending ? COPY.addGuest : COPY.addAttendee}
        </SecondaryButton>
      ) : null}
      {message ? <Message {...message} id={fieldIdOf(`${path}.message`)} /> : null}
    </section>
  )
}

/** Figma "Message" (952:13272): Include=No, the tick alone; Include=Yes, the tick and "Optional message" 16px below. */
export function Message({ include, onInclude, text, onText, id }: NonNullable<PartySectionProps['message']> & { id?: string }) {
  return (
    <div data-checkout-message="" className="flex flex-col gap-16">
      <Checkbox checked={include} onChange={onInclude}>
        {COPY.includeMessage}
      </Checkbox>
      {include ? <TextInput label={COPY.message} maxLength={500} value={text} onValue={onText} {...(id ? { id } : {})} /> : null}
    </div>
  )
}

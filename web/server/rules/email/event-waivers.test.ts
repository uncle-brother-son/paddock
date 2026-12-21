import { describe, expect, it } from 'vitest'
import { GUEST_ORDER } from '@/components/checkout/sample-confirmation'
import type { OrderView } from '@/contracts/order-view'
import { orderConfirmationProps } from './compose'
import { NO_PICTURES } from './pictures'

// Brief W90d4 item 1 (WQ178): the order confirmation email for an event whose own switch for the Sauna & Cold Plunge
// Disclaimer is off. The order read says of each place what it is asked (`waiverSigned` null: the disclaimer isn't
// asked and the place signed none; `eventWaiverSigned` null: the event has no waiver of its own), and the email's
// notes follow it, as the confirmation page's do (lib/confirmation/order.ts, `attendeeWaivers`): a place asked for
// nothing has no note and its guest is emailed no link. That no such email is owed is held in
// orders/order-view.test.ts, "W90d4 (WQ178)". W141 (WQ521): the guests' line ("Your guests need to sign…") is gone;
// the client's "Guest waivers" point is on every booking (`visit` set), whatever each place is asked.

const LINKS = { site: 'https://paddock.test', viewOrderUrl: 'https://paddock.test/o', receiptUrl: 'https://paddock.test/r', helpUrl: null }
const BASE = GUEST_ORDER.order as OrderView
const EVENT = BASE.events[0] as OrderView['events'][number]

/** The sample's event alone (no session, so the email's points are an event's), its two places as given. */
function eventOrder(holder: { waiverSigned: boolean | null; eventWaiverSigned: boolean | null }, guest: { waiverSigned: boolean | null; eventWaiverSigned: boolean | null }): OrderView {
  const [bob, jim] = EVENT.attendees as [OrderView['events'][number]['attendees'][number], OrderView['events'][number]['attendees'][number]]
  return { ...BASE, bookings: [], products: [], giftCards: [], delivery: null, events: [{ ...EVENT, attendees: [{ ...bob, ...holder }, { ...jim, ...guest }] }] }
}
const shown = (order: OrderView) => {
  const props = orderConfirmationProps(order, { orderNumber: 'PAD-1' }, LINKS, NO_PICTURES)
  const card = props.cards.find((one) => one.title === EVENT.name)
  return { notes: (card?.rows ?? []).map((row) => [row.name, row.note ?? null]), visit: props.visit }
}

describe("W90d4 (WQ178): the confirmation email's waiver notes follow what each event place is asked; W141: its points are an event's whatever is asked", () => {
  it('an event that asks for nothing: no note on either place (nobody was emailed a link); the event’s points (W141: Guest waivers on every booking)', () => {
    expect(shown(eventOrder({ waiverSigned: null, eventWaiverSigned: null }, { waiverSigned: null, eventWaiverSigned: null }))).toEqual({
      notes: [['Your place', null], ['Jim Test', null]],
      visit: 'event',
    })
  })

  it('an event that asks only its own waiver: accepted when that is signed, sent to the guest while it is not', () => {
    expect(shown(eventOrder({ waiverSigned: null, eventWaiverSigned: true }, { waiverSigned: null, eventWaiverSigned: false }))).toEqual({
      notes: [['Your place', '(Waiver accepted)'], ['Jim Test', '(Waiver sent to jim@gmail.com)']],
      visit: 'event',
    })
  })

  it('an event that asks for the disclaimer, as every event did: as before', () => {
    expect(shown(eventOrder({ waiverSigned: true, eventWaiverSigned: null }, { waiverSigned: false, eventWaiverSigned: null }))).toEqual({
      notes: [['Your place', '(Waiver accepted)'], ['Jim Test', '(Waiver sent to jim@gmail.com)']],
      visit: 'event',
    })
    // Both asked: accepted only when both are signed.
    expect(shown(eventOrder({ waiverSigned: true, eventWaiverSigned: false }, { waiverSigned: true, eventWaiverSigned: true })).notes).toEqual([
      ['Your place', null],
      ['Jim Test', '(Waiver accepted)'],
    ])
  })

  it('a disclaimer signed before the switch went off stays accepted', () => {
    expect(shown(eventOrder({ waiverSigned: true, eventWaiverSigned: null }, { waiverSigned: true, eventWaiverSigned: null })).notes).toEqual([
      ['Your place', '(Waiver accepted)'],
      ['Jim Test', '(Waiver accepted)'],
    ])
  })
})

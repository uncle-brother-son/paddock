import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import { GUEST_ORDER } from '@/components/checkout/sample-confirmation'
import type { OrderView } from '@/contracts/order-view'
import { OrderConfirmationEmail, ORDER_CONFIRMATION_WORDS } from '@/lib/email/order-confirmation'
import { orderConfirmationProps, plainTextOf } from './compose'
import { NO_PICTURES } from './pictures'

// Brief W141 part 2 (WQ521): the order confirmation's "Before you arrive" in the client's words, each point's label in
// bold, then "Make a day of it" ("Visit our website" to the blog, "get in touch" to the Contact page). Only with a
// session or an event booked; an event alone has "event" for "session" in Arrival and in Make a day of it. Guest
// waivers is on every booking, guests or not. The plain text says the same, in the same order.

const SITE = 'https://paddock.test'
const LINKS = { site: SITE, viewOrderUrl: `${SITE}/o`, receiptUrl: `${SITE}/r`, helpUrl: null }
const BASE = GUEST_ORDER.order as OrderView

/** The client's words, as the brief gives them, typed here again so a slip in the email's own copy shows. */
const CLIENT = {
  arrival: 'Please aim to arrive 10 minutes before your session to allow time to check in, but no earlier. Please note that arriving late will reduce your session time.',
  eventArrival: 'Please aim to arrive 10 minutes before your event starts to allow time to check in, but no earlier. Please note that arriving late will reduce your event time.',
  bring: 'Swimwear, indoor footwear and two towels – one to sit on in the sauna and one to dry yourself with afterwards. Towels and robes are available to hire on site.',
  parking: 'Limited parking is available on site. If our car park is full, additional on-street parking is available on Parrock Lane. Please park considerately and keep access clear.',
  changing: 'Changing facilities and showers are available on site.',
  most: 'You can add smoothies, hot chocolates, towel hire and robe hire to your booking in advance by logging into your account.',
  waivers: 'Please ensure that everyone attending has completed their waiver before arriving.',
  nestled: 'Nestled in the Yorkshire countryside, just above Hebden Bridge, The Paddock is the perfect place to slow down, unwind and reconnect.',
  local: (visit: string) =>
    `If you’re visiting from further afield or fancy exploring the local area before or after your ${visit}, we’d love to share our favourite walks, places to eat and hidden gems. Visit our website or simply get in touch for a few local recommendations.`,
  welcome: 'We look forward to welcoming you to The Paddock soon.',
  team: 'The Paddock Wellness Club Team',
}

const emailOf = async (order: OrderView) => {
  const props = orderConfirmationProps(order, { orderNumber: 'PAD-1' }, LINKS, NO_PICTURES)
  const html = await render(createElement(OrderConfirmationEmail, props))
  return { props, html, text: plainTextOf(html) }
}
const lines = (text: string): string[] => text.split('\n').map((line) => line.replaceAll(' ', ' ').trim())

/** The plain text from "Before you arrive:" up to "Find us at:", the blank lines left out. */
const section = (text: string): string[] => {
  const all = lines(text).filter((line) => line !== '')
  return all.slice(all.indexOf('Before you arrive:'), all.indexOf('Find us at:'))
}

const SESSION_ORDER: OrderView = { ...BASE, events: [] }
const EVENT_ORDER: OrderView = { ...BASE, bookings: [] }
const SHOP_ORDER: OrderView = { ...BASE, bookings: [], events: [] }

describe('W141 (WQ521): the order confirmation’s Before you arrive and Make a day of it', () => {
  it('the words are the client’s, word for word, with curly apostrophes and the en dash', () => {
    expect(ORDER_CONFIRMATION_WORDS.sessionPoints).toEqual([
      { label: 'Arrival:', text: CLIENT.arrival },
      { label: 'What to bring:', text: CLIENT.bring },
      { label: 'Parking:', text: CLIENT.parking },
      { label: 'Changing facilities:', text: CLIENT.changing },
      { label: 'Make the most of your visit:', text: CLIENT.most },
      { label: 'Guest waivers:', text: CLIENT.waivers },
    ])
    // An event: Arrival about the event; every other point the same.
    expect(ORDER_CONFIRMATION_WORDS.eventPoints[0]).toEqual({ label: 'Arrival:', text: CLIENT.eventArrival })
    expect(ORDER_CONFIRMATION_WORDS.eventPoints.slice(1)).toEqual(ORDER_CONFIRMATION_WORDS.sessionPoints.slice(1))
    // No straight apostrophe and no hyphen standing for the dash, in the points or in Make a day of it.
    const all = JSON.stringify([ORDER_CONFIRMATION_WORDS.sessionPoints, ORDER_CONFIRMATION_WORDS.eventPoints, ORDER_CONFIRMATION_WORDS.dayOfIt, ORDER_CONFIRMATION_WORDS.dayOfIt.local('session')])
    expect(all).not.toMatch(/'| - /)
    expect(all).toContain('two towels – one')
  })

  it('a session: the six points, each label in bold, then Make a day of it with its two links, then Find us, in the plain text too', async () => {
    const { props, html, text } = await emailOf(SESSION_ORDER)
    expect(props.visit).toBe('session')
    expect(section(text)).toEqual([
      'Before you arrive:',
      `• Arrival: ${CLIENT.arrival}`,
      `• What to bring: ${CLIENT.bring}`,
      `• Parking: ${CLIENT.parking}`,
      `• Changing facilities: ${CLIENT.changing}`,
      `• Make the most of your visit: ${CLIENT.most}`,
      `• Guest waivers: ${CLIENT.waivers}`,
      'Make a day of it',
      CLIENT.nestled,
      `If you’re visiting from further afield or fancy exploring the local area before or after your session, we’d love to share our favourite walks, places to eat and hidden gems. Visit our website ${SITE}/blog or simply get in touch ${SITE}/contact for a few local recommendations.`,
      CLIENT.welcome,
      CLIENT.team,
    ])
    for (const label of ['Arrival:', 'What to bring:', 'Parking:', 'Changing facilities:', 'Make the most of your visit:', 'Guest waivers:']) {
      expect(html, label).toContain(`<strong style="font-weight:700">${label}</strong>`)
    }
    // The links in the paragraph's own words, underlined, as the signed waiver copy's link is.
    expect(html).toMatch(new RegExp(`<a href="${SITE}/blog" style="[^"]*text-decoration:underline[^"]*"[^>]*>Visit our website</a>`))
    expect(html).toMatch(new RegExp(`<a href="${SITE}/contact" style="[^"]*text-decoration:underline[^"]*"[^>]*>get in touch</a>`))
    // Without the links' addresses, the paragraph is the client's.
    expect(html.replace(/<a [^>]*>([^<]*)<\/a>/g, '$1').replace(/<!-- -->/g, '')).toContain(CLIENT.local('session'))
  })

  it('an order with a session and an event is a session’s (as before W141)', async () => {
    expect((await emailOf(BASE)).props.visit).toBe('session')
  })

  it('an event alone: "event" for "session" in Arrival and in Make a day of it; the rest the same', async () => {
    const { props, text } = await emailOf(EVENT_ORDER)
    expect(props.visit).toBe('event')
    const words = section(text)
    expect(words[1]).toBe(`• Arrival: ${CLIENT.eventArrival}`)
    expect(words).toContain(`If you’re visiting from further afield or fancy exploring the local area before or after your event, we’d love to share our favourite walks, places to eat and hidden gems. Visit our website ${SITE}/blog or simply get in touch ${SITE}/contact for a few local recommendations.`)
    expect(words.join('\n')).not.toMatch(/session/)
    const session = section((await emailOf(SESSION_ORDER)).text)
    expect(words.slice(2, 7)).toEqual(session.slice(2, 7))
  })

  it('Guest waivers on every booking: with no guest, and with no guest emailed', async () => {
    const alone: OrderView = { ...SESSION_ORDER, bookings: SESSION_ORDER.bookings.map((b) => ({ ...b, seats: b.seats.filter((seat) => seat.holder) })) }
    expect(section((await emailOf(alone)).text)).toContain(`• Guest waivers: ${CLIENT.waivers}`)
    const eventAlone: OrderView = { ...EVENT_ORDER, events: EVENT_ORDER.events.map((e) => ({ ...e, attendees: e.attendees.filter((a) => a.holder) })) }
    expect(section((await emailOf(eventAlone)).text)).toContain(`• Guest waivers: ${CLIENT.waivers}`)
    // The old guests-only line is gone.
    expect((await emailOf(BASE)).html).not.toContain('Your guests need to sign')
  })

  it('a shop-only order is as it was: no Before you arrive, no Make a day of it, no Find us', async () => {
    const { props, html, text } = await emailOf(SHOP_ORDER)
    expect(props.visit).toBeNull()
    for (const words of ['Before you arrive', 'Make a day of it', 'Find us at', '/blog', '/contact', 'Guest waivers']) {
      expect(html, words).not.toContain(words)
      expect(text, words).not.toContain(words)
    }
  })
})

import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import { GenericEmail } from './generic-email'
import { OrderConfirmationEmail, ORDER_CONFIRMATION_WORDS } from './order-confirmation'
import { CLUB_ADDRESS, CLUB_MAP_URL, FIND_US_ARROW, SHARED_WORDS } from './parts'
import { GuestWaiverInviteEmail, SignedWaiverCopyEmail } from './waiver-emails'

// Brief W89f item 4: the checkout's emails work in mail clients as the sign-in email does (inline styles only, solid
// colours, pictures as PNGs on the site), show Figma's words in Figma's order, and never show Terms or Privacy until
// those pages exist. What each holds for a real order is held in server/rules/email/outbox.test.ts.

const site = 'https://paddock.test'
const confirmation = () =>
  render(
    createElement(OrderConfirmationEmail, {
      site,
      orderNumber: 'PAD-10482',
      preview: ORDER_CONFIRMATION_WORDS.intro,
      viewOrderUrl: `${site}/checkout/confirmation/o#token=t`,
      receiptUrl: `${site}/checkout/confirmation/o/receipt#token=t`,
      helpUrl: 'mailto:hello@paddock.test?subject=Help',
      posted: true,
      cards: [{ title: 'Contrast Therapy', tag: 'Upcoming', subline: '08:00 - Thursday 12 November - 60 min', rows: [{ name: 'Your place', note: '(Waiver accepted)', value: '1 credit' }], actions: [{ label: 'Add to calendar', href: `${site}/x` }] }],
      priceLines: [{ name: 'Subtotal', value: '£168' }],
      total: { note: '(Visa •••• 1234)', value: '£161' },
      beforeYouArrive: [...ORDER_CONFIRMATION_WORDS.sessionPoints],
    })
  )
const invite = () => render(createElement(GuestWaiverInviteEmail, { site, guestFirstName: 'Jim', bookedBy: 'Bob Test', kind: 'session', what: 'Contrast Therapy', when: '08:00 - Thursday 12 November - 60 min', waiverUrl: `${site}/waiver#l`, eventWaiver: false }))
const signed = () => render(createElement(SignedWaiverCopyEmail, { site, guestFirstName: 'Jim', kind: 'session', what: 'Contrast Therapy', when: '08:00 - Thursday 12 November - 60 min', waiverUrl: `${site}/waiver#l` }))
const generic = () => render(createElement(GenericEmail, { site, preview: 'p', title: 'Your gift card', paragraphs: ['Hi Sam.'], code: 'PWC-ABCD1234', sections: [{ label: 'Your gift card:', lines: ['Value: £60'] }], button: { label: 'Book a session', href: `${site}/book` } }))

describe('the checkout emails in mail clients (W89f item 4)', () => {
  it('inline styles only (no <style>, no class, no script, no see-through colour), en-GB, the wordmark and the Find us arrow as PNGs on the site', async () => {
    for (const html of [await confirmation(), await invite(), await signed(), await generic()]) {
      expect(html).not.toMatch(/<style|<script|<link |class="|rgba\(|var\(--/)
      expect(html).toContain('lang="en-GB"')
      expect(html).toContain(`src="${site}/email/paddock-wordmark.png"`)
      expect(html).not.toMatch(/Terms|Privacy/)
      expect(html).toContain(SHARED_WORDS.copyright)
    }
    expect(await invite()).toContain(`src="${site}${FIND_US_ARROW.path}"`)
  })

  it("Figma's words in Figma's order: the order confirmation's, the waiver invite's, the signed copy's (WQ135's line)", async () => {
    // From the heading on: the inbox preview line (hidden, before it) repeats the intro.
    const inOrder = (whole: string, words: string[]) => {
      const html = whole.slice(whole.indexOf("<h1"))
      const at = words.map((one) => html.indexOf(one))
      expect(at.every((index) => index >= 0)).toBe(true)
      expect(at).toEqual([...at].sort((a, b) => a - b))
    }
    inOrder((await confirmation()).replaceAll('&amp;', '&'), ['Thanks for your order', 'Here’s everything in your order.', 'We’ll email you tracking details', 'View your order', 'Order number: PAD-10482', 'Contrast Therapy', 'Subtotal', 'Total paid', 'Download receipt', 'Get help with this order', 'Before you arrive:', 'Find us at:', CLUB_ADDRESS, SHARED_WORDS.help])
    inOrder(await invite(), ['Sign your waiver', 'Hi Jim, Bob Test has booked you into a session at the Paddock.', 'Your session:', 'Contrast Therapy', 'Everyone needs to sign a waiver before their session. It only takes a minute.', 'Sign waiver', 'Before you arrive:', 'Find us at:', SHARED_WORDS.help])
    inOrder((await signed()).replace(/<!-- -->/g, ''), ['Your waiver is signed', 'Thanks Jim, you’re all set for your session at the Paddock.', 'Your session:', 'You can view the waiver you signed', '>here</a>.', 'Add to calendar', 'Before you arrive:', 'Find us at:'])
    expect(await invite()).toContain(`href="${CLUB_MAP_URL.replaceAll('&', '&amp;')}"`)
  })
})

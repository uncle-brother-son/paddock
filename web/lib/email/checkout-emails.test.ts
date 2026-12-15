import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import { GenericEmail } from './generic-email'
import { OrderConfirmationEmail, ORDER_CONFIRMATION_WORDS } from './order-confirmation'
import { CLUB_ADDRESS, CLUB_MAP_URL, FIND_US_ARROW, SHARED_WORDS } from './parts'
import { SignInCodeEmail } from './sign-in-code'
import { GuestWaiverInviteEmail, inviteBody, SignedWaiverCopyEmail, WAIVER_EMAIL_WORDS } from './waiver-emails'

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

  it('W92x (WQ217): every text style of every email, the sign-in email\'s too, sets its numbers on the baseline, as the site does', async () => {
    for (const html of [await confirmation(), await invite(), await signed(), await generic(), await render(createElement(SignInCodeEmail))]) {
      const withFont = [...html.matchAll(/style="([^"]*font-family:[^"]*)"/g)].map(([, style]) => style)
      expect(withFont.length).toBeGreaterThan(3)
      for (const style of withFont) expect(style).toContain('font-variant-numeric:lining-nums proportional-nums')
      // Wayne (7 Dec): the serif fallback is Times New Roman, whose digits sit on the baseline; Georgia's never do.
      expect(html).not.toContain('Georgia')
      expect(html).toMatch(/font-family:&#x27;GT Sectra Fine&#x27;, &#x27;Times New Roman&#x27;, serif/)
    }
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
    inOrder((await signed()).replace(/<!-- -->/g, ''), ['Your waiver is signed', 'Thanks Jim, you’re all set for your session at the Paddock.', 'Your session:', 'You can view the waiver you signed', '>here</a><span data-skip-in-text="true">.</span>', 'Add to calendar', 'Before you arrive:', 'Find us at:'])
    expect(await invite()).toContain(`href="${CLUB_MAP_URL.replaceAll('&', '&amp;')}"`)
  })
})

// Brief W90d4 item 1 (WQ178): an event can be set not to ask for the Sauna & Cold Plunge Disclaimer (its own switch in
// Sanity). A guest of such an event who is asked for its own waiver is sent an invite that names that waiver alone
// (`disclaimer: false`); one asked for neither is sent none (server/rules/email).
describe('the waiver invite says what is to be signed (W90d4, WQ178)', () => {
  const eventInvite = (props: { eventWaiver: boolean; disclaimer?: boolean }) =>
    render(createElement(GuestWaiverInviteEmail, { site, guestFirstName: 'Jim', bookedBy: 'Bob Test', kind: 'event', what: 'Aufguss', when: '16:00 - Sunday 27 December', waiverUrl: `${site}/waiver#l`, ...props }))
  const words = WAIVER_EMAIL_WORDS.invite

  it('the one sentence, by what the place is asked: a session; an event; an event with a waiver of its own too; an event with only its own', () => {
    expect(inviteBody({ kind: 'session', eventWaiver: false })).toBe('Everyone needs to sign a waiver before their session. It only takes a minute.')
    expect(inviteBody({ kind: 'event', eventWaiver: false })).toBe('Everyone needs to sign a waiver before the event. It only takes a minute.')
    expect(inviteBody({ kind: 'event', eventWaiver: true })).toBe('Everyone needs to sign a waiver before the event, and this event has a waiver of its own too. It only takes a minute.')
    expect(inviteBody({ kind: 'event', eventWaiver: true, disclaimer: true })).toBe(words.eventBodyWithOwnWaiver)
    expect(inviteBody({ kind: 'event', eventWaiver: true, disclaimer: false })).toBe('This event has a waiver of its own, which everyone needs to sign before the event. It only takes a minute.')
    // A session always asks for the club's waiver: the switch is an event's.
    expect(inviteBody({ kind: 'session', eventWaiver: false, disclaimer: false })).toBe(words.body)
  })

  it('an event that asks only its own waiver: the email says that, and nowhere that everyone signs a waiver as well', async () => {
    const html = await eventInvite({ eventWaiver: true, disclaimer: false })
    expect(html).toContain(words.eventBodyOwnWaiverOnly)
    expect(html).not.toContain('Everyone needs to sign a waiver')
    expect(html).not.toContain('of its own too')
    // The rest is the invite as it was: its title, the event, and its button to the guest's own page.
    for (const part of ['Sign your waiver', 'Hi Jim, Bob Test has booked you into an event at the Paddock.', 'Your event:', 'Aufguss', `href="${site}/waiver#l"`]) expect(html, part).toContain(part)
  })

  it('with the prop left out (every invite until now) or true, an event’s invite is as it was', async () => {
    const before = await eventInvite({ eventWaiver: true })
    expect(before).toContain(words.eventBodyWithOwnWaiver)
    expect(before).not.toContain(words.eventBodyOwnWaiverOnly)
    expect(await eventInvite({ eventWaiver: true, disclaimer: true })).toBe(before)
    expect(await eventInvite({ eventWaiver: false })).toContain(words.eventBody)
    // A session's invite never reads the switch.
    expect(await render(createElement(GuestWaiverInviteEmail, { site, guestFirstName: 'Jim', bookedBy: 'Bob Test', kind: 'session', what: 'Contrast Therapy', when: '08:00 - Thursday 12 November - 60 min', waiverUrl: `${site}/waiver#l`, eventWaiver: false, disclaimer: false }))).toBe(await invite())
  })
})

// Brief W90d2 item 5 (WQ176): the email's background (Surface/Primary) reaches the bottom of the mail window, not only
// the end of the email. A mail client reads a colour from different places, so it is in all of them: on <html> and
// <body> (as a style, and as `bgcolor` for a client that drops styles there), and on one outer table as wide and as
// tall as the window, which holds the email. The email itself is as it was, at the top of that table.
const SURFACE = '#f1eee3'
/** The email's own 600px table, as it has always been written. */
const EMAIL_TABLE = `<table align="center" width="100%" border="0" cellPadding="0" cellSpacing="0" role="presentation" style="max-width:600px;width:100%;background-color:${SURFACE}">`
/** The first tag of that name in the text, as written. */
const firstTag = (html: string, name: string): string => new RegExp(`<${name}\\b[^>]*>`).exec(html)?.[0] ?? ''
const styleOf = (tag: string): string => /\sstyle="([^"]*)"/.exec(tag)?.[1] ?? ''

describe('the checkout emails fill the mail window (W90d2 item 5, WQ176)', () => {
  it('the background colour is on <html> and <body> as a style and as bgcolor, each as tall as the window', async () => {
    for (const html of [await confirmation(), await invite(), await signed(), await generic()]) {
      const root = firstTag(html, 'html')
      expect(root).toContain(`bgcolor="${SURFACE}"`)
      expect(styleOf(root).split(';')).toEqual(expect.arrayContaining([`background-color:${SURFACE}`, 'height:100%']))
      const body = firstTag(html, 'body')
      expect(body).toContain(`bgcolor="${SURFACE}"`)
      expect(styleOf(body).split(';')).toEqual(expect.arrayContaining([`background-color:${SURFACE}`, 'height:100%', 'margin:0', 'padding:0']))
      // The language is the page's own all the way in (a client that keeps only the tables still has it).
      expect(html).not.toContain('lang="en"')
    }
  })

  it('one outer table as wide and as tall as the window holds the email, which stays at its top and is as it was', async () => {
    for (const html of [await confirmation(), await invite(), await signed(), await generic()]) {
      const inBody = html.slice(html.indexOf('<body'))
      const outer = firstTag(inBody, 'table')
      for (const attribute of ['role="presentation"', 'width="100%"', 'height="100%"', `bgcolor="${SURFACE}"`, 'border="0"', 'cellPadding="0"', 'cellSpacing="0"']) expect(outer).toContain(attribute)
      expect(styleOf(outer).split(';')).toEqual(expect.arrayContaining([`background-color:${SURFACE}`, 'height:100%', 'width:100%']))
      const inOuter = inBody.slice(inBody.indexOf(outer) + outer.length)
      const cell = firstTag(inOuter, 'td')
      expect(cell).toContain(`bgcolor="${SURFACE}"`)
      // A cell sets what it holds in its middle unless told otherwise: the email stays at the top of a tall window.
      expect(cell).toContain('valign="top"')
      expect(styleOf(cell).split(';')).toEqual(expect.arrayContaining([`background-color:${SURFACE}`, 'vertical-align:top', 'padding:0']))
      // Nothing that would move the email's own words: no `align` on the cell (it centres text in everything inside).
      expect(cell).not.toMatch(/\salign=/)
      // The email's own table is the cell's one child, exactly as it was before the outer table was put round it.
      expect(inOuter.slice(inOuter.indexOf(cell) + cell.length).startsWith(EMAIL_TABLE)).toBe(true)
      expect(html.split(EMAIL_TABLE)).toHaveLength(2)
      // The outer table is the first and the last thing drawn in the body (whatever a mail client keeps of the page,
      // the email is inside it), and the only thing given the window's height.
      expect(html).toMatch(/<\/table><\/td><\/tr><\/tbody><\/table>(?:<!--[^>]*-->)*<\/body><\/html>$/)
      expect(inBody.match(/height="100%"/g)).toHaveLength(1)
    }
  })

  it('every email has the one outer frame, the sign-in email’s too: the same <html>, <body>, outer table and cell', async () => {
    const frameOf = (html: string): string[] => {
      const inBody = html.slice(html.indexOf('<body'))
      const outer = firstTag(inBody, 'table')
      return [firstTag(html, 'html'), firstTag(html, 'body'), outer, firstTag(inBody.slice(inBody.indexOf(outer) + outer.length), 'td')]
    }
    const signIn = frameOf(await render(createElement(SignInCodeEmail)))
    for (const html of [await confirmation(), await invite(), await signed(), await generic()]) expect(frameOf(html)).toEqual(signIn)
  })
})

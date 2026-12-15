import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import { SignedWaiverCopyEmail } from '@/lib/email/waiver-emails'
import { plainTextOf } from './compose'

// Brief W90d3 (W90d2 noticed 1): the emails' plain-text version, a piece at a time. A mail client that shows no HTML
// shows this text, and makes its own links from the addresses in it: so an address must end where it ends (never run
// into the next button's words), and the words of two cells must stand apart. Each piece below is built as the emails
// build it (lib/email: tables for layout, react-email's Button, a muted note beside a name). Every real email is held
// the same way, whole, in outbox.test.ts.

/** react-email's Button as it is rendered: a link drawn as a block, its words in a span between two spans for Outlook. */
const button = (href: string, words: string): string =>
  `<a href="${href}" style="line-height:12px;text-decoration:none;display:inline-block;max-width:100%" target="_blank"><span><!--[if mso]><i hidden>&#8202;</i><![endif]--></span><span style="max-width:100%;display:inline-block">${words}</span><span><!--[if mso]><i hidden>&#8202;&#8203;</i><![endif]--></span></a>`
/** A layout table as the emails write one (react-email's Section is the same: one row, one cell). */
const table = (rows: string): string => `<table role="presentation" width="100%" cellPadding="0" cellSpacing="0"><tbody>${rows}</tbody></table>`
const section = (inside: string): string => table(`<tr><td>${inside}</td></tr>`)

const RECEIPT = 'https://paddock.test/checkout/confirmation/7b3c/receipt#token=v1.1828861200.rvx2GE-mtbHMoo_qp7lEJS8'
const HELP = 'mailto:hello@paddock.test?subject=Help%20with%20order%20PAD-10001'

describe("W90d3: the emails' plain-text version (compose.ts, plainTextOf)", () => {
  it("two buttons side by side are a line each: a link's address is never followed straight by the next button's words", () => {
    const text = plainTextOf(section(`${button(RECEIPT, 'Download receipt')}${button(HELP, 'Get help with this order')}`))
    expect(text).toBe(`Download receipt ${RECEIPT}\nGet help with this order hello@paddock.test?subject=Help%20with%20order%20PAD-10001`)
    // The address ends its line: what follows it is the line's end, never a letter.
    expect(text.split('\n')[0]?.endsWith(RECEIPT)).toBe(true)
  })

  it('a link standing by itself is written as every link is: no brackets round its address, and an address that is its own words written once', () => {
    expect(plainTextOf(section(button('https://paddock.test/book', 'Book a session')))).toBe('Book a session https://paddock.test/book')
    expect(plainTextOf(section(button('https://paddock.test/book', 'https://paddock.test/book')))).toBe('https://paddock.test/book')
    // The same link inside a sentence, for the same words either way.
    expect(plainTextOf('<p>Book at <a href="https://paddock.test/book">https://paddock.test/book</a> today.</p>')).toBe('Book at https://paddock.test/book today.')
  })

  it('a button under a paragraph, and a paragraph under a button, are apart as before', () => {
    const text = plainTextOf(`${section('<p>Here’s everything in your order.</p>')}${section(button(RECEIPT, 'View your order'))}${section('<p>Order number: PAD-10001</p>')}`)
    expect(text).toBe(`Here’s everything in your order.\n\nView your order ${RECEIPT}\n\nOrder number: PAD-10001`)
  })

  it('a row of a table is a line of its own, its cells a space apart; a note beside a name stands apart from it; an empty cell leaves no space behind', () => {
    const rows = table(
      [
        '<tr><th>Item</th><th>Price</th></tr>',
        '<tr><td style="vertical-align:top">Your place<span style="color:#77756d;padding-left:8px">(Waiver accepted)</span></td><td style="text-align:right">£20</td></tr>',
        '<tr><td style="vertical-align:top">Jim Test<span style="color:#77756d;padding-left:8px">(Waiver sent to jim@example.test)</span></td><td style="text-align:right">£20</td></tr>',
        '<tr><td style="vertical-align:top">One Towel Hire × 1</td><td style="text-align:right">£5</td></tr>',
        // A part set apart at the start of its cell stands apart from the words after it too.
        '<tr><td style="vertical-align:top"><span style="padding-right:8px">(Ready on arrival)</span>Robe × 2</td><td style="text-align:right">2 credits</td></tr>',
        '<tr><td style="vertical-align:top">Subtotal</td><td style="text-align:right"></td></tr>',
      ].join('')
    )
    expect(plainTextOf(rows)).toBe(
      ['Item Price', 'Your place (Waiver accepted) £20', 'Jim Test (Waiver sent to jim@example.test) £20', 'One Towel Hire × 1 £5', '(Ready on arrival) Robe × 2 2 credits', 'Subtotal'].join('\n')
    )
    // No line gains a space at either end, and no two spaces ever stand together.
    expect(plainTextOf(rows)).not.toMatch(/^ | $|  /m)
  })

  it('the gaps between blocks are as they were: a card under the 8px spacer between two cards still starts a blank line below it, and the totals a blank line below the last card', () => {
    const card = (title: string): string => table(`<tr><td><div style="width:96px;height:120px"></div></td><td>${table(`<tr><td>${title}</td><td><span>Sent</span></td></tr>`)}<p>Digital</p></td></tr>`)
    const spacer = '<div style="height:8px;line-height:8px;font-size:1px">&nbsp;</div>'
    const totals = table('<tr><td>Subtotal</td><td>£85</td></tr>')
    // The spacer's own line holds its no-break space, as before (it is the email's layout, not a word).
    const lines = plainTextOf(`${section(`${card('Gift Card')}${spacer}${card('Gift Card Two')}`)}${section(totals)}`).split('\n')
    expect(lines.map((line) => (line === String.fromCodePoint(0xa0) ? '(the spacer)' : line))).toEqual(['Gift Card Sent', '', 'Digital', '', '(the spacer)', '', 'Gift Card Two Sent', '', 'Digital', '', 'Subtotal £85'])
  })

  it('"Before you arrive": a point a line, its bullet a space before its words', () => {
    const points = table('<tr><td style="width:21px">•</td><td>Arrive 10 minutes before your session to check in.</td></tr><tr><td style="width:21px">•</td><td>Bring swimwear and a water bottle. Towels and robes can be hired.</td></tr>')
    expect(plainTextOf(`<p>Before you arrive:</p>${points}`)).toBe(
      ['Before you arrive:', '', '• Arrive 10 minutes before your session to check in.', '• Bring swimwear and a water bottle. Towels and robes can be hired.'].join('\n')
    )
  })

  it("a card: its title and its tag apart on one line, then each of its parts under it, and its button's address at a line's end", () => {
    const card = table(
      `<tr><td style="padding:16px;width:96px"><div style="width:96px;height:120px;background-color:#d6d2c2"></div></td><td style="vertical-align:top">${[
        table('<tr><td style="vertical-align:top">Contrast Therapy</td><td style="text-align:right"><span style="display:inline-block">Upcoming</span></td></tr>'),
        '<p style="margin:0">10:00 - Monday 16 November - 60 min - Public - Core - 2 people</p>',
        table('<tr><td>Your place<span style="padding-left:8px">(Waiver accepted)</span></td><td>£20</td></tr><tr><td>One Towel Hire × 1</td><td>£5</td></tr>'),
        section(button(RECEIPT, 'Add to calendar')),
      ].join('')}</td></tr>`
    )
    expect(plainTextOf(card)).toBe(
      ['Contrast Therapy Upcoming', '', '10:00 - Monday 16 November - 60 min - Public - Core - 2 people', '', 'Your place (Waiver accepted) £20', 'One Towel Hire × 1 £5', '', `Add to calendar ${RECEIPT}`].join('\n')
    )
  })

  it('a link inside a sentence stays in its sentence, as before: its words, its address, then the sentence carries on', () => {
    const text = plainTextOf('<p>You can view the waiver you signed <a href="https://paddock.test/waiver#guest.2f5e.v1.1828861200.oT1A3zTw" style="text-decoration:underline" target="_blank">here</a>.</p>')
    expect(text).toBe('You can view the waiver you signed here https://paddock.test/waiver#guest.2f5e.v1.1828861200.oT1A3zTw.')
  })

  it('W92z2 (N-emails 3): the signed waiver copy, from its own template: the page keeps "here." and the text’s line ends with the link', async () => {
    const waiverUrl = 'https://paddock.test/waiver#guest.2f5e.v1.1828861200.oT1A3zTw'
    const html = await render(createElement(SignedWaiverCopyEmail, { site: 'https://paddock.test', guestFirstName: 'Jim', kind: 'session', what: 'Contrast Therapy', when: '08:00 - Thursday 12 November - 60 min', waiverUrl }))
    const lines = plainTextOf(html).split('\n').map((line) => line.trim())
    expect(lines).toContain(`You can view the waiver you signed here ${waiverUrl}`)
    // Every line that holds the link ends with it (the sentence's, and Add to calendar's).
    const withLink = lines.filter((line) => line.includes(waiverUrl))
    expect(withLink).toHaveLength(2)
    for (const line of withLink) expect(line.endsWith(waiverUrl)).toBe(true)
    expect(html.replace(/<!-- -->/g, '')).toContain('>here</a><span data-skip-in-text="true">.</span>')
  })

  it('what the plain text never shows is still left out: pictures, and the preview line', () => {
    const text = plainTextOf(`<div data-skip-in-text="true">A preview line</div>${section('<a href="https://paddock.test"><img src="https://paddock.test/email/wordmark.png" alt="The Paddock Wellness Club"/></a>')}<h1>Thanks for your order</h1>`)
    expect(text).toBe('https://paddock.test\n\n\nTHANKS FOR YOUR ORDER')
  })
})

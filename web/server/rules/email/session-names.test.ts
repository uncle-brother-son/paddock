import { createElement } from 'react'
import { render } from 'react-email'
import { describe, expect, it } from 'vitest'
import { GenericEmail, type GenericEmailProps } from '@/lib/email/generic-email'
import { GuestWaiverInviteEmail, SignedWaiverCopyEmail } from '@/lib/email/waiver-emails'
import { cardTitleStyle, paddingTopsOf, textStylesOf } from '@/server/rules/testing/email-styles'

// Brief W94a item 3 (WQ257): a booking email draws its session's (or event's) name as the order confirmation's booking
// card draws its title. Figma (05 Emails, read 11 Dec 2026): the card's Title is Label 12, GT America Medium 12px,
// uppercase, 0.3px apart, on the booking's card and the event's alike. The emails Figma doesn't draw (the generic format:
// booking_confirmed, both moved ones, the three cancellations) give the name a line of its own in its section (`name`):
// 16 under the section's label, as Figma's SessionSection puts its body under its label, and 16 over the first line, as
// the card puts its line under its title (each less where its line puts the capitals). What each email says, and that
// each draws its name so, is held with its own rule (customer/booking-changes-move, -settle and cancel-emails tests).
// The two waiver emails, which Figma draws with the name in Copy 14, draw it so too: Wayne's choice when asked (11 Dec).

const site = 'https://paddock.test'
const email = (sections: GenericEmailProps['sections']) =>
  render(createElement(GenericEmail, { site, preview: 'p', title: 'Your booking has moved', paragraphs: ['Hi Sam.'], sections, button: { label: 'View your booking', href: `${site}/account` } }))
const NEW_TIME = { label: 'Your new time:', name: 'Contrast Therapy', lines: ['18:00 - Saturday 14 November - 60 min', '2 people'] }

describe('W94a (WQ257): a session’s name, drawn as the booking card draws its title', () => {
  it('the card’s title is Figma’s Label 12: GT America Medium 12px, uppercase, 0.3px apart', async () => {
    const style = (await cardTitleStyle()).split(';')
    expect(style).toEqual(expect.arrayContaining(['font-weight:500', 'font-size:12px', 'letter-spacing:0.3px', 'text-transform:uppercase']))
    expect(style.find((rule) => rule.startsWith('font-family:'))).toMatch(/^font-family:'GT America',/)
  })

  it('a section’s name: drawn exactly as the card’s title, on a line of its own between the section’s label and its lines', async () => {
    const html = await email([NEW_TIME])
    const title = await cardTitleStyle()
    expect(textStylesOf(html, 'Contrast Therapy')).toEqual([title])
    // The label and the lines as they were: the label in that style too (Label 12), the lines Copy 14.
    expect(textStylesOf(html, 'Your new time:')).toEqual([title])
    const [copy14, ...others] = textStylesOf(html, '2 people')
    expect(others).toEqual([])
    expect(copy14).toContain('font-size:14px')
    expect(textStylesOf(html, '18:00 - Saturday 14 November - 60 min')).toEqual([copy14])
    const at = ['Your new time:', 'Contrast Therapy', '18:00 - Saturday 14 November', '2 people'].map((words) => html.indexOf(words))
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  it('its gaps: 16 under the label and 16 over the first line; the lines 8 apart as before; a section with no name as it was', async () => {
    const named = await email([NEW_TIME])
    // Label 12 over Label 12: 16 less the label's 1.5 under its capitals and the name's 2 over them.
    expect(paddingTopsOf(named, 'Contrast Therapy')).toEqual(['12.5px'])
    // Label 12 over Copy 14: 16 less 1.5 and the line's 5.5.
    expect(paddingTopsOf(named, '18:00 - Saturday 14 November - 60 min')).toEqual(['9px'])
    expect(paddingTopsOf(named, '2 people')).toEqual(['8px'])
    const plain = await email([{ label: 'What you paid:', lines: ['£11'] }])
    expect(paddingTopsOf(plain, '£11')).toEqual(['9px'])
  })

  it('a section that ends with its name (no lines): the next block is 32 under the name, as under any line', async () => {
    // The button's own block: 32 less what is under the last line's capitals (Label 12's 1.5, Copy 14's 4.5).
    expect(await email([{ label: 'Your event:', name: 'Full Moon Sauna', lines: [] }])).toContain('padding:30.5px 16px 0px')
    expect(await email([NEW_TIME])).toContain('padding:27.5px 16px 0px')
  })

  it('Wayne (11 Dec, asked in W94a): the guest waiver invite and the signed copy too, which Figma draws with the name in Copy 14; a session’s and an event’s', async () => {
    const title = await cardTitleStyle()
    const session = { site, guestFirstName: 'Jim', kind: 'session' as const, what: 'Contrast Therapy', when: '08:00 - Thursday 12 November - 60 min', waiverUrl: `${site}/waiver#l` }
    const event = { ...session, kind: 'event' as const, what: 'Full Moon Sauna', when: '19:00 - Tuesday 1 December' }
    for (const props of [session, event]) {
      for (const html of [await render(createElement(GuestWaiverInviteEmail, { ...props, bookedBy: 'Bob Test', eventWaiver: props.kind === 'event' })), await render(createElement(SignedWaiverCopyEmail, props))]) {
        expect(textStylesOf(html, props.what)).toEqual([title])
        // As in the generic emails: 16 under "Your session:" (or "Your event:"), and the time 16 under the name.
        expect(paddingTopsOf(html, props.what)).toEqual(['12.5px'])
        expect(paddingTopsOf(html, props.when)).toEqual(['9px'])
      }
    }
  })
})

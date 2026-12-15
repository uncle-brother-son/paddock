import { fontOf, toastSaid } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { fakeStripe } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerDetailsOutput } from '@/contracts/checkout'
import type { AccountRead } from '@/lib/account/api'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import { londonToday } from '@/lib/book/book'

import { AccountDetails } from './AccountDetails'
import { AccountShell } from './AccountShell'
import { answered } from './sample-bookings'
import { NO_WRITES, refused, SWITCHED_OFF } from './sample-writes'

// W92e: the account's Personal info (Figma 02 Designs - Stage 1, Light: 1062:7950, on a phone 1081:12729; No saved
// cards 1180:23182) inside the account's layout, with Figma's sample: Bob Test, bob@gmail.com, 07700 900123, born
// 01/01/1990, 12 Market Street, Hebden Bridge, HX7 6AA, Visa •••• 1234 expiring 08/28. The Worker's answers are given
// at once; the login is a story's own. W92h: Replace card and Add card are shown, and open the card popup (its stories:
// AccountCard.stories.tsx); nothing presses them here. W92j: the email, with its note, is the press that opens Change
// email (its stories: AccountEmail.stories.tsx); nothing presses it here. W92j2: the note on an email change that
// couldn't finish (EmailChangeStuck...). A play waits for the fields, never the heading (it is there while the details
// are read).

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'

const DETAILS: CustomerDetailsOutput = {
  firstName: 'Bob',
  lastName: 'Test',
  email: 'bob@gmail.com',
  phone: '07700 900123',
  dateOfBirth: '1990-01-01',
  address: { line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA' },
  savedCard: { brand: 'visa', last4: '1234', expMonth: 8, expYear: 2028 },
  storeCredit: '0.00',
  emailChangeStuck: false,
}

/** London's month now, and the one before it: a card in its last month ("Expires soon"), and one gone by ("Expired"). */
const [YEAR, MONTH] = londonToday().split('-').map(Number) as [number, number]
const THIS_MONTH = { expMonth: MONTH, expYear: YEAR }
const LAST_MONTH = MONTH === 1 ? { expMonth: 12, expYear: YEAR - 1 } : { expMonth: MONTH - 1, expYear: YEAR }
const mmyy = ({ expMonth, expYear }: { expMonth: number; expYear: number }) => `${String(expMonth).padStart(2, '0')}/${String(expYear).slice(2)}`

/** The presses each story gives (each says how they answer). */
const SAVE_DETAILS = fn<AccountWrites['details']>(async () => ({ kind: 'done', answer: DETAILS }))
const SAVE_ADDRESS = fn<AccountWrites['address']>(async () => ({ kind: 'done', answer: DETAILS }))

const meta = {
  title: 'Account/Personal info',
  component: AccountShell,
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/details' } } },
  args: { children: null },
  render: (args) => (
    <AccountContext value={ACCOUNT}>
      <main className="flex min-h-dvh flex-col">
        <AccountShell {...args} />
      </main>
    </AccountContext>
  ),
} satisfies Meta<typeof AccountShell>

export default meta
type Story = StoryObj<typeof meta>

/** The page at its address, on a desktop or a phone (390). */
const shown = (children: ReactNode, device: 'desktop' | 'mobile' = 'desktop') => ({
  args: { children },
  globals: { viewport: { value: device, isRotated: false } },
})

/** W92h: the card popup's Stripe (never asked for here: the popup stays shut). */
const NO_STRIPE = fakeStripe()

const page = (details: CustomerDetailsOutput, writes: AccountWrites = NO_WRITES) => <AccountDetails token={TOKEN} ask={answered(details)} writes={writes} cardSeam={NO_STRIPE} />

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
/** Waits until the words' own font is in: a line that wraps, or a button's width, is measured in that font. */
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const form = (canvasElement: HTMLElement, name: 'details' | 'address') => canvasElement.querySelector(`[data-account-form="${name}"]`) as HTMLElement
const cardSection = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-account-section="card"]') as HTMLElement

/** The fields' words, as each shows them (its value, or its label where it is empty), and whether each is disabled. */
const fieldsOf = (part: HTMLElement) =>
  [...part.querySelectorAll('input')].map((input) => [input.getAttribute('placeholder'), input.value, input.disabled ? 'disabled' : 'open'])

/**
 * Personal info (1062:7950): the heading in Label 12, 16 to the fields (8 apart: the names side by side; the email with
 * its note about the 6-digit code, W92j: the press that opens Change email, drawn as the Input; the mobile; the date of
 * birth as it is, not to be changed here), 16 to Save details; 64 to Delivery address (the address, Apartment..., Town
 * or city and Postcode side by side, "United Kingdom" with its ⓘ), 16 to Save address and Remove, 8 apart; 64 to Saved
 * card: Visa •••• 1234, Expires 08/28 and Replace card (W92h), a third of the column wide and half as tall, 16 to its
 * note, which ends "Replace it at any time." (W92h).
 */
export const PersonalInfo: Story = {
  name: 'Personal info',
  ...shown(page(DETAILS)),
  play: async ({ canvas, canvasElement }) => {
    // The fields, not the heading: it is there while the details are read too.
    await canvas.findByRole('textbox', { name: 'First name' })
    const heading = canvas.getByRole('heading', { level: 1, name: 'Personal info' })
    await fontIn(heading)
    const details = form(canvasElement, 'details')
    const address = form(canvasElement, 'address')
    const card = cardSection(canvasElement)
    // W92j: the email is no field (it is the press below), so the form has four.
    await expect(fieldsOf(details)).toEqual([
      ['First name', 'Bob', 'open'],
      ['Last name', 'Test', 'open'],
      ['Mobile number', '07700 900123', 'open'],
      ['Date of birth (DD/MM/YYYY)', '01/01/1990', 'disabled'],
    ])
    await expect(fieldsOf(address)).toEqual([
      ['Address', '12 Market Street', 'open'],
      ['Apartment, suite, etc. (optional)', '', 'open'],
      ['Town or city', 'Hebden Bridge', 'open'],
      ['Postcode', 'HX7 6AA', 'open'],
      ['Country', 'United Kingdom', 'disabled'],
    ])
    await expect(within(details).getByText('Date of birth can’t be changed online. Contact us if it’s wrong.')).toBeVisible()
    // W92j: the email is the press that opens Change email: a button named by what it does and the address it shows,
    // which says it opens a dialog, with the note about the 6-digit code 8 under it and read after it.
    const email = within(details).getByRole('button', { name: 'Change email: bob@gmail.com' })
    const emailNote = within(details).getByText('If you change your email, we’ll send a 6-digit code to the new address to confirm it.')
    await expect([email.getAttribute('aria-haspopup'), email.getAttribute('aria-describedby')]).toEqual(['dialog', emailNote.id])
    await expect(gap(email, emailNote)).toBe(8)
    // W92j2: nothing stuck, so no note about it.
    await expect(details.querySelector('[data-email-stuck]')).toBeNull()
    // Drawn as the Input beside it (the mobile's): its size, its fill, its corners, its words' look and their place (16
    // in, at the middle of its height).
    const mobile = canvas.getByRole('textbox', { name: 'Mobile number' })
    const lookOf = (control: HTMLElement) => {
      const { backgroundColor, color, fontFamily, fontSize, fontWeight, paddingLeft, borderTopLeftRadius } = getComputedStyle(control)
      return [Math.round(box(control).width), Math.round(box(control).height), backgroundColor, color, fontFamily, fontSize, fontWeight, paddingLeft, borderTopLeftRadius]
    }
    await expect(lookOf(email)).toEqual(lookOf(mobile))
    const shownEmail = document.createRange()
    shownEmail.selectNodeContents(email.lastChild as Node)
    const [words, press] = [shownEmail.getBoundingClientRect(), box(email)]
    await expect(shownEmail.toString()).toBe('bob@gmail.com')
    await expect(Math.round(words.left - press.left)).toBe(16)
    await expect(Math.abs((words.top + words.bottom) / 2 - (press.top + press.bottom) / 2)).toBeLessThan(1)
    // By the keyboard it comes after Last name, and it shows the site's ring (2px, 2px out, in Text/Primary): it is a
    // button, so it has no focus state of a field's.
    canvas.getByRole('textbox', { name: 'Last name' }).focus()
    await userEvent.tab()
    await expect(document.activeElement).toBe(email)
    const ring = getComputedStyle(email)
    await expect([ring.outlineStyle, ring.outlineWidth, ring.outlineOffset]).toEqual(['solid', '2px', '2px'])
    await waitFor(() => expect(ring.outlineColor).toBe(ring.color))
    // W92e2 (WQ205): the country's ⓘ, pressed, says the club delivers in the UK only.
    await userEvent.click(within(address).getByRole('button', { name: 'About country' }))
    await expect(within(address).getByText('We deliver in the UK only.')).toBeVisible()
    await userEvent.keyboard('{Escape}')

    // The spacing as drawn: 16 under each heading, 8 between the fields, 16 to the buttons, 64 between the parts.
    const [detailsFields, detailsButton] = [details.children[1] as HTMLElement, details.children[2] as HTMLElement]
    await expect([gap(heading, detailsFields), gap(detailsFields, detailsButton)]).toEqual([16, 16])
    const rows = [...detailsFields.children] as HTMLElement[]
    await expect(rows.slice(1).map((row, index) => gap(rows[index] as HTMLElement, row))).toEqual([8, 8, 8])
    const [save, remove] = [canvas.getByRole('button', { name: 'Save address' }), canvas.getByRole('button', { name: 'Remove' })]
    await expect(Math.round(box(remove).left - box(save).right)).toBe(8)
    await expect([gap(details, address), gap(address, card)]).toEqual([64, 64])

    // The card: a third of the column, less its two 8px gaps, and half as tall as it is wide.
    const saved = card.querySelector('[data-saved-card]') as HTMLElement
    await expect(Math.round(box(saved).width)).toBe(Math.round((box(card).width - 16) / 3))
    await expect(Math.round(box(saved).height)).toBe(Math.round(box(saved).width / 2))
    await expect(within(saved).getByText('Visa •••• 1234')).toBeVisible()
    await expect(within(saved).getByText('Expires 08/28')).toBeVisible()
    await expect(saved.querySelector('[data-status-tag]')).toBeNull()
    // W92h: Replace card, the card's last part, 16 in and 16 up from its foot; the note says the card can be replaced.
    const replace = within(saved).getByRole('button', { name: 'Replace card' })
    await expect([Math.round(box(replace).left - box(saved).left), Math.round(box(saved).bottom - box(replace).bottom)]).toEqual([16, 16])
    const note = within(card).getByText('This card pays for your orders and your membership renewals. Replace it at any time.')
    await expect(gap(saved, note)).toBe(16)
    await expect(canvas.queryByRole('button', { name: /add card/i })).toBeNull()
    // The card popup is drawn shut, with nothing in it yet, and nothing of Stripe's asked for.
    const popup = canvasElement.querySelector('[data-card-popup="popup"]') as HTMLElement
    await expect(getComputedStyle(popup).visibility).toBe('hidden')
    await expect(popup.querySelector('[data-card-popup="methods"]')).toBeNull()
    await expect(NO_STRIPE.made).toEqual({ apple_pay: 0, google_pay: 0 })
    // W92j: the email popup is drawn shut too (its field out of reach of the keyboard and of a screen reader).
    const emailPopup = canvasElement.querySelector('[data-email-change="popup"]') as HTMLElement
    await expect(getComputedStyle(emailPopup).visibility).toBe('hidden')
    await expect(canvas.queryByRole('textbox', { name: 'New email address' })).toBeNull()
    await expect(canvas.queryByRole('dialog')).toBeNull()
  },
}

const STUCK_WORDS = 'We couldn’t finish changing your email. Please contact us.'
const stuckNote = (part: HTMLElement): HTMLElement | null => part.querySelector<HTMLElement>('[data-email-stuck]')

/** Copy 12 in Text/Muted Primary, 16 in, as the email's own note. */
const noteLook = (words: HTMLElement) => {
  const { color, fontFamily, fontSize, fontWeight, lineHeight, paddingLeft, paddingRight } = getComputedStyle(words)
  return [color, fontFamily, fontSize, fontWeight, lineHeight, paddingLeft, paddingRight]
}

/**
 * W92j2 (WQ246, the W92j review's S1; not drawn): an email change that couldn't finish (the details read's
 * `emailChangeStuck`: the sign-in has an address another customer's record holds, which only the club can put right).
 * Under the email's note, 8 under it and drawn as it is (Copy 12, Text/Muted Primary, 16 in): the lead's draft words, "We
 * couldn’t finish changing your email. Please contact us.", "contact us" a link to the Contact page in running text
 * (Link 12: underlined, in the note's colour). A screen reader hears it with the email, after its note. The email is
 * still the press that opens Change email (a change to an address no one holds finishes it), and the fields keep their
 * places, 8 apart.
 */
export const EmailChangeStuck: Story = {
  name: 'Personal info, email change stuck',
  ...shown(page({ ...DETAILS, emailChangeStuck: true })),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'First name' })
    const details = form(canvasElement, 'details')
    const email = within(details).getByRole('button', { name: 'Change email: bob@gmail.com' })
    const emailNote = within(details).getByText('If you change your email, we’ll send a 6-digit code to the new address to confirm it.')
    const stuck = stuckNote(details) as HTMLElement
    await expect(stuck).toHaveTextContent(STUCK_WORDS)
    await fontIn(stuck)
    await expect(stuck).toBeVisible()
    const link = within(stuck).getByRole('link', { name: 'contact us' })
    await expect(link).toHaveAttribute('href', '/contact')
    await expect([getComputedStyle(link).textDecorationLine, getComputedStyle(link).color]).toEqual(['underline', getComputedStyle(stuck).color])
    await expect(gap(emailNote, stuck)).toBe(8)
    await expect(noteLook(stuck)).toEqual(noteLook(emailNote))
    await expect(email.getAttribute('aria-describedby')).toBe(`${emailNote.id} ${stuck.id}`)
    await expect(email).not.toHaveAttribute('aria-disabled')
    const rows = [...(details.children[1] as HTMLElement).children] as HTMLElement[]
    await expect(rows.slice(1).map((row, index) => gap(rows[index] as HTMLElement, row))).toEqual([8, 8, 8])
    // By the keyboard: the email, then the note's link, then the mobile.
    email.focus()
    await userEvent.tab()
    await expect(document.activeElement).toBe(link)
    await userEvent.tab()
    await expect(document.activeElement).toBe(canvas.getByRole('textbox', { name: 'Mobile number' }))
  },
}

/** On a phone: the note wraps in the column, the link still in it, nothing sideways. */
export const EmailChangeStuckMobile: Story = {
  name: 'Personal info, email change stuck, on a phone',
  ...shown(page({ ...DETAILS, emailChangeStuck: true }), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'First name' })
    const details = form(canvasElement, 'details')
    const stuck = stuckNote(details) as HTMLElement
    await expect(stuck).toHaveTextContent(STUCK_WORDS)
    await fontIn(stuck)
    const link = within(stuck).getByRole('link', { name: 'contact us' })
    await expect(link).toBeVisible()
    await expect(box(link).right).toBeLessThanOrEqual(box(details).right)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * With Change email's press off (DETAILS_PRESSES.changeEmail): the email a field that can't be changed, with no note
 * but this one under it, 8 under the field, tied to it for a screen reader.
 */
export const EmailChangeStuckPressOff: Story = {
  name: 'Personal info, email change stuck, Change email off',
  ...shown(<AccountDetails token={TOKEN} ask={answered({ ...DETAILS, emailChangeStuck: true })} writes={NO_WRITES} cardSeam={NO_STRIPE} presses={{ replaceCard: true, changeEmail: false }} />),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'First name' })
    const details = form(canvasElement, 'details')
    const field = within(details).getByRole('textbox', { name: 'Email' }) as HTMLInputElement
    await expect([field.value, field.disabled]).toEqual(['bob@gmail.com', true])
    await expect(within(details).queryByRole('button', { name: /change email/i })).toBeNull()
    const stuck = stuckNote(details) as HTMLElement
    await expect(stuck).toHaveTextContent(STUCK_WORDS)
    await fontIn(stuck)
    await expect(within(stuck).getByRole('link', { name: 'contact us' })).toHaveAttribute('href', '/contact')
    await expect(gap(field, stuck)).toBe(8)
    await expect(field.getAttribute('aria-describedby')).toBe(stuck.id)
    const rows = [...(details.children[1] as HTMLElement).children] as HTMLElement[]
    await expect(rows.slice(1).map((row, index) => gap(rows[index] as HTMLElement, row))).toEqual([8, 8, 8])
  },
}

/** On a phone (1081:12729): the names and the town and postcode still side by side; the card the column's width. */
export const PersonalInfoMobile: Story = {
  name: 'Personal info, on a phone',
  ...shown(page(DETAILS), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    const first = await canvas.findByRole('textbox', { name: 'First name' })
    await fontIn(canvas.getByRole('heading', { level: 1, name: 'Personal info' }))
    const last = canvas.getByRole('textbox', { name: 'Last name' })
    await expect(Math.round(box(first).top)).toBe(Math.round(box(last).top))
    const card = cardSection(canvasElement)
    const saved = card.querySelector('[data-saved-card]') as HTMLElement
    await expect(Math.round(box(saved).width)).toBe(Math.round(box(card).width))
    await expect(Math.round(box(saved).height)).toBe(Math.round(box(saved).width / 2))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    // WQ252: every field's words are 16px under 768px, so a phone doesn't zoom in; the email, a press drawn as a field,
    // follows them (its words are no different from the fields' beside it).
    const typed = [...canvasElement.querySelectorAll<HTMLInputElement>('[data-account-form] input')]
    await expect(typed).toHaveLength(9)
    await expect([...new Set(typed.map((field) => getComputedStyle(field).fontSize))]).toEqual(['16px'])
    const email = canvas.getByRole('button', { name: 'Change email: bob@gmail.com' })
    await expect([getComputedStyle(email).fontSize, Math.round(box(email).height)]).toEqual(['16px', Math.round(box(first).height)])
  },
}

/**
 * No saved card (1180:23182): W92h's Add card tile where the card would be (a third of the column, half as tall, "Add
 * card" in its middle; WQ225: its corners 4, as the saved card's), 16 under the heading, and 16 under it the note
 * (WQ226's words: a card can be added here now, so the drawn "A card you save at checkout will show here." went). G14:
 * no Replace card.
 */
export const NoSavedCard: Story = {
  name: 'Personal info, no saved card',
  ...shown(page({ ...DETAILS, savedCard: null })),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'First name' })
    const card = cardSection(canvasElement)
    await expect(card.querySelector('[data-saved-card]')).toBeNull()
    const tile = card.querySelector('[data-add-card-tile]') as HTMLElement
    const add = within(tile).getByRole('button', { name: 'Add card' })
    await fontIn(add)
    await expect(Math.round(box(tile).width)).toBe(Math.round((box(card).width - 16) / 3))
    await expect(Math.round(box(tile).height)).toBe(Math.round(box(tile).width / 2))
    await expect(Math.abs((box(tile).left + box(tile).right) / 2 - (box(add).left + box(add).right) / 2)).toBeLessThan(1)
    await expect(Math.abs((box(tile).top + box(tile).bottom) / 2 - (box(add).top + box(add).bottom) / 2)).toBeLessThan(1)
    const note = within(card).getByText('No saved card yet. Add one here, or save one at checkout.')
    await expect(getComputedStyle(tile).borderTopLeftRadius).toBe('4px')
    await expect([gap(within(card).getByRole('heading', { level: 2, name: 'Saved card' }), tile), gap(tile, note)]).toEqual([16, 16])
    await expect(canvas.queryByRole('button', { name: /replace card/i })).toBeNull()
  },
}

/** On a phone (1180:23367): the tile the column's width, half as tall. */
export const NoSavedCardMobile: Story = {
  name: 'Personal info, no saved card, on a phone',
  ...shown(page({ ...DETAILS, savedCard: null }), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'First name' })
    const card = cardSection(canvasElement)
    const tile = card.querySelector('[data-add-card-tile]') as HTMLElement
    await fontIn(within(tile).getByRole('button', { name: 'Add card' }))
    await expect(Math.round(box(tile).width)).toBe(Math.round(box(card).width))
    await expect(Math.round(box(tile).height)).toBe(Math.round(box(tile).width / 2))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** A card in its last month (1080:11873's third): "Expires soon", from the first of that month by London's date. */
export const CardExpiresSoon: Story = {
  name: 'Personal info, card expires soon',
  ...shown(page({ ...DETAILS, savedCard: { brand: 'mastercard', last4: '9876', ...THIS_MONTH } })),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'First name' })
    const saved = cardSection(canvasElement).querySelector('[data-saved-card]') as HTMLElement
    await expect(within(saved).getByText('Mastercard •••• 9876')).toBeVisible()
    await expect(within(saved).getByText(`Expires ${mmyy(THIS_MONTH)}`)).toBeVisible()
    await expect(saved.querySelector('[data-status-tag]')).toHaveTextContent('Expires soon')
  },
}

/** Not drawn: a card whose last month has gone by: "Expired". */
export const CardExpired: Story = {
  name: 'Personal info, card expired',
  ...shown(page({ ...DETAILS, savedCard: { brand: 'mastercard', last4: '9876', ...LAST_MONTH } })),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'First name' })
    const saved = cardSection(canvasElement).querySelector('[data-saved-card]') as HTMLElement
    await expect(within(saved).getByText(`Expires ${mmyy(LAST_MONTH)}`)).toBeVisible()
    await expect(saved.querySelector('[data-status-tag]')).toHaveTextContent('Expired')
  },
}

/** Not drawn: a card saved before its expiry was kept (043), until the card-expiry fill reads it: no Expires line. */
export const CardExpiryNotKnown: Story = {
  name: 'Personal info, card expiry not known yet',
  ...shown(page({ ...DETAILS, savedCard: { brand: 'visa', last4: '1234', expMonth: null, expYear: null } })),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'First name' })
    const saved = cardSection(canvasElement).querySelector('[data-saved-card]') as HTMLElement
    await expect(within(saved).getByText('Visa •••• 1234')).toBeVisible()
    await expect(within(saved).queryByText(/expires/i)).toBeNull()
    await expect(saved.querySelector('[data-status-tag]')).toBeNull()
  },
}

/**
 * Not drawn: no date of birth kept, no mobile and no address: the date of birth empty, with its own note (the lead's
 * draft words); the address's fields empty and no Remove.
 */
export const NothingKept: Story = {
  name: 'Personal info, no date of birth, mobile or address',
  ...shown(page({ ...DETAILS, phone: null, dateOfBirth: null, address: null })),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'First name' })
    await expect(fieldsOf(form(canvasElement, 'details')).slice(2)).toEqual([
      ['Mobile number', '', 'open'],
      ['Date of birth (DD/MM/YYYY)', '', 'disabled'],
    ])
    await expect(canvas.getByText('We don’t have your date of birth. Contact us to add it.')).toBeVisible()
    await expect(fieldsOf(form(canvasElement, 'address')).slice(0, 4).map(([, value]) => value)).toEqual(['', '', '', ''])
    await expect(canvas.getByRole('button', { name: 'Save address' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Remove' })).toBeNull()
  },
}

/**
 * Save details: the names and the mobile as typed are sent (never the email or the date of birth), with what the form
 * showed (W92e4: `seen`) and a press key; the fields then show the Worker's answer, and "Details saved" in a toast
 * (Figma's Toast, Type=success).
 */
export const SaveDetails: Story = {
  name: 'Personal info, Save details',
  ...shown(page(DETAILS, { ...NO_WRITES, details: SAVE_DETAILS })),
  play: async ({ canvas, canvasElement }) => {
    SAVE_DETAILS.mockReset()
    SAVE_DETAILS.mockImplementation(async (_login, _key, input) => ({ kind: 'done', answer: { ...DETAILS, phone: (input.phone ?? '').trim() || null } }))
    const mobile = await canvas.findByRole('textbox', { name: 'Mobile number' })
    await userEvent.clear(mobile)
    await userEvent.type(mobile, '07700 900456 ')
    await userEvent.click(canvas.getByRole('button', { name: 'Save details' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Details saved')
    await expect(SAVE_DETAILS).toHaveBeenCalledTimes(1)
    const [login, key, input] = SAVE_DETAILS.mock.calls[0] as Parameters<AccountWrites['details']>
    await expect([login, input]).toEqual(['story-login', { firstName: 'Bob', lastName: 'Test', phone: '07700 900456 ', seen: { firstName: 'Bob', lastName: 'Test', phone: '07700 900123' } }])
    await expect(key.length).toBeGreaterThanOrEqual(16)
    // The Worker's answer, trimmed.
    await expect(mobile).toHaveValue('07700 900456')
  },
}

/**
 * W92e4 (the W92e3 report's noticed 1): what the form showed is its read, or its own last save's answer; never the
 * address save's (which may carry a mobile changed elsewhere meanwhile, which the form doesn't show). The Worker writes
 * only the fields changed from it, so the mobile changed elsewhere is kept.
 */
export const SaveDetailsSendsWhatItShowed: Story = {
  name: 'Personal info, Save details sends what the form showed',
  ...shown(page(DETAILS, { ...NO_WRITES, details: SAVE_DETAILS, address: SAVE_ADDRESS })),
  play: async ({ canvas, canvasElement }) => {
    SAVE_ADDRESS.mockReset()
    SAVE_ADDRESS.mockResolvedValue({ kind: 'done', answer: { ...DETAILS, phone: '07700 900777' } })
    SAVE_DETAILS.mockReset()
    SAVE_DETAILS.mockImplementation(async (_login, _key, input) => ({ kind: 'done', answer: { ...DETAILS, firstName: input.firstName.trim(), phone: '07700 900777' } }))
    const first = await canvas.findByRole('textbox', { name: 'First name' })
    const mobile = canvas.getByRole('textbox', { name: 'Mobile number' })
    // Save address answers with the mobile changed elsewhere; the details form still shows the one it showed.
    await userEvent.click(canvas.getByRole('button', { name: 'Save address' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Address saved')
    await expect(mobile).toHaveValue('07700 900123')
    await userEvent.clear(first)
    await userEvent.type(first, 'Rob')
    await userEvent.click(canvas.getByRole('button', { name: 'Save details' }))
    await waitFor(() => expect(SAVE_DETAILS).toHaveBeenCalledTimes(1))
    await expect((SAVE_DETAILS.mock.calls[0] as Parameters<AccountWrites['details']>)[2]).toEqual({
      firstName: 'Rob',
      lastName: 'Test',
      phone: '07700 900123',
      seen: { firstName: 'Bob', lastName: 'Test', phone: '07700 900123' },
    })
    // Its answer is what the form shows now, and what the next press says it showed.
    await waitFor(() => expect(mobile).toHaveValue('07700 900777'))
    await userEvent.click(canvas.getByRole('button', { name: 'Save details' }))
    await waitFor(() => expect(SAVE_DETAILS).toHaveBeenCalledTimes(2))
    await expect((SAVE_DETAILS.mock.calls[1] as Parameters<AccountWrites['details']>)[2].seen).toEqual({ firstName: 'Rob', lastName: 'Test', phone: '07700 900777' })
  },
}

/**
 * Save details with no first name: the Worker's words under the field it names (the checkout's: "Enter a first name."),
 * the field marked wrong and tied to them; no toast. Typing in it again takes them away.
 */
export const SaveDetailsRefused: Story = {
  name: 'Personal info, Save details refused',
  ...shown(page(DETAILS, { ...NO_WRITES, details: SAVE_DETAILS })),
  play: async ({ canvas, canvasElement }) => {
    SAVE_DETAILS.mockReset()
    SAVE_DETAILS.mockResolvedValue(refused('Enter a first name.', 'required', 'firstName'))
    const first = await canvas.findByRole('textbox', { name: 'First name' })
    await userEvent.clear(first)
    await userEvent.click(canvas.getByRole('button', { name: 'Save details' }))
    const words = await canvas.findByText('Enter a first name.')
    await expect(first).toHaveAttribute('aria-invalid', 'true')
    await expect(first.getAttribute('aria-describedby')).toContain(words.id)
    await expect(canvasElement.querySelector('[data-toast]')).toBeNull()
    await userEvent.type(first, 'Rob')
    await expect(canvas.queryByText('Enter a first name.')).toBeNull()
  },
}

/** While `customer_details` is off (L-A2): the page shows, and a press is refused in the Worker's words, in the error toast. */
export const SwitchedOff: Story = {
  name: 'Personal info, switched off',
  ...shown(page(DETAILS, { ...NO_WRITES, address: SAVE_ADDRESS })),
  play: async ({ canvas, canvasElement }) => {
    SAVE_ADDRESS.mockReset()
    SAVE_ADDRESS.mockResolvedValue(SWITCHED_OFF)
    await userEvent.click(await canvas.findByRole('button', { name: 'Save address' }))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('Sorry, we can’t make this change online right now. Please try again later.')
    await expect(canvas.getByRole('textbox', { name: 'Address' })).toHaveValue('12 Market Street')
  },
}

/**
 * W92e2: one press at a time. While Save details is on its way (its ring), Save address and Remove are shown unavailable
 * (State=disabled) and the address form can't be sent (Enter in a field sends nothing); once it is answered they can be
 * pressed again. W92j: the email is unavailable with them (said to a screen reader, still reached by the keyboard), and
 * pressed then it opens nothing.
 */
export const OnePressAtATime: Story = {
  name: 'Personal info, one press at a time',
  ...shown(page(DETAILS, { ...NO_WRITES, details: SAVE_DETAILS, address: SAVE_ADDRESS })),
  play: async ({ canvas, canvasElement }) => {
    let answer: (result: AccountWrite<CustomerDetailsOutput>) => void = () => {}
    SAVE_DETAILS.mockReset()
    SAVE_DETAILS.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve
        })
    )
    SAVE_ADDRESS.mockReset()
    SAVE_ADDRESS.mockResolvedValue({ kind: 'done', answer: DETAILS })
    const postcode = await canvas.findByRole('textbox', { name: 'Postcode' })
    const [saveDetails, saveAddress, remove] = [canvas.getByRole('button', { name: 'Save details' }), canvas.getByRole('button', { name: 'Save address' }), canvas.getByRole('button', { name: 'Remove' })]
    await userEvent.click(saveDetails)
    await waitFor(() => expect(saveDetails).toHaveAttribute('aria-busy', 'true'))
    await expect(saveAddress).toBeDisabled()
    await expect(remove).toBeDisabled()
    await expect(saveDetails).toBeEnabled()
    await userEvent.type(postcode, '{Enter}')
    await expect(SAVE_ADDRESS).not.toHaveBeenCalled()
    const email = canvas.getByRole('button', { name: 'Change email: bob@gmail.com' })
    const emailPopup = canvasElement.querySelector('[data-email-change="popup"]') as HTMLElement
    await expect(email).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(email)
    await expect([canvas.queryByRole('dialog'), getComputedStyle(emailPopup).visibility]).toEqual([null, 'hidden'])

    answer({ kind: 'done', answer: DETAILS })
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Details saved')
    await waitFor(() => expect(saveAddress).toBeEnabled())
    await expect(remove).toBeEnabled()
    await expect(email).not.toHaveAttribute('aria-disabled')
    await userEvent.click(saveAddress)
    await waitFor(() => expect(SAVE_ADDRESS).toHaveBeenCalledTimes(1))
  },
}

/** Remove: `{ address: null }` is sent; the fields empty, Remove gone, and "Address removed" in a toast (not drawn). */
export const RemoveAddress: Story = {
  name: 'Personal info, Remove address',
  ...shown(page(DETAILS, { ...NO_WRITES, address: SAVE_ADDRESS })),
  play: async ({ canvas, canvasElement }) => {
    SAVE_ADDRESS.mockReset()
    SAVE_ADDRESS.mockResolvedValue({ kind: 'done', answer: { ...DETAILS, address: null } })
    await userEvent.click(await canvas.findByRole('button', { name: 'Remove' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Address removed')
    await expect((SAVE_ADDRESS.mock.calls[0] as Parameters<AccountWrites['address']>)[2]).toEqual({ address: null })
    await expect(canvas.getByRole('textbox', { name: 'Address' })).toHaveValue('')
    await expect(canvas.queryByRole('button', { name: 'Remove' })).toBeNull()
  },
}

/** Not drawn: while the details are read, and when they can't be (Try again). */
export const Loading: Story = {
  name: 'Personal info, being read',
  ...shown(<AccountDetails token={TOKEN} ask={() => new Promise<AccountRead<CustomerDetailsOutput>>(() => {})} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { level: 1, name: 'Personal info' })).toBeVisible()
    // The spinner, and its words for a screen reader.
    await expect(await canvas.findByText('Loading your details')).toBeInTheDocument()
  },
}

export const Fault: Story = {
  name: 'Personal info, no answer',
  ...shown(<AccountDetails token={TOKEN} ask={async (): Promise<AccountRead<CustomerDetailsOutput>> => ({ kind: 'fault' })} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Try again' })).toBeVisible()
  },
}

/**
 * W92z2 (the W92z audit's M-a11y 5): Remove pressed by keyboard. The button goes with the address it removed, so the
 * Delivery address heading takes the focus (by script only): it used to drop to the page.
 */
export const RemoveAddressFocus: Story = {
  name: 'Personal info, Remove address: the focus goes to the Delivery address heading (W92z2)',
  ...shown(page(DETAILS, { ...NO_WRITES, address: SAVE_ADDRESS })),
  play: async ({ canvas, canvasElement }) => {
    SAVE_ADDRESS.mockReset()
    SAVE_ADDRESS.mockResolvedValue({ kind: 'done', answer: { ...DETAILS, address: null } })
    const remove = await canvas.findByRole('button', { name: 'Remove' })
    remove.focus()
    await userEvent.keyboard('{Enter}')
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Address removed')
    await waitFor(() => expect(document.activeElement).toBe(canvasElement.querySelector('#account-address')))
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2 (the W92z audit's N-screens 8): long content

const LONG_DETAILS: CustomerDetailsOutput = {
  ...DETAILS,
  firstName: 'Maximilian-Alexander',
  lastName: 'Featherstonehaugh-Cholmondeley',
  email: 'maximilian.alexander.featherstonehaugh-cholmondeley@a-very-long-mail-domain-name.example.co.uk',
  address: { line1: 'Flat 27, The Old Fustian Weaving Mill Apartments, 148-152 Upper Lumbutts Lane', line2: 'Mankinholes with Lumbutts and Harvelin Park', city: 'Llanfairpwllgwyngyllgogerychwyrndrobwll', postcode: 'HX7 6AA' },
}

/** Not drawn: a long name, email and address. Each field holds its own words; nothing scrolls the page sideways. */
const longDetails = (device: 'mobile' | 'w320'): Pick<Story, 'args' | 'globals' | 'play'> => ({
  args: { children: page(LONG_DETAILS) },
  globals: { viewport: { value: device, isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Personal info' })
    await waitFor(() => expect(canvasElement.querySelector('[data-account-form="address"] input')).not.toBeNull())
    await expect((canvasElement.querySelector('[data-account-form="address"] input') as HTMLInputElement).value).toBe(LONG_DETAILS.address?.line1)
    await expect(canvasElement).toHaveTextContent(LONG_DETAILS.email)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

export const LongDetailsMobile: Story = { name: 'Personal info, a long name, email and address, on a phone (not drawn) (W92z2)', ...longDetails('mobile') }
export const LongDetailsNarrow: Story = { name: 'Personal info, a long name, email and address, at 320 (not drawn) (W92z2)', ...longDetails('w320') }

import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerPreferences } from '@/contracts/customer-account'
import type { AccountRead } from '@/lib/account/api'
import type { AccountWrites } from '@/lib/account/writes'

import { AccountPreferences } from './AccountPreferences'
import { AccountShell } from './AccountShell'
import { answered } from './sample-bookings'
import { NO_WRITES, SWITCHED_OFF } from './sample-writes'

// W92e: the account's Preferences (Figma 02 Designs - Stage 1, Light: 1062:8110, on a phone 1086:13060) inside the
// account's layout, with Figma's sample: news by email and a birthday treat on, texts off, booking reminders on. Your
// data (Download my data, Close my account) is W92o's: hidden until built (WQ198).

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'

const PREFERENCES: CustomerPreferences = { emailNews: true, textMessages: false, birthdayTreat: true, bookingReminders: true }

/** Save preferences' press (each story says how it answers): by default, saved as sent. */
const SAVE = fn<AccountWrites['preferences']>(async (_login, _key, input) => ({
  kind: 'done',
  answer: { emailNews: input.emailNews, textMessages: input.textMessages, birthdayTreat: input.birthdayTreat ?? PREFERENCES.birthdayTreat, bookingReminders: input.bookingReminders },
}))

const meta = {
  title: 'Account/Preferences',
  component: AccountShell,
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/preferences' } } },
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

const page = (preferences: CustomerPreferences, writes: AccountWrites = NO_WRITES) => <AccountPreferences token={TOKEN} ask={answered(preferences)} writes={writes} />

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}

/**
 * Preferences (1062:8110): Marketing Preferences in Label 12, 16 to the card (Surface/Card, 16 all round) of three
 * Checkboxes 16 apart, 16 to its note; 32 to Booking reminders, 16 to its Checkbox (Wrapped=yes); 32 to Save
 * preferences. The page's name is for a screen reader only (Figma draws no heading over it). Your data: hidden (W92o).
 */
export const Preferences: Story = {
  ...shown(page(PREFERENCES)),
  play: async ({ canvas, canvasElement }) => {
    const marketing = await canvas.findByRole('heading', { level: 2, name: 'Marketing Preferences' })
    await fontIn(marketing)
    await expect(canvas.getByRole('heading', { level: 1, name: 'Preferences' })).toHaveClass('sr-only')
    const boxes = [
      ['Email me news, events and offers', true],
      ['Text me news, events and offers', false],
      ['Send me a birthday treat', true],
      ['Email me a reminder the day before my booking', true],
    ] as const
    for (const [name, ticked] of boxes) {
      const box = canvas.getByRole('checkbox', { name })
      if (ticked) await expect(box).toBeChecked()
      else await expect(box).not.toBeChecked()
    }
    const card = canvasElement.querySelector('[data-preferences-card]') as HTMLElement
    const note = canvas.getByText('You can change these at any time. We never share your details.')
    const reminders = canvas.getByRole('heading', { level: 2, name: 'Booking reminders' })
    const save = canvas.getByRole('button', { name: 'Save preferences' })
    await expect([gap(marketing, card), gap(card, note), gap(note, reminders)]).toEqual([16, 16, 32])
    const reminder = (reminders.parentElement as HTMLElement).lastElementChild as HTMLElement
    await expect([gap(reminders, reminder), gap(reminder, save)]).toEqual([16, 32])
    // Box to box (a Checkbox's press reaches 2px past its box, above and below).
    const controls = [...card.querySelectorAll<HTMLElement>('[data-checkbox-control]')]
    await expect(controls.slice(1).map((one, index) => gap(controls[index] as HTMLElement, one))).toEqual([16, 16])
    const [first, last] = [controls[0] as HTMLElement, controls[controls.length - 1] as HTMLElement]
    await expect([Math.round(box(first).top - box(card).top), Math.round(box(first).left - box(card).left), Math.round(box(card).bottom - box(last).bottom)]).toEqual([16, 16, 16])
    for (const words of [/your data/i, /download my data/i, /close my account/i]) await expect(canvas.queryByText(words)).toBeNull()
  },
}

/** On a phone (1086:13060). */
export const PreferencesMobile: Story = {
  name: 'Preferences, on a phone',
  ...shown(page(PREFERENCES), 'mobile'),
  play: async ({ canvas }) => {
    await fontIn(await canvas.findByRole('heading', { level: 2, name: 'Marketing Preferences' }))
    await expect(canvas.getByRole('button', { name: 'Save preferences' })).toBeVisible()
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** No date of birth kept (G16): no birthday treat to turn on, so no switch for it (not drawn). */
export const NoBirthdayTreat: Story = {
  name: 'Preferences, no date of birth',
  ...shown(page({ ...PREFERENCES, birthdayTreat: null })),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 2, name: 'Marketing Preferences' })
    await expect(canvas.queryByRole('checkbox', { name: 'Send me a birthday treat' })).toBeNull()
    await expect(within(canvasElement.querySelector('[data-preferences-card]') as HTMLElement).getAllByRole('checkbox')).toHaveLength(2)
    await expect(canvas.getAllByRole('checkbox')).toHaveLength(3)
  },
}

/**
 * Save preferences: nothing changes until it is pressed; then the four switches as they stand are sent (booking
 * reminders too, 043) with what the page showed (W92e2: `seen`), and "Preferences saved" in a toast (not drawn). The
 * next save sends the first one's answer as what the page showed.
 */
export const SavePreferences: Story = {
  name: 'Preferences, Save preferences',
  ...shown(page(PREFERENCES, { ...NO_WRITES, preferences: SAVE })),
  play: async ({ canvas }) => {
    SAVE.mockClear()
    await userEvent.click(await canvas.findByRole('checkbox', { name: 'Email me news, events and offers' }))
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Text me news, events and offers' }))
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Email me a reminder the day before my booking' }))
    await expect(SAVE).not.toHaveBeenCalled()
    await userEvent.click(canvas.getByRole('button', { name: 'Save preferences' }))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Preferences saved')
    const [login, key, input] = SAVE.mock.calls[0] as Parameters<AccountWrites['preferences']>
    const firstSaved = { emailNews: false, textMessages: true, birthdayTreat: true, bookingReminders: false }
    await expect([login, input]).toEqual(['story-login', { ...firstSaved, seen: PREFERENCES }])
    await expect(key.length).toBeGreaterThanOrEqual(16)

    await userEvent.click(canvas.getByRole('checkbox', { name: 'Send me a birthday treat' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Save preferences' }))
    await waitFor(() => expect(SAVE).toHaveBeenCalledTimes(2))
    await expect((SAVE.mock.calls[1] as Parameters<AccountWrites['preferences']>)[2]).toEqual({ ...firstSaved, birthdayTreat: false, seen: firstSaved })
  },
}

/**
 * While `customer_details` is off (L-A2): the Worker's words in the error toast, and (W92e2) the switches back as they
 * are saved: a refusal saved nothing.
 */
export const SwitchedOff: Story = {
  name: 'Preferences, switched off',
  ...shown(page(PREFERENCES, { ...NO_WRITES, preferences: SAVE })),
  play: async ({ canvas }) => {
    SAVE.mockClear()
    SAVE.mockResolvedValueOnce(SWITCHED_OFF)
    const texts = await canvas.findByRole('checkbox', { name: 'Text me news, events and offers' })
    await userEvent.click(texts)
    await expect(texts).toBeChecked()
    await userEvent.click(canvas.getByRole('button', { name: 'Save preferences' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Sorry, we can’t make this change online right now. Please try again later.')
    await expect(texts).not.toBeChecked()
  },
}

/**
 * Not drawn (W92e2): no answer: the page's own words in the error toast, and the switches stay as the customer set them,
 * so Save preferences sends them again under the same press key (the Worker answers what it did, never a second change).
 */
export const NoAnswer: Story = {
  name: 'Preferences, no answer',
  ...shown(page(PREFERENCES, { ...NO_WRITES, preferences: SAVE })),
  play: async ({ canvas }) => {
    SAVE.mockClear()
    SAVE.mockResolvedValueOnce({ kind: 'no_answer' })
    const texts = await canvas.findByRole('checkbox', { name: 'Text me news, events and offers' })
    await userEvent.click(texts)
    await userEvent.click(canvas.getByRole('button', { name: 'Save preferences' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Couldn’t save your changes. Please try again.')
    await expect(texts).toBeChecked()
    await userEvent.click(canvas.getByRole('button', { name: 'Save preferences' }))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Preferences saved')
    const [first, again] = SAVE.mock.calls as Parameters<AccountWrites['preferences']>[]
    await expect([again?.[1], again?.[2]]).toEqual([first?.[1], first?.[2]])
  },
}

/** Not drawn: while the switches are read. */
export const Loading: Story = {
  name: 'Preferences, being read',
  ...shown(<AccountPreferences token={TOKEN} ask={() => new Promise<AccountRead<CustomerPreferences>>(() => {})} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Loading your preferences')).toBeInTheDocument()
  },
}

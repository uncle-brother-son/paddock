import { fontOf, toastSaid } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerPreferences } from '@/contracts/customer-account'
import type { AccountExport } from '@/contracts/account-close'
import type { AccountRead } from '@/lib/account/api'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'

import { AccountPreferences } from './AccountPreferences'
import { AccountShell } from './AccountShell'
import { answered } from './sample-bookings'
import { CLOSE_OFF, COPY_ASKED, COPY_EMAIL_CHANGED, COPY_SENT, COPY_SENT_LONG_AGO, COPY_TOO_SOON, COPY_WAITS, NO_COPY_YET } from './sample-close'
import { NO_WRITES, SWITCHED_OFF } from './sample-writes'

// W92e: the account's Preferences (Figma 02 Designs - Stage 1, Light: 1062:8110, on a phone 1086:13060) inside the
// account's layout, with Figma's sample: news by email and a birthday treat on, texts off, booking reminders on. W92o:
// and Your data under them (1062:8200, on a phone 1086:13446): Download my data, and the way to Close my account
// (AccountClose.stories.tsx).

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

/** Download my data's read (where the last copy has got to) and press, as each story gives them: by default, none asked for yet, and one asked for. */
const COPY_STATE = fn<AccountWrites['exportState']>()
const ASK_FOR_COPY = fn<AccountWrites['exportData']>()
const WITH_DATA: AccountWrites = { ...NO_WRITES, exportState: COPY_STATE, exportData: ASK_FOR_COPY }
/** An answer the story gives when it is ready. */
const held: { answer: () => void } = { answer: () => {} }

type DataScript = { state?: readonly AccountWrite<AccountExport>[]; press?: readonly Awaited<ReturnType<AccountWrites['exportData']>>[]; hold?: boolean }
const withData =
  ({ state = [{ kind: 'done', answer: NO_COPY_YET }], press = [{ kind: 'done', answer: COPY_ASKED }], hold = false }: DataScript = {}) =>
  () => {
    const gate = new Promise<void>((resolve) => {
      held.answer = resolve
    })
    const inTurn = <Said,>(said: readonly Said[]) => {
      let turn = 0
      return (): Said => said[Math.min(turn++, said.length - 1)] as Said
    }
    const [read, asked] = [inTurn(state), inTurn(press)]
    COPY_STATE.mockReset().mockImplementation(async () => read())
    ASK_FOR_COPY.mockReset().mockImplementation(async () => {
      if (hold) await gate
      return asked()
    })
  }

const download = (canvasElement: HTMLElement): Promise<HTMLElement> => within(canvasElement).findByRole('button', { name: 'Download my data' })
const noteOf = (canvasElement: HTMLElement): HTMLElement | null => canvasElement.querySelector<HTMLElement>('[data-account-data-note]')
const buttonsOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-account-data-buttons]') as HTMLElement
const ASKED = 'We’ll email a copy of your data to bob@gmail.com in a few minutes'
const ON_ITS_WAY = 'We’re putting your copy together. We’ll email it to bob@gmail.com in a few minutes.'
const GONE = 'We’ve emailed you a copy of your data. You can ask for another after 10:00.'
const WAIT = 'For your security, you can do this from 17 November 2026, 7 days after your email address was changed.'

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}

/**
 * Preferences (1062:8110): Marketing Preferences in Label 12, 16 to the card (Surface/Card, 16 all round) of three
 * Checkboxes 16 apart, 16 to its note; 32 to Booking reminders, 16 to its Checkbox (Wrapped=yes); 32 to Save
 * preferences. The page's name is for a screen reader only (Figma draws no heading over it). W92o: 64 under it Your data
 * (1062:8200): its title in Label 12, its two lines in Copy 12, and Download my data and Close my account 8 apart, with 16
 * between the three; nothing under them until a copy has been asked for.
 */
export const Preferences: Story = {
  ...shown(page(PREFERENCES, WITH_DATA)),
  beforeEach: withData(),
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
    const yourData = canvas.getByRole('heading', { level: 2, name: 'Your data' })
    const [words, buttons] = [yourData.nextElementSibling as HTMLElement, buttonsOf(canvasElement)]
    await expect([gap(save, yourData), gap(yourData, words), gap(words, buttons)]).toEqual([64, 16, 16])
    await expect([getComputedStyle(yourData).fontSize, getComputedStyle(words).fontSize, words.querySelectorAll('br').length]).toEqual(['12px', '12px', 1])
    await expect(words).toHaveTextContent(
      'Download a copy of the details, bookings and orders we hold for you, or close your account.You can close your account once any membership has ended, and unused pass sessions are lost. Any upcoming bookings and store credit need to be sorted first.'
    )
    const [copy, close] = [await download(canvasElement), canvas.getByRole('link', { name: 'Close my account' })]
    await expect([Math.round(box(close).left - box(copy).right), Math.round(box(close).top - box(copy).top), close.getAttribute('href')]).toEqual([8, 0, '/account/close'])
    await expect(noteOf(canvasElement)).toBeNull()
  },
}

/** On a phone (1086:13060). */
export const PreferencesMobile: Story = {
  name: 'Preferences, on a phone',
  ...shown(page(PREFERENCES, WITH_DATA), 'mobile'),
  beforeEach: withData(),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await canvas.findByRole('heading', { level: 2, name: 'Marketing Preferences' }))
    const save = canvas.getByRole('button', { name: 'Save preferences' })
    await expect(save).toBeVisible()
    await expect(gap(save, canvas.getByRole('heading', { level: 2, name: 'Your data' }))).toBe(64)
    await expect(await download(canvasElement)).toBeVisible()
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
  play: async ({ canvas, canvasElement }) => {
    SAVE.mockClear()
    await userEvent.click(await canvas.findByRole('checkbox', { name: 'Email me news, events and offers' }))
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Text me news, events and offers' }))
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Email me a reminder the day before my booking' }))
    await expect(SAVE).not.toHaveBeenCalled()
    await userEvent.click(canvas.getByRole('button', { name: 'Save preferences' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Preferences saved')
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
  play: async ({ canvas, canvasElement }) => {
    SAVE.mockClear()
    SAVE.mockResolvedValueOnce(SWITCHED_OFF)
    const texts = await canvas.findByRole('checkbox', { name: 'Text me news, events and offers' })
    await userEvent.click(texts)
    await expect(texts).toBeChecked()
    await userEvent.click(canvas.getByRole('button', { name: 'Save preferences' }))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('Sorry, we can’t make this change online right now. Please try again later.')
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
  play: async ({ canvas, canvasElement }) => {
    SAVE.mockClear()
    SAVE.mockResolvedValueOnce({ kind: 'no_answer' })
    const texts = await canvas.findByRole('checkbox', { name: 'Text me news, events and offers' })
    await userEvent.click(texts)
    await userEvent.click(canvas.getByRole('button', { name: 'Save preferences' }))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('Couldn’t save your changes. Please try again.')
    await expect(texts).toBeChecked()
    await userEvent.click(canvas.getByRole('button', { name: 'Save preferences' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Preferences saved')
    const [first, again] = SAVE.mock.calls as Parameters<AccountWrites['preferences']>[]
    await expect([again?.[1], again?.[2]]).toEqual([first?.[1], first?.[2]])
  },
}

/** Not drawn: while the switches are read. W92o: Your data comes with them. */
export const Loading: Story = {
  name: 'Preferences, being read',
  ...shown(<AccountPreferences token={TOKEN} ask={() => new Promise<AccountRead<CustomerPreferences>>(() => {})} writes={WITH_DATA} />),
  beforeEach: withData(),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Loading your preferences')).toBeInTheDocument()
    await expect(canvas.queryByRole('heading', { level: 2, name: 'Your data' })).toBeNull()
    await expect(COPY_STATE).not.toHaveBeenCalled()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92o: Download my data (WQ244). Figma draws the button alone (G3)

/**
 * Download my data: a press with its own key and nothing else in it (the Worker knows who asks, and where their email
 * is); "We'll email a copy of your data to ..." in the toast, and under the buttons that it is on its way.
 */
export const DataAskedFor: Story = {
  name: 'Your data, a copy asked for (not drawn)',
  ...shown(page(PREFERENCES, WITH_DATA)),
  beforeEach: withData(),
  play: async ({ canvasElement }) => {
    await userEvent.click(await download(canvasElement))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(ASKED)
    const note = noteOf(canvasElement) as HTMLElement
    await expect(note).toHaveTextContent(ON_ITS_WAY)
    await expect([gap(buttonsOf(canvasElement), note), getComputedStyle(note).fontSize]).toEqual([16, '12px'])
    const sent = ASK_FOR_COPY.mock.calls[0] as Parameters<AccountWrites['exportData']>
    await expect([ASK_FOR_COPY.mock.calls.length, sent.length, sent[0], sent[1].length >= 16]).toEqual([1, 2, 'story-login', true])
  },
}

/** Not drawn (WQ109): the ring while it is asked for; pressed again meanwhile, one press. */
export const DataBeingAskedFor: Story = {
  name: 'Your data, being asked for (not drawn)',
  ...shown(page(PREFERENCES, WITH_DATA)),
  beforeEach: withData({ hold: true }),
  play: async ({ canvas, canvasElement }) => {
    const press = await download(canvasElement)
    await userEvent.click(press)
    await expect(press).toHaveAttribute('aria-busy', 'true')
    await expect(canvas.getByText('Asking for your copy')).toBeInTheDocument()
    await userEvent.click(press)
    held.answer()
    await expect(await toastSaid(canvasElement)).toHaveTextContent(ASKED)
    await expect(ASK_FOR_COPY).toHaveBeenCalledTimes(1)
  },
}

/** The copy has gone: when another can be asked for. Asked for sooner: the Worker's words in the toast, and the note stays. */
export const DataSent: Story = {
  name: 'Your data, a copy sent, and another too soon (not drawn)',
  ...shown(page(PREFERENCES, WITH_DATA)),
  beforeEach: withData({ state: [{ kind: 'done', answer: COPY_SENT }], press: [COPY_TOO_SOON] }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(noteOf(canvasElement)).toHaveTextContent(GONE))
    await userEvent.click(await download(canvasElement))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('You can ask for one copy an hour. Please try again a little later.')
    await waitFor(() => expect(COPY_STATE).toHaveBeenCalledTimes(2))
    await expect(noteOf(canvasElement)).toHaveTextContent(GONE)
  },
}

/** On a phone, the note under the buttons. */
export const DataSentMobile: Story = {
  name: 'Your data, a copy sent (not drawn), on a phone',
  ...shown(page(PREFERENCES, WITH_DATA), 'mobile'),
  beforeEach: withData({ state: [{ kind: 'done', answer: COPY_SENT }] }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(noteOf(canvasElement)).toHaveTextContent(GONE))
    await expect(gap(buttonsOf(canvasElement), noteOf(canvasElement) as HTMLElement)).toBe(16)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** The hour has gone by: as drawn again. */
export const DataSentLongAgo: Story = {
  name: 'Your data, a copy sent a while ago',
  ...shown(page(PREFERENCES, WITH_DATA)),
  beforeEach: withData({ state: [{ kind: 'done', answer: COPY_SENT_LONG_AGO }] }),
  play: async ({ canvasElement }) => {
    await download(canvasElement)
    await waitFor(() => expect(COPY_STATE).toHaveBeenCalledTimes(1))
    await expect(noteOf(canvasElement)).toBeNull()
  },
}

/** No answer: it may have been asked for, so the page never says it wasn't; pressed again it is the same press (its key kept). */
export const DataNoAnswer: Story = {
  name: 'Your data, no answer (not drawn)',
  ...shown(page(PREFERENCES, WITH_DATA)),
  beforeEach: withData({ press: [{ kind: 'no_answer' }, { kind: 'done', answer: COPY_ASKED }] }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await download(canvasElement))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('We couldn’t confirm that your copy is on its way. Please try again.')
    await expect(noteOf(canvasElement)).toBeNull()
    await userEvent.click(await download(canvasElement))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(ASKED)
    const [first, again] = ASK_FOR_COPY.mock.calls
    await expect(again?.[1]).toBe(first?.[1])
  },
}

/**
 * WQ254: the email was changed less than seven days ago: the day a copy can be asked for, and the account closed, under the
 * two buttons before either is pressed. Download my data pressed: the same words, the Worker's, in the toast.
 */
export const DataEmailChanged: Story = {
  name: 'Your data, seven days after a change of email (not drawn)',
  ...shown(page(PREFERENCES, WITH_DATA)),
  beforeEach: withData({ state: [{ kind: 'done', answer: COPY_WAITS }], press: [COPY_EMAIL_CHANGED] }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(noteOf(canvasElement)).toHaveTextContent(WAIT))
    await expect(gap(buttonsOf(canvasElement), noteOf(canvasElement) as HTMLElement)).toBe(16)
    await userEvent.click(await download(canvasElement))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent(WAIT)
    await expect(noteOf(canvasElement)).toHaveTextContent(WAIT)
  },
}

/** On a phone, the note under the buttons. */
export const DataEmailChangedMobile: Story = {
  name: 'Your data, seven days after a change of email (not drawn), on a phone',
  ...shown(page(PREFERENCES, WITH_DATA), 'mobile'),
  beforeEach: withData({ state: [{ kind: 'done', answer: COPY_WAITS }] }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(noteOf(canvasElement)).toHaveTextContent(WAIT))
    await expect(gap(buttonsOf(canvasElement), noteOf(canvasElement) as HTMLElement)).toBe(16)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** WQ254: changed on another device since the page was read: the press finds out, and the page then says it too. */
export const DataEmailChangedSince: Story = {
  name: 'Your data, the email changed since (not drawn)',
  ...shown(page(PREFERENCES, WITH_DATA)),
  beforeEach: withData({ state: [{ kind: 'done', answer: NO_COPY_YET }, { kind: 'done', answer: COPY_WAITS }], press: [COPY_EMAIL_CHANGED] }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(COPY_STATE).toHaveBeenCalledTimes(1))
    await expect(noteOf(canvasElement)).toBeNull()
    await userEvent.click(await download(canvasElement))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent(WAIT)
    await waitFor(() => expect(noteOf(canvasElement)).toHaveTextContent(WAIT))
  },
}

/** While `customer_close` is off: the two buttons as drawn; pressed, the Worker's words (Close my account's page says them too). */
export const DataSwitchedOff: Story = {
  name: 'Your data, switched off (not drawn)',
  ...shown(page(PREFERENCES, WITH_DATA)),
  beforeEach: withData({ state: [CLOSE_OFF], press: [CLOSE_OFF] }),
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await download(canvasElement))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('Sorry, we can’t make this change online right now. Please try again later.')
    await expect(noteOf(canvasElement)).toBeNull()
    await expect(canvas.getByRole('link', { name: 'Close my account' })).toBeVisible()
  },
}

/** Neither read answered: Try again for the switches, and Your data under it: the copy can still be asked for, to the address the frame knows. */
export const NothingRead: Story = {
  name: 'Preferences not read, Your data still there (not drawn)',
  ...shown(<AccountPreferences token={TOKEN} ask={async () => ({ kind: 'fault' })} writes={WITH_DATA} />),
  beforeEach: withData({ state: [{ kind: 'no_answer' }] }),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('button', { name: 'Try again' })).toBeVisible()
    await userEvent.click(await download(canvasElement))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(ASKED)
    await expect(noteOf(canvasElement)).toHaveTextContent(ON_ITS_WAY)
  },
}

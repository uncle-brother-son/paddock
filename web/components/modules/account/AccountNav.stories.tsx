import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { expect, fireEvent, fn, userEvent } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'
import { ACCOUNT_SECTIONS } from '@/contracts/sign-in'
import { LOG_OUT } from '@/lib/account/sections'

import { AccountNav, LOG_OUT_CHOICE } from './AccountNav'

// Brief W85: Figma's AccountNav (05 Modules > Account, 1137:10804) with the fewest sections a customer can have (a new
// account: Dashboard, Personal info, Preferences) and with all of them (backend log 25), on a desktop (the list) and on
// a phone (Figma's Select, Log out its last choice: Wayne, 30 Nov).

const FEWEST = ['dashboard', 'details', 'preferences'] as const

const meta = {
  title: 'Modules/Account/AccountNav',
  component: AccountNav,
  parameters: { nextjs: { appDirectory: true } },
  args: { sections: [...FEWEST], active: 'dashboard', onLogOut: fn() },
  decorators: [
    (Story) => (
      <div className="w-[284px] max-w-full">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AccountNav>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false } }
const MOBILE = { viewport: { value: 'mobile', isRotated: false } }

/** Active=Dashboard with a new account's three sections: the page's own in Text/Primary, the rest muted; Log out 32px under them. */
export const Fewest: Story = {
  name: 'Active=Dashboard, the fewest sections',
  globals: DESKTOP,
  play: async ({ canvas, args }) => {
    const links = canvas.getAllByRole('link')
    await expect(links.map((link) => link.textContent)).toEqual(['Dashboard', 'Personal info', 'Preferences'])
    await expect(links.map((link) => link.getAttribute('href'))).toEqual(['/account', '/account/details', '/account/preferences'])
    await expect(links[0]).toHaveAttribute('aria-current', 'page')
    const [primary, muted] = [painted(links[0]!, 'text-text-primary', 'color'), painted(links[0]!, 'text-text-muted-primary', 'color')]
    await expect(links.map((link) => getComputedStyle(link).color)).toEqual([primary, muted, muted])
    const logOut = canvas.getByRole('button', { name: LOG_OUT })
    await expect(Math.round(logOut.getBoundingClientRect().top - links[2]!.getBoundingClientRect().bottom)).toBe(32)
    await userEvent.click(logOut)
    await expect(args.onLogOut).toHaveBeenCalledTimes(1)
  },
}

/** Active=Bookings with every section, in the menu's order. */
export const All: Story = {
  name: 'Active=Bookings, every section',
  globals: DESKTOP,
  args: { sections: [...ACCOUNT_SECTIONS], active: 'bookings' },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole('link').map((link) => link.textContent)).toEqual(['Dashboard', 'Bookings', 'Events', 'Orders', 'Membership', 'Passes', 'Store credit', 'Personal info', 'Preferences'])
    await expect(canvas.getByRole('link', { name: 'Bookings' })).toHaveAttribute('aria-current', 'page')
  },
}

/** On a phone, Figma's Select showing the page's section; its choices are the sections, then Log out. */
export const FewestMobile: Story = {
  name: 'On a phone, the fewest sections',
  globals: MOBILE,
  parameters: { layout: 'fullscreen' },
  play: async ({ canvas, args }) => {
    const select = canvas.getByRole('combobox', { name: 'Account section' })
    await expect(select).toHaveValue('dashboard')
    await expect([...(select as HTMLSelectElement).options].map((option) => option.textContent)).toEqual(['Dashboard', 'Personal info', 'Preferences', LOG_OUT])
    await userEvent.selectOptions(select, LOG_OUT_CHOICE)
    await expect(args.onLogOut).toHaveBeenCalledTimes(1)
  },
}

export const AllMobile: Story = {
  name: 'On a phone, every section',
  globals: MOBILE,
  parameters: { layout: 'fullscreen' },
  args: { sections: [...ACCOUNT_SECTIONS], active: 'store_credit' },
  play: async ({ canvas, canvasElement }) => {
    const select = canvas.getByRole('combobox', { name: 'Account section' })
    await expect((select as HTMLSelectElement).options).toHaveLength(ACCOUNT_SECTIONS.length + 1)
    await expect(canvasElement.querySelector('[data-select] span')?.textContent).toBe('Store credit')
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2: the W92z audit's M-a11y 8 (WCAG 3.2.2) and N-screens 6

/**
 * What a key does to the closed list on Windows: it changes the list's value at once (on a Mac it opens the list
 * instead), so a story says it by hand: the key, and the change it made.
 */
const keyChangesTo = async (select: HTMLElement, value: string, key = 'ArrowDown') => {
  await fireEvent.keyDown(select, { key })
  await fireEvent.change(select, { target: { value } })
  await fireEvent.keyUp(select, { key })
}
const ALL_FROM = (active: 'bookings' | 'preferences') => ({ globals: MOBILE, parameters: { layout: 'fullscreen' }, args: { sections: [...ACCOUNT_SECTIONS], active } })
const wentTo = (): unknown[] => getRouter().push.mock.calls.map((call) => call[0])

/** An arrow key on the closed list doesn't change the page: the choice waits for Enter. */
export const MobileArrowWaits: Story = {
  name: 'On a phone, an arrow key changes nothing until Enter (W92z2)',
  ...ALL_FROM('bookings'),
  play: async ({ canvas, args }) => {
    getRouter().push.mockClear()
    const select = canvas.getByRole('combobox', { name: 'Account section' })
    select.focus()
    await keyChangesTo(select, 'events')
    await keyChangesTo(select, 'orders')
    await expect([wentTo(), (select as HTMLSelectElement).value]).toEqual([[], 'orders'])
    await userEvent.keyboard('{Enter}')
    await expect(wentTo()).toEqual(['/account/orders'])
    await expect(args.onLogOut).not.toHaveBeenCalled()
  },
}

/** ...or for the focus to leave the menu. */
export const MobileArrowThenLeaves: Story = {
  name: 'On a phone, an arrow key then leaving the menu goes to the section (W92z2)',
  ...ALL_FROM('bookings'),
  play: async ({ canvas }) => {
    getRouter().push.mockClear()
    const select = canvas.getByRole('combobox', { name: 'Account section' })
    select.focus()
    await keyChangesTo(select, 'events')
    await expect(wentTo()).toEqual([])
    await userEvent.tab()
    await expect(wentTo()).toEqual(['/account/events'])
  },
}

/** From Preferences one Down arrow reaches Log out: it never logs out by itself, nor does leaving the menu; Enter does. */
export const MobileArrowNeverLogsOut: Story = {
  name: 'On a phone, an arrow key never logs out: Enter does (W92z2)',
  ...ALL_FROM('preferences'),
  play: async ({ canvas, args }) => {
    getRouter().push.mockClear()
    const select = canvas.getByRole('combobox', { name: 'Account section' })
    select.focus()
    await keyChangesTo(select, LOG_OUT_CHOICE)
    await expect(args.onLogOut).not.toHaveBeenCalled()
    // Leaving the menu doesn't log out: the menu shows the page's section again.
    await userEvent.tab()
    await expect(args.onLogOut).not.toHaveBeenCalled()
    await expect((select as HTMLSelectElement).value).toBe('preferences')
    select.focus()
    await keyChangesTo(select, LOG_OUT_CHOICE)
    await userEvent.keyboard('{Enter}')
    await expect(args.onLogOut).toHaveBeenCalledTimes(1)
    await expect(wentTo()).toEqual([])
  },
}

/**
 * A choice made by pointer or touch goes at once, as before; so does one made in the open list a while after the key
 * that opened it (a Mac's way).
 */
export const MobilePointerGoesAtOnce: Story = {
  name: 'On a phone, a choice by pointer or touch goes at once (W92z2)',
  ...ALL_FROM('bookings'),
  play: async ({ canvas }) => {
    getRouter().push.mockClear()
    const select = canvas.getByRole('combobox', { name: 'Account section' })
    await userEvent.selectOptions(select, 'orders')
    await expect(wentTo()).toEqual(['/account/orders'])
    // The key that opens the list, then, longer after it than a key's own change takes, a choice made in the list.
    await fireEvent.keyDown(select, { key: 'ArrowDown' })
    await new Promise((resolve) => setTimeout(resolve, 500))
    await fireEvent.change(select, { target: { value: 'events' } })
    await expect(wentTo()).toEqual(['/account/orders', '/account/events'])
  },
}

/** N-screens 6: a section's name for a screen reader is its words as written, not the capitals the list is drawn in. */
export const NamesNotCapitals: Story = {
  name: 'The sections’ names are not capitals (W92z2)',
  globals: DESKTOP,
  args: { sections: [...ACCOUNT_SECTIONS], active: 'bookings' },
  play: async ({ canvas }) => {
    const links = canvas.getAllByRole('link')
    await expect(getComputedStyle(links[0] as HTMLElement).textTransform).toBe('uppercase')
    await expect(links.map((link) => link.getAttribute('aria-label'))).toEqual(links.map((link) => link.textContent))
  },
}

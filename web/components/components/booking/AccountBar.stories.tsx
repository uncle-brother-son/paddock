import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useEffect, useMemo, useState } from 'react'
import { expect, fn, userEvent, waitFor } from 'storybook/test'

import { AccountContext, type Account, type AccountState } from '@/components/frame/useAccount'
import { fontOf } from '@/components/ui/story-kit'
import { listenForSignIn } from '@/lib/frame/sign-in'

import { AccountBar } from './AccountBar'

// W93a (WQ233): Figma "AccountBar" (04 Components > Booking, 1150:11972), its two states, and the change from one to
// the other while it is on the page. Who is signed in is the frame's (`useAccount()`): a story stands in for the frame.

const WAYNE: AccountState = { status: 'signed_in', me: { firstName: 'Wayne', email: 'wayne@example.com', sections: ['dashboard', 'bookings', 'details'] } }

/** The sign-in seam was asked (Log in pressed), and the frame's Log out was called. */
const ASKED = fn()
const LOGGED_OUT = fn()

/**
 * The bar with a stand-in for the frame: it keeps who is signed in, listens on the one sign-in seam (and signs Wayne
 * in when asked, as the sign-in popup does once its code is right), and its Log out signs out.
 */
function Held({ start, width = 336 }: { start: AccountState; width?: number }) {
  const [state, setState] = useState<AccountState>(start)
  useEffect(
    () =>
      listenForSignIn(() => {
        ASKED()
        setState(WAYNE)
      }),
    [],
  )
  const account = useMemo<Account>(
    () => ({
      state,
      check: async () => state,
      logOut: async () => {
        LOGGED_OUT()
        setState({ status: 'signed_out' })
      },
    }),
    [state],
  )
  return (
    <AccountContext value={account}>
      {/* Figma's bar is 336 wide: the calendar's column in the 1440 panel is 340. */}
      <div style={{ width }}>
        <AccountBar />
      </div>
    </AccountContext>
  )
}

const meta = {
  title: 'Components/Booking/AccountBar',
  component: Held,
  args: { start: { status: 'signed_out' } },
  globals: { theme: 'dark' },
  beforeEach: () => {
    ASKED.mockClear()
    LOGGED_OUT.mockClear()
  },
} satisfies Meta<typeof Held>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()
const round = (...numbers: number[]) => numbers.map((number) => Math.round(number))
const barIn = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-book="account"]') as HTMLElement
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}

/** What both states share, as drawn: Surface/Card, 4px corners, 49px tall; the words 16px in, in Copy 12; the button (Type=secondary, 33px tall) 8px inside the right, top and bottom. */
const drawn = async (canvasElement: HTMLElement, words: string, press: string) => {
  const bar = barIn(canvasElement)
  const [said, button] = [bar.querySelector('p') as HTMLElement, bar.querySelector('button') as HTMLElement]
  await fontIn(said)
  await expect([said.textContent, button.textContent]).toEqual([words, press])
  await expect(round(box(bar).width, box(bar).height)).toEqual([336, 49])
  await expect([getComputedStyle(bar).borderRadius, getComputedStyle(said).fontSize, getComputedStyle(said).textTransform]).toEqual(['4px', '12px', 'none'])
  await expect(round(box(said).left - box(bar).left, box(bar).right - box(button).right, box(button).top - box(bar).top, box(button).height)).toEqual([16, 8, 8, 33])
  // The words are in the middle of the bar's height, clear of the button.
  await expect(Math.abs(box(said).top + box(said).height / 2 - (box(bar).top + box(bar).height / 2))).toBeLessThan(1)
  await expect(box(button).left - box(said).right).toBeGreaterThanOrEqual(16)
  return { bar, said, button }
}

/** State=Signed out (1150:11967): "Member? Log in to use your credits." and Log in, which asks the one sign-in seam. */
export const SignedOut: Story = {
  name: 'State=Signed out',
  play: async ({ canvasElement }) => {
    const { bar, button } = await drawn(canvasElement, 'Member? Log in to use your credits.', 'Log in')
    await expect(bar.dataset.state).toBe('signed-out')
    await expect(ASKED).not.toHaveBeenCalled()
    await userEvent.click(button)
    await expect(ASKED).toHaveBeenCalledTimes(1)
  },
}

/** State=Signed in (1150:11971): "Logged in as Wayne" (the customer's first name) and Log out, which is the frame's own. */
export const SignedIn: Story = {
  name: 'State=Signed in',
  args: { start: WAYNE },
  play: async ({ canvasElement }) => {
    const { bar } = await drawn(canvasElement, 'Logged in as Wayne', 'Log out')
    await expect(bar.dataset.state).toBe('signed-in')
    await expect(LOGGED_OUT).not.toHaveBeenCalled()
  },
}

/**
 * The change while it is on the page (the panel open): Log in pressed and the visitor signed in, the bar reads
 * "Logged in as Wayne" with Log out at once; Log out pressed, the frame's Log out is called once and the bar is the
 * signed-out one again. The button is the same one throughout, so the keyboard's focus never leaves it, and the
 * words are said to a screen reader as they change (a polite live region).
 */
export const ChangesWhileOpen: Story = {
  name: 'Signing in and out while the panel is open',
  play: async ({ canvasElement }) => {
    const { bar, said, button } = await drawn(canvasElement, 'Member? Log in to use your credits.', 'Log in')
    await expect(said.getAttribute('aria-live')).toBe('polite')
    await userEvent.tab()
    await expect(button).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(said.textContent).toBe('Logged in as Wayne'))
    await expect([bar.dataset.state, ASKED.mock.calls.length, LOGGED_OUT.mock.calls.length]).toEqual(['signed-in', 1, 0])
    // The same button, renamed, with the focus still on it; the bar the same size.
    await expect([bar.querySelector('button'), button.textContent, document.activeElement]).toEqual([button, 'Log out', button])
    await expect(round(box(bar).width, box(bar).height)).toEqual([336, 49])

    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(said.textContent).toBe('Member? Log in to use your credits.'))
    await expect([bar.dataset.state, ASKED.mock.calls.length, LOGGED_OUT.mock.calls.length]).toEqual(['signed-out', 1, 1])
    await expect([bar.querySelector('button'), button.textContent, document.activeElement]).toEqual([button, 'Log in', button])
  },
}

/**
 * Not drawn: until it is known who is signed in, when the Worker couldn't be asked, and for a login that hasn't
 * finished Create your account, the bar is the signed-out one (Log in opens the sign-in, where that login left off).
 */
export const NotKnownYet: Story = {
  name: 'Not known yet who is signed in: the signed-out bar',
  args: { start: { status: 'checking' } },
  render: () => (
    <div className="flex flex-col gap-16">
      <Held start={{ status: 'checking' }} />
      <Held start={{ status: 'unknown' }} />
      <Held start={{ status: 'needs_details', email: 'new@example.com' }} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const bars = [...canvasElement.querySelectorAll<HTMLElement>('[data-book="account"]')]
    await expect(bars.map((bar) => [bar.dataset.state, bar.querySelector('p')?.textContent, bar.querySelector('button')?.textContent])).toEqual([
      ['signed-out', 'Member? Log in to use your credits.', 'Log in'],
      ['signed-out', 'Member? Log in to use your credits.', 'Log in'],
      ['signed-out', 'Member? Log in to use your credits.', 'Log in'],
    ])
  },
}

/**
 * Not drawn: a long first name wraps beside the button, which keeps its size, and the bar grows; at the narrowest
 * the calendar's column gets (334px). A customer with no first name held is named by their email.
 */
export const LongName: Story = {
  name: 'A long name, and no first name',
  render: () => (
    <div className="flex flex-col gap-16">
      <Held width={334} start={{ status: 'signed_in', me: { firstName: 'Maximilian-Alexander Featherstonehaugh', email: 'max@example.com', sections: ['dashboard'] } }} />
      <Held width={334} start={{ status: 'signed_in', me: { firstName: ' ', email: 'someone@example.com', sections: ['dashboard'] } }} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const [long, noName] = [...canvasElement.querySelectorAll<HTMLElement>('[data-book="account"]')] as [HTMLElement, HTMLElement]
    const [said, button] = [long.querySelector('p') as HTMLElement, long.querySelector('button') as HTMLElement]
    await fontIn(said)
    await expect(said.textContent).toBe('Logged in as Maximilian-Alexander Featherstonehaugh')
    // Two lines of words, the button whole and 8px inside the right; nothing wider than the bar.
    await expect(box(said).height).toBeGreaterThan(20)
    await expect(round(box(button).height, long.getBoundingClientRect().right - box(button).right, long.scrollWidth - long.clientWidth)).toEqual([33, 8, 0])
    await expect(box(said).right).toBeLessThanOrEqual(box(button).left - 16 + 0.5)
    await expect(noName.querySelector('p')?.textContent).toBe('Logged in as someone@example.com')
  },
}

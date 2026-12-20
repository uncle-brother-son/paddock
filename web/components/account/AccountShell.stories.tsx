import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { useCallback, useState, type ReactNode } from 'react'
import { expect, fn, waitFor, within } from 'storybook/test'

import { AccountContext, type Account, type AccountState } from '@/components/frame/useAccount'
import type { AccountSection } from '@/contracts/sign-in'
import { NO_PICTURES } from '@/lib/confirmation/pictures'

import { AccountDashboard } from './AccountDashboard'
import { AccountShell } from './AccountShell'
import { answered } from './sample-bookings'
import { NEW_DASHBOARD } from './sample-dashboard'

// Brief W85: the account's layout with its Dashboard (Figma "Account — Dashboard (Sparse)", 1231:27378; on a phone
// 1231:28363): the menu and the greeting. W92d: the Dashboard's own cards are its own stories (AccountDashboard.stories.tsx,
// "Account/Dashboard"); here a brand-new account's.

const signedIn = (sections: AccountSection[]): Account => ({
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
})

const meta = {
  title: 'Account/Shell',
  component: AccountShell,
  parameters: { layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: '/account' } } },
  args: { children: <AccountDashboard askPictures={async () => NO_PICTURES} token={async () => 'story-login'} ask={answered(NEW_DASHBOARD)} /> },
  render: (args) => (
    <AccountContext value={signedIn(['dashboard', 'orders', 'store_credit', 'details', 'preferences'])}>
      <main className="flex min-h-dvh flex-col">
        <AccountShell {...args} />
      </main>
    </AccountContext>
  ),
} satisfies Meta<typeof AccountShell>

export default meta
type Story = StoryObj<typeof meta>

/** "Hey Bob" in H1, the menu in the grid's first 5 columns and the page from the 7th, as Figma's Dashboard (Sparse). */
export const Sparse: Story = {
  name: 'Dashboard (Sparse)',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    const heading = canvas.getByRole('heading', { level: 1, name: 'Hey Bob' })
    await expect(getComputedStyle(heading).fontSize).toBe('28px')
    const nav = canvasElement.querySelector('[data-account="nav"]') as HTMLElement
    await expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Dashboard', 'Orders', 'Store credit', 'Personal info', 'Preferences'])
    const page = canvasElement.querySelector('[data-account="page"]') as HTMLElement
    await expect(page.getBoundingClientRect().left).toBeGreaterThan(nav.getBoundingClientRect().right)
  },
}

const BOOKING_PAGE = '/account/bookings/10000000-0000-4000-8000-000000000140'

/**
 * W140: the frame's "who am I" as learned when the customer signed in (`then`), and what asking again answers (`now`),
 * when the story says. Asking again puts the answer in the frame, as SignInHost does.
 */
function AskedAgain({ then, now, children }: { then: AccountSection[]; now: AccountSection[]; children: ReactNode }) {
  const me = (sections: AccountSection[]) => ({ status: 'signed_in' as const, me: { firstName: 'Bob', email: 'bob@gmail.com', sections } })
  const [state, setState] = useState<AccountState>(me(then))
  const check = useCallback(async () => {
    const asks = Number(document.body.dataset.askedAgain ?? 0) + 1
    document.body.dataset.askedAgain = String(asks)
    // The answer comes when the story lets it.
    await new Promise<void>((resolve) => {
      const wait = () => (document.body.dataset.answer === 'go' ? resolve() : window.setTimeout(wait, 20))
      wait()
    })
    setState(me(now))
    return me(now)
  }, [now])
  return <AccountContext value={{ state, check, logOut: fn(async () => {}) }}>{children}</AccountContext>
}

/** The page the link leads to, standing in for the booking's own (the frame only chooses whether to draw it). */
const bookingPage = (then: AccountSection[], now: AccountSection[]): Story['render'] =>
  function Render() {
    return (
      <AskedAgain then={then} now={now}>
        <main className="flex min-h-dvh flex-col">
          <AccountShell>
            <h1>Contrast Therapy</h1>
          </AccountShell>
        </main>
      </AskedAgain>
    )
  }

const SIGNED_IN_AT_CHECKOUT: AccountSection[] = ['dashboard', 'details', 'preferences']
const SINCE_PAID: AccountSection[] = ['dashboard', 'bookings', 'orders', 'details', 'preferences']

/** Waits for the frame to ask again, and lets its answer come. */
async function answerAsked(): Promise<void> {
  await waitFor(() => expect(document.body.dataset.askedAgain).toBe('1'))
  document.body.dataset.answer = 'go'
}
const forget = () => {
  delete document.body.dataset.askedAgain
  delete document.body.dataset.answer
}

/**
 * W140 (WQ520): the Dashboard's "View booking" did nothing for a customer who signed in at the checkout before their
 * first booking was paid: the frame's "who am I" from then has no Bookings, so the booking's page was sent straight back
 * to /account. Now the frame asks who is signed in again first: the answer has Bookings, and the page is drawn, with
 * Bookings (and Orders) in the menu. Nothing is sent anywhere.
 */
export const SectionHadSinceSigningIn: Story = {
  name: 'A section had since signing in: its page is drawn',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: BOOKING_PAGE } } },
  render: bookingPage(SIGNED_IN_AT_CHECKOUT, SINCE_PAID),
  play: async ({ canvas, canvasElement }) => {
    try {
      // Until it has answered, the empty page, and nothing is sent anywhere.
      await waitFor(() => expect(document.body.dataset.askedAgain).toBe('1'))
      await expect([canvas.queryByRole('heading', { name: 'Contrast Therapy' }), getRouter().replace.mock.calls.length]).toEqual([null, 0])
      await answerAsked()
      await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' })
      const nav = canvasElement.querySelector('[data-account="nav"]') as HTMLElement
      await expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Dashboard', 'Bookings', 'Orders', 'Personal info', 'Preferences'])
      await expect([getRouter().replace.mock.calls.length, document.body.dataset.askedAgain]).toEqual([0, '1'])
    } finally {
      forget()
    }
  },
}

/** A section the customer still hasn't got when asked again: asked once, then /account, as before W140. */
export const SectionStillNotHad: Story = {
  name: 'A section still not had when asked again: /account',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: BOOKING_PAGE } } },
  render: bookingPage(SIGNED_IN_AT_CHECKOUT, SIGNED_IN_AT_CHECKOUT),
  play: async ({ canvas }) => {
    try {
      await waitFor(() => expect(document.body.dataset.askedAgain).toBe('1'))
      await expect(getRouter().replace.mock.calls.length).toBe(0)
      await answerAsked()
      await waitFor(() => expect(getRouter().replace).toHaveBeenCalledWith('/account', { transitionTypes: ['page'] }))
      await expect([getRouter().replace.mock.calls.length, document.body.dataset.askedAgain, canvas.queryByRole('heading', { name: 'Contrast Therapy' })]).toEqual([1, '1', null])
    } finally {
      forget()
    }
  },
}

/** On a phone: Figma's Select, then the page 32px under it. */
export const SparseMobile: Story = {
  name: 'Dashboard (Sparse), on a phone',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    const select = canvasElement.querySelector('[data-select]') as HTMLElement
    const heading = canvas.getByRole('heading', { level: 1, name: 'Hey Bob' })
    await expect(Math.round(heading.getBoundingClientRect().top - select.getBoundingClientRect().bottom)).toBe(32)
  },
}

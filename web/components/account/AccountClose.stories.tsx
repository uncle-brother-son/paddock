import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter, usePathname } from '@storybook/nextjs-vite/navigation.mock'
import { useEffect, useMemo, useState } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account, type AccountState } from '@/components/frame/useAccount'
import { fieldRings, fontOf, heardNow, painted, zoomedInto } from '@/components/ui/story-kit'
import type { AccountCloseCodeOutput, AccountCloseOutput, AccountCloseQuote } from '@/contracts/account-close'
import { CLOSE_ADDRESS } from '@/lib/account/sections'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import { listenForSignIn, type SignInRequest } from '@/lib/frame/sign-in'
import type { Me } from '@/lib/sign-in/account'

import { AccountClose } from './AccountClose'
import { AccountShell } from './AccountShell'
import {
  blockedBy,
  CLOSE_BLOCKERS,
  CLOSE_EMAIL_CHANGED,
  CLOSE_FIGURES_CHANGED,
  CLOSE_MONEY_BLOCKERS,
  CLOSE_NOW_BLOCKED,
  CLOSE_OFF,
  CLOSE_QUOTE,
  CLOSE_QUOTE_BLOCKED,
  CLOSE_QUOTE_NOTHING,
  CLOSE_QUOTE_SEVERAL,
  CLOSE_QUOTE_WAITS,
  CLOSE_TRY_AGAIN,
  CLOSED,
  CODE_EXPIRED,
  CODE_SENT,
  CODE_TOO_SOON,
  CODE_WRONG,
  CODES_ALL_SENT,
  MEMBERSHIP_ENDING,
  MEMBERSHIP_PAST_ITS_END,
  MEMBERSHIP_RENEWING,
} from './sample-close'

// W92o: Close my account (Figma 02 Designs - Stage 1, Light: something to sort out first 1067:7981, on a phone
// 1086:13564; what closing does 1067:8100, 1086:13791; enter code 1086:13933, 1086:14140; the account closed 1067:8329,
// 1086:14302), inside the account's layout at its own address, with Figma's customer (components/account/sample-close.ts).
// W92o2: less what Figma draws about a membership after the list, as one is in the way until it has ended (WQ253); and
// the seven days after a change of email (WQ254), which it doesn't draw.
// The Worker's three answers are the story's own, at once unless it says; who is signed in is the frame's, as on the site:
// the close signs Bob out. The words are the lead's drafts where Figma has none (lib/account/words.ts).

const ME: Me = { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'membership', 'passes', 'store_credit', 'details', 'preferences'] }
const SIGNED_IN: AccountState = { status: 'signed_in', me: ME }
const TOKEN = async (): Promise<string> => 'story-login'
const BOOKINGS = '/account/bookings'

const done = <Answer,>(answer: Answer): AccountWrite<Answer> => ({ kind: 'done', answer })
const NO_ANSWER = { kind: 'no_answer' } as const
/** A login that is no customer's any more: what any press answers once the account has closed. */
const NOT_LINKED = { kind: 'signed_out', notLinked: true } as const

const QUOTE = fn<AccountWrites['closeQuote']>()
const CODE = fn<AccountWrites['closeCode']>()
const CLOSE = fn<AccountWrites['close']>()
const CHECK = fn<() => Promise<AccountState>>()
const LOG_OUT = fn<() => Promise<void>>()
/** The frame's sign-in, asked for (the popup itself is the frame's: components/frame/SignInHost.tsx). */
const SIGN_IN = fn<(request: SignInRequest) => void>()
const WRITES = { closeQuote: QUOTE, closeCode: CODE, close: CLOSE }

/** An answer the story gives when it is ready. */
const held: { answer: () => void } = { answer: () => {} }
/** Where the site is, and the story's hands on it: another page gone to, someone else signed in. */
const site: { path: string; go: (path: string) => void; who: (state: AccountState) => void } = { path: CLOSE_ADDRESS, go: () => {}, who: () => {} }

/** What a story's Worker answers: each list in order, its last again. */
type Script = {
  quote?: readonly AccountWrite<AccountCloseQuote>[]
  code?: readonly AccountWrite<AccountCloseCodeOutput>[]
  close?: readonly AccountWrite<AccountCloseOutput>[]
  /** Who is signed in when the frame asks again: no one, unless said. */
  who?: AccountState
  /** One of them waits until the story lets it go (`held.answer`). */
  hold?: 'quote' | 'code' | 'close'
}

/** Before each story: the Worker and the site as it says. */
const fresh =
  ({ quote = [done(CLOSE_QUOTE)], code = [CODE_SENT], close = [CLOSED], who = { status: 'signed_out' }, hold }: Script = {}) =>
  () => {
    const gate = new Promise<void>((resolve) => {
      held.answer = resolve
    })
    const inTurn = <Said,>(name: Script['hold'], said: readonly Said[]) => {
      let turn = 0
      return async (): Promise<Said> => {
        if (hold === name) await gate
        return said[Math.min(turn++, said.length - 1)] as Said
      }
    }
    QUOTE.mockReset().mockImplementation(inTurn('quote', quote))
    CODE.mockReset().mockImplementation(inTurn('code', code))
    CLOSE.mockReset().mockImplementation(inTurn('close', close))
    CHECK.mockReset().mockResolvedValue(who)
    LOG_OUT.mockReset().mockResolvedValue(undefined)
    SIGN_IN.mockReset()
    getRouter().push.mockClear()
    site.path = CLOSE_ADDRESS
    usePathname.mockImplementation(() => site.path)
  }

/** The account's layout in the frame: who is signed in changes as it does on the site (a check, a log out). */
function Site() {
  const [path, setPath] = useState(CLOSE_ADDRESS)
  const [state, setState] = useState<AccountState>(SIGNED_IN)
  useEffect(() => {
    site.go = (next) => {
      site.path = next
      setPath(next)
    }
    site.who = setState
    return listenForSignIn(SIGN_IN)
  }, [])
  const account = useMemo<Account>(
    () => ({
      state,
      check: async () => {
        const now = await CHECK()
        setState(now)
        return now
      },
      logOut: async () => {
        await LOG_OUT()
        setState({ status: 'signed_out' })
      },
    }),
    [state]
  )
  return (
    <AccountContext value={account}>
      <main id="main" className="flex min-h-dvh flex-col">
        <AccountShell>{path === CLOSE_ADDRESS ? <AccountClose token={TOKEN} writes={WRITES} /> : <h1 className="text-label-12 text-text-primary">Another page of the account</h1>}</AccountShell>
      </main>
    </AccountContext>
  )
}

const meta = {
  title: 'Account/Close my account',
  component: Site,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: CLOSE_ADDRESS } } },
  beforeEach: fresh(),
} satisfies Meta<typeof Site>

export default meta
type Story = StoryObj<typeof meta>

type Device = 'desktop' | 'mobile'
const on = (device: Device) => ({ globals: { viewport: { value: device, isRotated: false } } })
const DESKTOP = on('desktop')
const PHONE = on('mobile')

// ---------------------------------------------------------------------------------------------------------------------
// What the plays measure and press

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const round = (...numbers: number[]): number[] => numbers.map((number) => Math.round(number))
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
const gaps = (...parts: Element[]): number[] => parts.slice(1).map((part, index) => gap(parts[index] as Element, part))
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const noSideways = async () => expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
const part = (within: Element, selector: string): HTMLElement => {
  const found = within.querySelector<HTMLElement>(selector)
  if (!found) throw new Error(`nothing at ${selector}`)
  return found
}
/** A text style, as the browser has it: size and whether its words are in capitals. */
const styleOf = (element: Element): string => `${getComputedStyle(element).fontSize}${getComputedStyle(element).textTransform === 'uppercase' ? ' capitals' : ''}`

/** The page once it shows what it should: `blocked`, `confirm`, `code`, or a state of its read. */
async function showing(canvasElement: HTMLElement, what: string): Promise<HTMLElement> {
  await waitFor(() => expect(canvasElement.querySelector('[data-account-close]')?.getAttribute('data-account-close')).toBe(what))
  const page = part(canvasElement, '[data-account-close]')
  await fontIn(part(page, 'h1'))
  return page
}
const title = (page: HTMLElement): HTMLElement => within(page).getByRole('heading', { level: 1 })
const intro = (page: HTMLElement): HTMLElement => part(page, '[data-page-intro]')
const tick = (page: HTMLElement): HTMLElement => within(page).getByRole('checkbox')
const press = (page: HTMLElement, name: string): HTMLElement => within(page).getByRole('button', { name })
const codeBoxes = (page: HTMLElement): HTMLInputElement[] => within(page).getAllByRole('textbox', { name: /^Digit \d of 6$/ })
const typedCode = (page: HTMLElement): string => codeBoxes(page).map((one) => one.value).join('')
/** Every box in its error state. */
const boxesWrong = (page: HTMLElement): boolean => codeBoxes(page).every((one) => one.getAttribute('aria-invalid') === 'true')

/** The tick ticked and Send code pressed: at the code. */
async function codeSent(canvasElement: HTMLElement): Promise<HTMLElement> {
  const page = await showing(canvasElement, 'confirm')
  await userEvent.click(tick(page))
  await userEvent.click(press(page, 'Send code'))
  return showing(canvasElement, 'code')
}

/** Six digits arriving at once (pasted, or filled in by the phone), then Close my account. */
async function closeWith(page: HTMLElement, digits = '123456') {
  await userEvent.click(codeBoxes(page)[0] as HTMLElement)
  await userEvent.paste(digits)
  await userEvent.click(press(page, 'Close my account'))
}

/** The last page, once the shell shows it. */
async function closedShown(canvasElement: HTMLElement): Promise<HTMLElement> {
  await waitFor(() => expect(canvasElement.querySelector('[data-account="closed"]')).not.toBeNull())
  const page = part(canvasElement, '[data-account="closed"]')
  await fontIn(part(page, 'h1'))
  return page
}

const TO_PREFERENCES = ['/account/preferences', { transitionTypes: ['page'] }] as const
const HOME = ['/', { transitionTypes: ['page'] }] as const

// ---------------------------------------------------------------------------------------------------------------------
// Something to sort out first

/**
 * Figma's list (1067:8033): the back link, the title and its line, then the panel (Surface/Card, 4px corners, 16 all
 * round), its rows 32 apart: a title in Label 12; what it is about 16 under it, a line each 8 apart; what to do 16 under
 * that; its button at the right, level with the title. WQ69: a booking's time first, then its day.
 */
export const Blocked: Story = {
  name: 'Something to sort out first',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(CLOSE_QUOTE_BLOCKED)] }),
  play: async ({ canvas, canvasElement }) => {
    const page = await showing(canvasElement, 'blocked')
    await expect(title(page)).toHaveTextContent('Closing your account')
    await expect(canvas.getByRole('link', { name: 'Back to preferences' })).toHaveAttribute('href', '/account/preferences')
    const panel = part(page, '[data-close-blockers]')
    const rows = [...panel.querySelectorAll<HTMLElement>('[data-close-blocker]')]
    await expect([gap(title(page), part(intro(page), 'p')), gap(intro(page), panel)]).toEqual([16, 32])
    await expect(round(box(rows[0] as HTMLElement).top - box(panel).top, box(rows[0] as HTMLElement).left - box(panel).left)).toEqual([16, 16])
    await expect([getComputedStyle(panel).backgroundColor, getComputedStyle(panel).borderTopLeftRadius]).toEqual([painted(panel, 'bg-surface-card'), '4px'])
    await expect(rows.map((row) => within(row).getByRole('heading', { level: 2 }).textContent)).toEqual(['Upcoming bookings', 'Upcoming event', 'Shop order not yet collected', 'Store credit £30'])
    const links = rows.map((row) => within(row).getByRole('link'))
    await expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['View bookings', '/account/bookings'],
      ['View events', '/account/events'],
      ['View order', '/account/orders/order-10490'],
      ['Contact us', '/contact'],
    ])
    const [bookings] = rows as [HTMLElement]
    const [first, second, note] = [...bookings.querySelectorAll<HTMLElement>('p')] as [HTMLElement, HTMLElement, HTMLElement]
    await expect(first).toHaveTextContent('Contrast Therapy - 08:00 - Thursday 12 November')
    await expect(gaps(within(bookings).getByRole('heading', { level: 2 }), first, second, note)).toEqual([16, 8, 16])
    await expect([styleOf(within(bookings).getByRole('heading', { level: 2 })), styleOf(first), styleOf(note)]).toEqual(['12px capitals', '12px', '12px'])
    for (const [index, link] of links.entries()) {
      await expect(round(box(link).top - box(rows[index] as HTMLElement).top, box(panel).right - box(link).right)).toEqual([0, 16])
    }
    await expect(within(page).queryByRole('button')).toBeNull()
  },
}

/** On a phone (1086:13568): each row's button 16 under its words, at their left. */
export const BlockedMobile: Story = {
  name: 'Something to sort out first, on a phone',
  ...PHONE,
  beforeEach: fresh({ quote: [done(CLOSE_QUOTE_BLOCKED)] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'blocked')
    for (const row of page.querySelectorAll<HTMLElement>('[data-close-blocker]')) {
      const note = [...row.querySelectorAll('p')].at(-1) as HTMLElement
      const link = within(row).getByRole('link')
      await expect([gap(note, link), Math.round(box(link).left - box(note).left)]).toEqual([16, 0])
    }
    await noSideways()
  },
}

/**
 * Not drawn (G12, WQ243, WQ253): money owed either way, an order still to be sent, two memberships, what is still on its way,
 * and (W92o3) a payment staff have to check with them.
 */
export const BlockedMoney: Story = {
  name: 'Money owed first (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(blockedBy(CLOSE_MONEY_BLOCKERS))] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'blocked')
    await expect([...page.querySelectorAll('[data-close-blocker]')].map((row) => [row.querySelector('h2')?.textContent, [...row.querySelectorAll('p')].at(-1)?.textContent, row.querySelector('a')?.textContent])).toEqual([
      ['Payment needed', 'Pay for it or cancel it first', 'View booking'],
      ['Shop order not yet sent', 'You can close your account once it’s been sent.', 'View order'],
      ['Membership payment failed', 'Pay it or get in touch first', 'View membership'],
      ['Your Core - 4 Sessions membership', 'Cancel your membership first, then you can close your account once it has ended.', 'View membership'],
      ['Your All-Access - Unlimited membership', 'Your membership ends on 12 December 2026. You can close your account after that.', 'View membership'],
      ['We owe you £20', 'Please contact us first', 'Contact us'],
      ['A refund is on its way to you', 'You can close your account once it’s gone through.', 'Contact us'],
      ['A payment is still going through', 'You can close your account once it’s finished. Please try again in a few minutes.', 'Contact us'],
      ['We need to check a payment with you', 'Please contact us first', 'Contact us'],
    ])
  },
}

export const BlockedMoneyMobile: Story = {
  name: 'Money owed first (not drawn), on a phone',
  ...PHONE,
  beforeEach: fresh({ quote: [done(blockedBy(CLOSE_MONEY_BLOCKERS))] }),
  play: async ({ canvasElement }) => {
    await showing(canvasElement, 'blocked')
    await noSideways()
  },
}

/** Not drawn: one thing alone. */
export const BlockedOne: Story = {
  name: 'One thing to sort out first (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(blockedBy(CLOSE_BLOCKERS.slice(3)))] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'blocked')
    await expect(part(intro(page), 'p')).toHaveTextContent('There’s one thing to sort out before you can close your account. Once it’s sorted, come back here to close your account.')
  },
}

/** A membership's row: its title, what it says, and where its button goes. */
const theRow = (page: HTMLElement): (string | null | undefined)[] => {
  const row = part(page, '[data-close-blocker]')
  const link = within(row).getByRole('link')
  return [row.querySelector('h2')?.textContent, ...[...row.querySelectorAll('p')].map((words) => words.textContent), link.textContent, link.getAttribute('href')]
}

/** Not drawn (WQ253): a membership still renewing: it is cancelled first, on its own page, and the account closed once it has ended. */
export const BlockedMembership: Story = {
  name: 'A membership to cancel first (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(blockedBy([MEMBERSHIP_RENEWING]))] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'blocked')
    await expect(theRow(page)).toEqual(['Your Core - 4 Sessions membership', 'Cancel your membership first, then you can close your account once it has ended.', 'View membership', '/account/membership'])
    const row = part(page, '[data-close-blocker]')
    await expect(gap(part(row, 'h2'), part(row, 'p'))).toBe(16)
    await expect(within(page).queryByRole('button')).toBeNull()
  },
}

export const BlockedMembershipMobile: Story = {
  name: 'A membership to cancel first (not drawn), on a phone',
  ...PHONE,
  beforeEach: fresh({ quote: [done(blockedBy([MEMBERSHIP_RENEWING]))] }),
  play: async ({ canvasElement }) => {
    await showing(canvasElement, 'blocked')
    await noSideways()
  },
}

/** Not drawn (WQ253): cancelled already: the day it ends. */
export const BlockedMembershipEnding: Story = {
  name: 'A membership still to end (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(blockedBy([MEMBERSHIP_ENDING]))] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'blocked')
    await expect(theRow(page)).toEqual(['Your All-Access - Unlimited membership', 'Your membership ends on 12 December 2026. You can close your account after that.', 'View membership', '/account/membership'])
  },
}

/** Not drawn (WQ253): its last day has gone by and Stripe hasn't ended it: a person has to look. */
export const BlockedMembershipPastItsEnd: Story = {
  name: 'A membership past its end (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(blockedBy([MEMBERSHIP_PAST_ITS_END]))] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'blocked')
    await expect(theRow(page)).toEqual(['Your Core - 4 Sessions membership', 'Please contact us first', 'Contact us', '/contact'])
  },
}

const WAIT = 'For your security, you can do this from 17 November 2026, 7 days after your email address was changed.'

/** Not drawn (WQ254): the email was changed less than seven days ago: the day it can be closed, and nothing else to do or press. */
export const EmailChanged: Story = {
  name: 'Seven days after a change of email (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(CLOSE_QUOTE_WAITS)] }),
  play: async ({ canvas, canvasElement }) => {
    const page = await showing(canvasElement, 'blocked')
    await expect([title(page).textContent, part(intro(page), 'p').textContent]).toEqual(['Closing your account', WAIT])
    await expect([page.querySelector('[data-close-blockers]'), within(page).queryByRole('button')]).toEqual([null, null])
    await expect(canvas.getByRole('link', { name: 'Back to preferences' })).toBeVisible()
  },
}

export const EmailChangedMobile: Story = {
  name: 'Seven days after a change of email (not drawn), on a phone',
  ...PHONE,
  beforeEach: fresh({ quote: [done(CLOSE_QUOTE_WAITS)] }),
  play: async ({ canvasElement }) => {
    await showing(canvasElement, 'blocked')
    await noSideways()
  },
}

/** Not drawn (WQ254): and something to sort out meanwhile: both are said, so it can be done before that day. */
export const EmailChangedAndMore: Story = {
  name: 'A change of email, and something to sort out (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(blockedBy(CLOSE_BLOCKERS.slice(3), '2026-11-17'))] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'blocked')
    await expect(part(intro(page), 'p')).toHaveTextContent(`There’s one thing to sort out before you can close your account. Once it’s sorted, come back here to close your account. ${WAIT}`)
    await expect(page.querySelectorAll('[data-close-blocker]')).toHaveLength(1)
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// What closing does

/**
 * Figma's page (1067:8152), less its membership (WQ253): the title and its line; the panel of what becomes of the pass;
 * What we keep, its words in Copy 14; then Confirm: the tick, where the code will go, and the two buttons 8 apart. 32
 * between the parts, 16 inside them.
 */
export const Confirm: Story = {
  name: 'What closing does',
  ...DESKTOP,
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    await expect([title(page).textContent, part(intro(page), 'p').textContent]).toEqual(['Close your account', 'What happens to your passes'])
    const [panel, keep, form] = [part(page, '[data-close-panel]'), part(page, '[data-close-keep]'), part(page, '[data-close-form="confirm"]')]
    await expect(gaps(intro(page), panel, keep, form)).toEqual([32, 32, 32])
    const [lost] = [...panel.children] as [HTMLElement]
    await expect([panel.children.length, Math.round(box(lost).top - box(panel).top), Math.round(box(panel).bottom - box(lost).bottom)]).toEqual([1, 16, 16])
    await expect(gaps(...lost.children)).toEqual([16])
    await expect([...lost.children].map((words) => words.textContent)).toEqual(['You’ll lose 3 sessions on your 5 Session - All-Access pass', 'Unused pass sessions can’t be refunded or transferred.'])
    const kept = part(keep, 'p')
    await expect([gap(part(keep, 'h2'), kept), styleOf(kept)]).toEqual([16, '14px'])
    const control = part(form, '[data-checkbox-control]')
    const [note, buttons] = [part(form, ':scope > p'), part(form, '[data-close-buttons]')]
    await expect(gaps(part(form, 'h2'), control, note, buttons)).toEqual([16, 16, 16])
    await expect(within(form).getByRole('checkbox', { name: 'I understand I’ll lose my remaining pass sessions.' })).not.toBeChecked()
    await expect(note).toHaveTextContent('We’ll email a 6-digit code to bob@gmail.com to confirm it’s you.')
    const [send, stay] = [press(page, 'Send code'), press(page, 'Keep my account')]
    await expect(round(box(stay).left - box(send).right, box(stay).top - box(send).top)).toEqual([8, 0])
    await expect(CODE).not.toHaveBeenCalled()
  },
}

/** On a phone (1086:13795). */
export const ConfirmMobile: Story = {
  name: 'What closing does, on a phone',
  ...PHONE,
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    await expect(gaps(intro(page), part(page, '[data-close-panel]'), part(page, '[data-close-keep]'), part(page, '[data-close-form]'))).toEqual([32, 32, 32])
    await noSideways()
  },
}

/** G13: no pass: no line about one, no panel and no tick. The code alone confirms it. */
export const ConfirmNothing: Story = {
  name: 'What closing does, with no pass (G13)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(CLOSE_QUOTE_NOTHING)] }),
  play: async ({ canvas, canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    await expect([part(page, '[data-page-intro]').children.length, page.querySelector('[data-close-panel]'), canvas.queryByRole('checkbox')]).toEqual([1, null, null])
    await expect(gap(intro(page), part(page, '[data-close-keep]'))).toBe(32)
    await userEvent.click(press(page, 'Send code'))
    await closeWith(await showing(canvasElement, 'code'))
    const last = await closedShown(canvasElement)
    await expect(within(last).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['Your account is closed', 'Changed your mind?'])
    await expect(CLOSE).toHaveBeenCalledWith('story-login', expect.any(String), { code: '123456', confirmed: { passes: [] } })
  },
}

/** Not drawn: two passes, 32 apart on the panel. */
export const ConfirmSeveral: Story = {
  name: 'What closing does, with two passes (not drawn)',
  ...PHONE,
  beforeEach: fresh({ quote: [done(CLOSE_QUOTE_SEVERAL)] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    const items = [...part(page, '[data-close-panel]').children] as HTMLElement[]
    await expect([items.length, ...gaps(...items)]).toEqual([2, 32])
    await noSideways()
  },
}

/** Not drawn: Send code with the box unticked: its words under it, the focus on it, nothing sent; ticked, they go. */
export const TickMissing: Story = {
  name: 'The tick missing (not drawn)',
  ...DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    await userEvent.click(press(page, 'Send code'))
    const words = await canvas.findByText('Please tick the box to confirm you understand.')
    await expect(tick(page)).toHaveFocus()
    await expect(tick(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(CODE).not.toHaveBeenCalled()
    await userEvent.click(tick(page))
    await waitFor(() => expect(words).not.toBeInTheDocument())
  },
}

/** Keep my account: back to Preferences, nothing sent. */
export const KeepMyAccount: Story = {
  name: 'Keep my account',
  ...DESKTOP,
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    await userEvent.click(press(page, 'Keep my account'))
    await expect(getRouter().push).toHaveBeenCalledWith(...TO_PREFERENCES)
    await expect([CODE.mock.calls.length, CLOSE.mock.calls.length, LOG_OUT.mock.calls.length]).toEqual([0, 0, 0])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The code

/** Not drawn (WQ109): while the code is sent: Send code shows the ring, and Keep my account waits. */
export const SendingCode: Story = {
  name: 'The code being sent (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ hold: 'code' }),
  play: async ({ canvas, canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    await userEvent.click(tick(page))
    await userEvent.click(press(page, 'Send code'))
    await expect(press(page, 'Send code')).toHaveAttribute('aria-busy', 'true')
    await expect(press(page, 'Keep my account')).toBeDisabled()
    await expect(canvas.getByText('Sending your code')).toBeInTheDocument()
    // Pressed again while it is on its way: one code.
    await userEvent.click(press(page, 'Send code'))
    held.answer()
    await showing(canvasElement, 'code')
    await expect(CODE).toHaveBeenCalledTimes(1)
  },
}

/**
 * Figma's enter code (1086:13970), in Confirm's place: the six boxes the whole width, 8 apart, the first with the focus;
 * "Sent to ..." and, at the right, Resend code in Copy 12 with no line under it; that it can't be undone; the two
 * buttons. 16 between them all. Six digits in do nothing by themselves.
 */
export const EnterCode: Story = {
  name: 'Enter code',
  ...DESKTOP,
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await expect([CODE.mock.calls[0]?.[0], (CODE.mock.calls[0]?.[1].length ?? 0) >= 16]).toEqual(['story-login', true])
    const form = part(page, '[data-close-form="code"]')
    const group = within(form).getByRole('group', { name: 'Code from your email' })
    const boxes = codeBoxes(page)
    await waitFor(() => expect(boxes[0]).toHaveFocus())
    const [sent, note, buttons] = [part(form, '[data-close-sent]'), part(form, ':scope > p'), part(form, '[data-close-buttons]')]
    await expect(gaps(part(form, 'h2'), group, sent, note, buttons)).toEqual([16, 16, 16, 16])
    await expect(Math.round(box(group).width)).toBe(Math.round(box(form).width))
    await expect(boxes.slice(1).map((one, index) => Math.round(box(one).left - box(boxes[index] as HTMLElement).right))).toEqual([8, 8, 8, 8, 8])
    const resend = press(page, 'Resend code')
    await expect(part(sent, 'p')).toHaveTextContent('Sent to bob@gmail.com')
    await expect([Math.round(box(form).right - box(resend).right), getComputedStyle(resend).textDecorationLine, styleOf(resend)]).toEqual([0, 'none', '12px'])
    await expect(note).toHaveTextContent('This can’t be undone. If you want to come back, you’ll need to create a new account.')
    await userEvent.paste('123456')
    await expect(typedCode(page)).toBe('123456')
    await expect(CLOSE).not.toHaveBeenCalled()
  },
}

/** On a phone (1086:14244): what is typed is 16px, so the phone doesn't zoom in (WQ252); the buttons wrap. */
export const EnterCodeMobile: Story = {
  name: 'Enter code, on a phone',
  ...PHONE,
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await expect(zoomedInto(canvasElement)).toEqual([])
    await expect(gaps(press(page, 'Close my account'), press(page, 'Keep my account'))).toEqual([8])
    await noSideways()
  },
}

/** Not drawn: no answer: the page's own words, over the buttons; pressed again, the same press (its key kept). */
export const CodeNotSent: Story = {
  name: 'The code not sent (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ code: [NO_ANSWER, CODE_SENT] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    await userEvent.click(tick(page))
    await userEvent.click(press(page, 'Send code'))
    const words = await within(page).findByRole('alert')
    await expect(words).toHaveTextContent('We couldn’t send your code just now. Nothing has changed. Please try again.')
    await expect([gap(part(page, '[data-close-form] > p:not([role])'), words), gap(words, part(page, '[data-close-buttons]'))]).toEqual([16, 16])
    await userEvent.click(press(page, 'Send code'))
    await showing(canvasElement, 'code')
    await expect(CODE.mock.calls[1]?.[1]).toBe(CODE.mock.calls[0]?.[1])
  },
}

/** Not drawn: five codes in an hour, in the Worker's words. */
export const CodesAllSent: Story = {
  name: 'No more codes for now (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ code: [CODES_ALL_SENT] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    await userEvent.click(tick(page))
    await userEvent.click(press(page, 'Send code'))
    await expect(await within(page).findByRole('alert')).toHaveTextContent('We’ve sent you 5 codes in the last hour. Please wait a while before asking for another.')
    await expect(page).toHaveAttribute('data-account-close', 'confirm')
  },
}

/**
 * Resend code: a new code, a press of its own (a new key); the digits typed go and the first box has the focus; "Code
 * sent" in its place (6 seconds, the sign-in popup's). Asked for again too soon: the Worker's words.
 */
export const ResendCode: Story = {
  name: 'Resend code (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ code: [CODE_SENT, CODE_TOO_SOON, CODE_SENT] }),
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await userEvent.click(codeBoxes(page)[0] as HTMLElement)
    await userEvent.paste('12')
    await userEvent.click(press(page, 'Resend code'))
    await expect(await within(page).findByRole('alert')).toHaveTextContent('Please wait a minute before asking for another code.')
    await expect(typedCode(page)).toBe('12')
    await userEvent.click(press(page, 'Resend code'))
    const sent = await within(page).findByText('Code sent')
    await expect(Math.round(box(part(page, '[data-close-form]')).right - box(sent).right)).toBe(0)
    await expect([within(page).queryByRole('alert'), within(page).queryByRole('button', { name: 'Resend code' }), typedCode(page)]).toEqual([null, null, ''])
    await expect(codeBoxes(page)[0]).toHaveFocus()
    await expect(new Set(CODE.mock.calls.map(([, key]) => key)).size).toBe(3)
  },
}

/** Not drawn: Close my account before all six digits are in: the boxes in their error state, nothing sent. */
export const CodeMissing: Story = {
  name: 'The code not typed (not drawn)',
  ...DESKTOP,
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await closeWith(page, '123')
    const words = await within(page).findByText('Enter the 6-digit code from your email.')
    await expect([boxesWrong(page), gap(within(page).getByRole('group', { name: 'Code from your email' }), words)]).toEqual([true, 8])
    await expect(codeBoxes(page)[0]).toHaveFocus()
    await expect(CLOSE).not.toHaveBeenCalled()
  },
}

/** Not drawn: a wrong code: the Worker's words 8 under the boxes, each read with them; typing again takes them away. */
export const CodeWrong: Story = {
  name: 'A wrong code (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ close: [CODE_WRONG, CLOSED] }),
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await closeWith(page, '111111')
    const words = await within(page).findByText('That code isn’t right or has expired. Check the latest email, or resend a new code.')
    await expect([boxesWrong(page), gap(within(page).getByRole('group', { name: 'Code from your email' }), words)]).toEqual([true, 8])
    await expect(codeBoxes(page)[0]).toHaveFocus()
    await expect(codeBoxes(page)[0]).toHaveAccessibleDescription(words.textContent ?? '')
    await userEvent.paste('222222')
    await expect([words.isConnected, boxesWrong(page)]).toEqual([false, false])
    await userEvent.click(press(page, 'Close my account'))
    await closedShown(canvasElement)
    await expect(CLOSE.mock.calls.map(([, , input]) => input.code)).toEqual(['111111', '222222'])
  },
}

export const CodeWrongMobile: Story = {
  name: 'A wrong code (not drawn), on a phone',
  ...PHONE,
  beforeEach: fresh({ close: [CODE_WRONG] }),
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await closeWith(page)
    await within(page).findByText('That code isn’t right or has expired. Check the latest email, or resend a new code.')
    await noSideways()
  },
}

/**
 * Not drawn: a code that can't be used any more (five tries, or used). From then on it doesn't stand, so a new one asked
 * for too soon gives the Worker's words, never the boxes for the old one.
 */
export const CodeExpired: Story = {
  name: 'A code that can’t be used any more (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ close: [CODE_EXPIRED, CLOSE_FIGURES_CHANGED], code: [CODE_SENT, CODE_TOO_SOON] }),
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await closeWith(page)
    await within(page).findByText('That code can’t be used any more. Please resend a new code.')
    await expect(boxesWrong(page)).toBe(true)
    await closeWith(page, '222222')
    const again = await showing(canvasElement, 'confirm')
    await userEvent.click(tick(again))
    await userEvent.click(press(again, 'Send code'))
    await expect(await within(again).findByText('Please wait a minute before asking for another code.')).toBeVisible()
    await expect(again).toHaveAttribute('data-account-close', 'confirm')
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The close

/** Not drawn (WQ109): while the account is closed: the ring on Close my account, and nothing else can be pressed. */
export const Closing: Story = {
  name: 'The account being closed (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ hold: 'close' }),
  play: async ({ canvas, canvasElement }) => {
    const page = await codeSent(canvasElement)
    await closeWith(page)
    await expect(press(page, 'Close my account')).toHaveAttribute('aria-busy', 'true')
    await expect(press(page, 'Keep my account')).toBeDisabled()
    await expect(press(page, 'Resend code')).toHaveAttribute('aria-disabled', 'true')
    await expect(canvas.getByText('Closing your account')).toBeInTheDocument()
    await userEvent.click(press(page, 'Close my account'))
    await userEvent.click(press(page, 'Resend code'))
    await expect([CLOSE.mock.calls.length, CODE.mock.calls.length]).toEqual([1, 1])
    held.answer()
    await closedShown(canvasElement)
  },
}

/**
 * The account closed (1067:8369): Close my account sends the code and what the page showed (Q18), with a key of its own;
 * then the last page, in the grid's 6th to 20th columns with no menu (311 in and 877 wide here; Figma's frame has them at
 * 308 and 883), from the top with its heading focused, and Bob signed out on this device. No sign-in is asked for.
 */
export const Closed: Story = {
  name: 'The account closed',
  ...DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await closeWith(await codeSent(canvasElement))
    const page = await closedShown(canvasElement)
    const [login, key, input] = CLOSE.mock.calls[0] as Parameters<AccountWrites['close']>
    await expect([login, key.length >= 16, input]).toEqual([
      'story-login',
      true,
      {
        code: '123456',
        confirmed: { passes: [{ passId: 'pass-all-access', sessionsLeft: 3 }] },
      },
    ])
    await waitFor(() => expect(LOG_OUT).toHaveBeenCalledTimes(1))
    const heading = within(page).getByRole('heading', { level: 1, name: 'Your account is closed' })
    await expect(heading).toHaveFocus()
    await expect([window.scrollY, Math.round(box(heading).top)]).toEqual([0, 160])
    await expect(canvasElement.querySelector('[data-account="nav"]')).toBeNull()
    await expect(round(box(page).left, box(page).width)).toEqual([311, 877])
    const [top, panel, home] = [part(page, '[data-page-intro]'), part(page, '[data-close-panel]'), within(page).getByRole('link', { name: 'Back to home' })]
    await expect(gaps(top, panel, home)).toEqual([32, 32])
    await expect(within(top).getByText('You’ve been signed out and we’ve sent a confirmation to bob@gmail.com.')).toBeVisible()
    // WQ253: no membership's end, last payment or receipt to speak of.
    await expect([...panel.children].map((one) => [...one.children].map((words) => words.textContent))).toEqual([['Changed your mind?', 'You’re always welcome back. Create a new account any time.']])
    await expect([home.getAttribute('href'), getComputedStyle(home).backgroundColor]).toEqual(['/', painted(home, 'bg-surface-secondary')])
    await expect([SIGN_IN.mock.calls.length, CHECK.mock.calls.length, getRouter().push.mock.calls.length]).toEqual([0, 0, 0])
    await expect(canvas.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  },
}

/** On a phone (1086:14306): straight under the header, with no section Select. */
export const ClosedMobile: Story = {
  name: 'The account closed, on a phone',
  ...PHONE,
  play: async ({ canvasElement }) => {
    await closeWith(await codeSent(canvasElement))
    const page = await closedShown(canvasElement)
    await expect([canvasElement.querySelector('[data-select]'), Math.round(box(page).top), Math.round(box(page).left)]).toEqual([null, 73, 16])
    await noSideways()
  },
}

/**
 * Not drawn: the close got no answer. It may have gone through, so the page says only that it couldn't confirm it.
 * Pressed again (the same press, its key kept), the Worker refuses the login as no customer's: the account had closed.
 */
export const ClosedNoAnswer: Story = {
  name: 'No answer, and it had closed (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ close: [NO_ANSWER, NOT_LINKED] }),
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await closeWith(page)
    await expect(await within(page).findByRole('alert')).toHaveTextContent('We couldn’t confirm that your account was closed. Please try again.')
    await expect(typedCode(page)).toBe('123456')
    await userEvent.click(press(page, 'Close my account'))
    const last = await closedShown(canvasElement)
    await expect(within(last).getByText('You’ve been signed out and we’ve sent a confirmation to bob@gmail.com.')).toBeVisible()
    await expect(CLOSE.mock.calls[1]?.[1]).toBe(CLOSE.mock.calls[0]?.[1])
    await waitFor(() => expect(LOG_OUT).toHaveBeenCalledTimes(1))
    await expect([CHECK.mock.calls.length, SIGN_IN.mock.calls.length]).toEqual([0, 0])
  },
}

/** Not drawn: the same, found by Resend code. */
export const ClosedFoundByResend: Story = {
  name: 'No answer, and Resend code finds it closed (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ close: [NO_ANSWER], code: [CODE_SENT, NOT_LINKED] }),
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await closeWith(page)
    await within(page).findByRole('alert')
    await userEvent.click(press(page, 'Resend code'))
    await closedShown(canvasElement)
    await waitFor(() => expect(LOG_OUT).toHaveBeenCalledTimes(1))
    await expect([CHECK.mock.calls.length, SIGN_IN.mock.calls.length]).toEqual([0, 0])
  },
}

/** A login that is no customer's with no close of this page's own left unanswered: the frame asks who is signed in; nothing is said to have closed. */
export const NotLinkedWithNoClose: Story = {
  name: 'Not a customer’s login, with no close sent',
  ...DESKTOP,
  beforeEach: fresh({ code: [NOT_LINKED] }),
  play: async ({ canvasElement }) => {
    const page = await showing(canvasElement, 'confirm')
    await userEvent.click(tick(page))
    await userEvent.click(press(page, 'Send code'))
    await waitFor(() => expect(SIGN_IN).toHaveBeenCalledTimes(1))
    await expect(SIGN_IN.mock.calls[0]?.[0].next).toBe(CLOSE_ADDRESS)
    await expect([CHECK.mock.calls.length, LOG_OUT.mock.calls.length, canvasElement.querySelector('[data-account="closed"]')]).toEqual([1, 0, null])
  },
}

/** Not drawn: the database rolled the close back: nothing has changed, in the Worker's words; pressed again, a new press. */
export const CloseTryAgain: Story = {
  name: 'Nothing has changed (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ close: [CLOSE_TRY_AGAIN, CLOSED] }),
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    await closeWith(page)
    await expect(await within(page).findByRole('alert')).toHaveTextContent('Nothing has changed. Please try again.')
    await expect(boxesWrong(page)).toBe(false)
    await userEvent.click(press(page, 'Close my account'))
    await closedShown(canvasElement)
    await expect(CLOSE.mock.calls[1]?.[1]).not.toBe(CLOSE.mock.calls[0]?.[1])
  },
}

/** A booking made at the desk since the page was read (R5): refused, and the page is now the list, from the top. */
export const BlockedAtThePress: Story = {
  name: 'Something has come up since',
  ...DESKTOP,
  beforeEach: fresh({ close: [CLOSE_NOW_BLOCKED] }),
  play: async ({ canvasElement }) => {
    await closeWith(await codeSent(canvasElement))
    const page = await showing(canvasElement, 'blocked')
    await expect([...page.querySelectorAll('[data-close-blocker] h2')].map((heading) => heading.textContent)).toEqual(['Upcoming bookings'])
    await expect(title(page)).toHaveFocus()
    await expect([title(page).textContent, window.scrollY, QUOTE.mock.calls.length]).toEqual(['Closing your account', 0, 1])
    await expect(LOG_OUT).not.toHaveBeenCalled()
  },
}

/** WQ254: the email changed on another device since the code was sent: refused, and the page is now the day it can be closed. */
export const EmailChangedAtThePress: Story = {
  name: 'The email changed since (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ close: [CLOSE_EMAIL_CHANGED] }),
  play: async ({ canvasElement }) => {
    await closeWith(await codeSent(canvasElement))
    const page = await showing(canvasElement, 'blocked')
    await expect(part(intro(page), 'p')).toHaveTextContent(WAIT)
    await expect(title(page)).toHaveFocus()
    await expect([page.querySelector('[data-close-form]'), QUOTE.mock.calls.length, LOG_OUT.mock.calls.length]).toEqual([null, 1, 0])
  },
}

/**
 * Q18: what was confirmed has changed (a session used since): refused, and the page shows the figures as they now stand,
 * from the top, to be ticked afresh, with the Worker's words over them. Send code within the minute: the last code still
 * stands, so on to its boxes; the close then sends the new figures.
 */
export const FiguresChanged: Story = {
  name: 'What was confirmed has changed (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ close: [CLOSE_FIGURES_CHANGED, CLOSED], code: [CODE_SENT, CODE_TOO_SOON] }),
  play: async ({ canvas, canvasElement }) => {
    await closeWith(await codeSent(canvasElement))
    const page = await showing(canvasElement, 'confirm')
    const words = within(page).getByRole('alert')
    await expect(words).toHaveTextContent('Your passes have changed since you opened this. Please check them and confirm again.')
    await expect(gaps(intro(page), words, part(page, '[data-close-panel]'))).toEqual([32, 32])
    await expect(canvas.getByRole('heading', { level: 2, name: 'You’ll lose 2 sessions on your 5 Session - All-Access pass' })).toBeVisible()
    await expect(title(page)).toHaveFocus()
    await expect(window.scrollY).toBe(0)
    await expect(tick(page)).not.toBeChecked()
    await userEvent.click(tick(page))
    await userEvent.click(press(page, 'Send code'))
    const again = await showing(canvasElement, 'code')
    await expect(within(again).queryByText('Please wait a minute before asking for another code.')).toBeNull()
    await closeWith(again)
    await closedShown(canvasElement)
    await expect(CLOSE.mock.calls.map(([, , input]) => input.confirmed.passes)).toEqual([[{ passId: 'pass-all-access', sessionsLeft: 3 }], [{ passId: 'pass-all-access', sessionsLeft: 2 }]])
  },
}

/** The same, the Worker's refusal with no quote (its read again failed): the page reads it again. */
export const FiguresChangedReadAgain: Story = {
  name: 'What was confirmed has changed, read again (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [done(CLOSE_QUOTE), done(CLOSE_FIGURES_CHANGED.quote)], close: [{ kind: 'refused', message: CLOSE_FIGURES_CHANGED.message, reason: 'figures_changed', field: null }] }),
  play: async ({ canvas, canvasElement }) => {
    await closeWith(await codeSent(canvasElement))
    const page = await showing(canvasElement, 'confirm')
    await expect(canvas.getByRole('heading', { level: 2, name: 'You’ll lose 2 sessions on your 5 Session - All-Access pass' })).toBeVisible()
    await expect(within(page).getByRole('alert')).toBeVisible()
    await expect(QUOTE).toHaveBeenCalledTimes(2)
  },
}

/** Bob has gone to another of the account's pages while the account is closed: home, then signed out, as at Log out. */
export const LeftMeanwhile: Story = {
  name: 'The page left while the account closes',
  ...DESKTOP,
  beforeEach: fresh({ hold: 'close' }),
  play: async ({ canvas, canvasElement }) => {
    await closeWith(await codeSent(canvasElement))
    site.go(BOOKINGS)
    await canvas.findByRole('heading', { level: 1, name: 'Another page of the account' })
    held.answer()
    await waitFor(() => expect(LOG_OUT).toHaveBeenCalledTimes(1))
    await expect(getRouter().push).toHaveBeenCalledWith(...HOME)
    await expect(getRouter().push.mock.invocationCallOrder[0]).toBeLessThan(LOG_OUT.mock.invocationCallOrder[0] ?? 0)
    await expect([SIGN_IN.mock.calls.length, canvasElement.querySelector('[data-account="closed"]')]).toEqual([0, null])
  },
}

/** The last page stays only where it was: at any other page of the account a sign-in is asked for, and it doesn't come back. */
export const LastPageLeft: Story = {
  name: 'The last page left',
  ...DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await closeWith(await codeSent(canvasElement))
    await closedShown(canvasElement)
    await waitFor(() => expect(LOG_OUT).toHaveBeenCalledTimes(1))
    site.go(BOOKINGS)
    await waitFor(() => expect(SIGN_IN).toHaveBeenCalledTimes(1))
    await expect([SIGN_IN.mock.calls[0]?.[0].next, canvasElement.querySelector('[data-account="closed"]')]).toEqual([BOOKINGS, null])
    site.who({ status: 'signed_in', me: { ...ME } })
    await canvas.findByRole('heading', { level: 1, name: 'Another page of the account' })
    site.go(CLOSE_ADDRESS)
    await showing(canvasElement, 'confirm')
  },
}

/** Someone signs in again over the last page (a new account, from the booking panel): the page is theirs. */
export const SignedInAgain: Story = {
  name: 'Signed in again over the last page',
  ...DESKTOP,
  play: async ({ canvasElement }) => {
    await closeWith(await codeSent(canvasElement))
    await closedShown(canvasElement)
    await waitFor(() => expect(LOG_OUT).toHaveBeenCalledTimes(1))
    site.who({ status: 'signed_in', me: { ...ME } })
    await showing(canvasElement, 'confirm')
    await expect(canvasElement.querySelector('[data-account="closed"]')).toBeNull()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The read's states (not drawn)

export const Loading: Story = {
  name: 'Being read (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ hold: 'quote' }),
  play: async ({ canvas, canvasElement }) => {
    const page = await showing(canvasElement, 'loading')
    await expect(await canvas.findByText('Checking your account')).toBeInTheDocument()
    await expect([title(page).textContent, title(page).className]).toEqual(['Close your account', 'sr-only'])
    await expect(gap(canvas.getByRole('link', { name: 'Back to preferences' }), part(page, '[data-account-read="loading"]'))).toBeLessThanOrEqual(32)
  },
}

/** No answer: Try again reads it again. The page's heading keeps the focus all along. */
export const Faulted: Story = {
  name: 'Not read (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [NO_ANSWER, done(CLOSE_QUOTE)] }),
  play: async ({ canvas, canvasElement }) => {
    const page = await showing(canvasElement, 'fault')
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    await showing(canvasElement, 'confirm')
    await expect(title(page)).toHaveFocus()
    await expect(QUOTE).toHaveBeenCalledTimes(2)
  },
}

/** Closing switched off: the Worker's words, and the way back. */
export const SwitchedOff: Story = {
  name: 'Switched off (not drawn)',
  ...DESKTOP,
  beforeEach: fresh({ quote: [CLOSE_OFF] }),
  play: async ({ canvas, canvasElement }) => {
    const page = await showing(canvasElement, 'not_found')
    await expect(title(page)).toHaveTextContent('Close your account')
    await expect(part(page, '[data-close-refused]')).toHaveTextContent('Sorry, we can’t make this change online right now. Please try again later.')
    await expect(within(page).queryByRole('button')).toBeNull()
    await expect(canvas.getByRole('link', { name: 'Back to preferences' })).toBeVisible()
  },
}

/**
 * W92z2 (the W92z audit's M-a11y 3): where the code's message goes is in the page, drawn and empty, before its words
 * (it was not displayed until it had them, which a screen reader often skips). Empty, it takes no room.
 */
export const CodeMessagePlace: Story = {
  name: 'Enter code: the message’s place is there before its words (W92z2)',
  ...DESKTOP,
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    const place = part(page, '[data-code-input]').nextElementSibling as HTMLElement
    await expect([place.getAttribute('aria-live'), place.textContent, heardNow(place), Math.round(box(place).height)]).toEqual(['assertive', '', true, 0])
  },
}

/**
 * W92z2 (the W92z audit's M-a11y 6): the keyboard's ring round each of the code's six boxes (2px, 2px out) is there and
 * whole: nothing they stand in cuts it off.
 */
const codeRings = (device: typeof DESKTOP): Pick<Story, 'globals' | 'beforeEach' | 'play'> => ({
  ...device,
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const page = await codeSent(canvasElement)
    // By keyboard: Tab says so.
    await userEvent.tab()
    const rings = fieldRings(part(page, '[data-code-input]'))
    await expect(rings.map((ring) => [ring.field, ring.ring, ring.cutOffBy])).toEqual([1, 2, 3, 4, 5, 6].map((digit) => [`Digit ${digit} of 6`, 'solid 2px 2px', []]))
  },
})

export const CodeRingsWhole: Story = { name: 'Enter code: the keyboard’s ring on each box is whole (W92z2)', ...codeRings(DESKTOP) }
export const CodeRingsWholeMobile: Story = { name: 'Enter code: the keyboard’s ring on each box is whole, on a phone (W92z2)', ...codeRings(PHONE) }

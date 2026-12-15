import { fontOf, heardNow, saidName, toastSaid, whenWordsArrive } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { fakeStripe } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerMembershipCancelOutput, CustomerMembershipCancelQuote, CustomerMembershipKeepOutput, CustomerMembershipsOutput } from '@/contracts/customer-account'
import type { AccountAsks } from '@/lib/account/api'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'

import { AccountMembership } from './AccountMembership'
import { AccountShell } from './AccountShell'
import { answered } from './sample-bookings'
import { NO_PAYMENTS } from './sample-membership-payments'
import { ACTIVE, CANCELLING, ONE_ACTIVE, ONE_CANCELLING, ONE_IN_TERM, ONE_MOVED, ONE_YEARLY } from './sample-memberships'
import {
  MEMBERSHIP_ALREADY_ENDING,
  MEMBERSHIP_CANCEL_STRIPE_REFUSED,
  MEMBERSHIP_CANCELLED,
  MEMBERSHIP_CANCELLED_CONFIRMING,
  MEMBERSHIP_DATE_CHANGING,
  MEMBERSHIP_FIGURES_CHANGED,
  MEMBERSHIP_FIGURES_CHANGED_BARE,
  MEMBERSHIP_KEEP_STILL_SENDING,
  MEMBERSHIP_KEEP_STRIPE_REFUSED,
  MEMBERSHIP_KEPT,
  MEMBERSHIP_KEPT_CONFIRMING,
  MEMBERSHIP_NO_RENEWAL_DATE,
  MEMBERSHIP_NOT_ACTIVE,
  MEMBERSHIP_NOT_FOUND,
  MEMBERSHIP_NOTHING_TO_KEEP,
  MEMBERSHIP_QUOTE,
  MEMBERSHIP_QUOTE_IN_TERM,
  MEMBERSHIP_QUOTE_TWO_PAYMENTS,
  MEMBERSHIP_QUOTE_YEARLY,
  MEMBERSHIP_RENEWS_TODAY,
  MEMBERSHIP_STILL_SENDING,
  MEMBERSHIP_TRY_AGAIN,
  MEMBERSHIPS_OFF,
  NO_WRITES,
} from './sample-writes'

// W92g: Cancel membership and Keep my membership, from the account's Membership page (Figma 02 Designs - Stage 1: the
// Cancel membership popup over its page 1170:12340, on a phone 1177:20580; the cancelling card 1170:11890, its Keep my
// membership), inside the account's layout. Not drawn: G20's payments still to make (the lead's draft words), a yearly
// membership, the refusals, the toasts. The story's Worker answers at once, with the samples
// (components/account/sample-writes.ts, sample-memberships.ts): its read gives the membership as it is now, which a
// cancel or a keep that goes through moves on, as the Worker's own would.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'membership', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
const REJOIN = '/memberships-and-passes#memberships'
/** W92h: the card popup's Stripe (never asked for here: the popup stays shut). */
const NO_STRIPE = fakeStripe()

/** The story's Worker: the memberships as its read answers now. */
const now: { memberships: CustomerMembershipsOutput } = { memberships: ONE_ACTIVE }

const READ = fn<AccountAsks['memberships']>()
const QUOTE_CALL = fn<AccountWrites['membershipCancelQuote']>()
const CANCEL_CALL = fn<AccountWrites['membershipCancel']>()
const KEEP_CALL = fn<AccountWrites['membershipKeep']>()
const WRITES: AccountWrites = { ...NO_WRITES, membershipCancelQuote: QUOTE_CALL, membershipCancel: CANCEL_CALL, membershipKeep: KEEP_CALL }

function done<Answer>(answer: Answer): AccountWrite<Answer> {
  return { kind: 'done', answer }
}

/** ACTIVE once its cancel has gone through: set to end on 12 November 2026 (Figma's cancelling card). */
const SET_TO_END: CustomerMembershipsOutput = { memberships: [{ ...CANCELLING, membershipId: ACTIVE.membershipId }] }
/** CANCELLING once kept: running again, renewing on 12 November 2026. */
const RUNNING_AGAIN: CustomerMembershipsOutput = { memberships: [{ ...ACTIVE, membershipId: CANCELLING.membershipId }] }

/** Before each story: the Worker as the samples have it, and its calls as the story says they answer. */
function freshWorker(memberships: CustomerMembershipsOutput) {
  now.memberships = memberships
  READ.mockReset()
  READ.mockImplementation(async () => ({ kind: 'answer', answer: now.memberships }))
  QUOTE_CALL.mockReset()
  CANCEL_CALL.mockReset()
  KEEP_CALL.mockReset()
}

/** A cancel that goes through: the Worker then reads the membership as set to end. */
const cancelGoesThrough =
  (memberships: CustomerMembershipsOutput = ONE_ACTIVE, quote: CustomerMembershipCancelQuote = MEMBERSHIP_QUOTE, answer: CustomerMembershipCancelOutput = MEMBERSHIP_CANCELLED) =>
  () => {
    freshWorker(memberships)
    QUOTE_CALL.mockResolvedValue(done(quote))
    CANCEL_CALL.mockImplementation(async () => {
      now.memberships = SET_TO_END
      return done(answer)
    })
  }

/** A quote that says it can't be cancelled now, the Worker reading the membership as `readAfter` from then on. */
const quoteRefuses =
  (answer: AccountWrite<CustomerMembershipCancelQuote>, readAfter: CustomerMembershipsOutput = ONE_ACTIVE) =>
  () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockImplementation(async () => {
      now.memberships = readAfter
      return answer
    })
  }

/** A Keep that goes through: the Worker then reads the membership as running again. */
const keepGoesThrough =
  (answer: CustomerMembershipKeepOutput = MEMBERSHIP_KEPT) =>
  () => {
    freshWorker(ONE_CANCELLING)
    KEEP_CALL.mockImplementation(async () => {
      now.memberships = RUNNING_AGAIN
      return done(answer)
    })
  }

/** A Keep refused, the Worker reading the membership as `readAfter` from then on. */
const keepRefused =
  (answer: AccountWrite<CustomerMembershipKeepOutput>, readAfter: CustomerMembershipsOutput = ONE_CANCELLING) =>
  () => {
    freshWorker(ONE_CANCELLING)
    KEEP_CALL.mockImplementation(async () => {
      now.memberships = readAfter
      return answer
    })
  }

/** A press the story answers when it is ready (to see the page while the press is on its way). */
const held: { answer: () => void } = { answer: () => {} }

const meta = {
  title: 'Account/Membership cancel',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/membership' } } },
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

const page = (device: 'desktop' | 'mobile' | 'w320' = 'desktop') => ({
  // W92h: the card popup is drawn shut and never opened here; its Stripe is a fake all the same. W94a: no payments, so
  // the page is as before.
  args: { children: <AccountMembership token={TOKEN} rejoinAddress={REJOIN} ask={READ} askPayments={answered(NO_PAYMENTS)} writes={WRITES} cardSeam={NO_STRIPE} /> },
  globals: { viewport: { value: device, isRotated: false } },
})

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
/** Waits until the words' own font is in: a line that wraps is measured in that font. */
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const noSideways = async () => expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)

const popupOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-membership-cancel="popup"]') as HTMLElement
const modalOf = (popup: HTMLElement): HTMLElement => popup.querySelector('[data-membership-cancel="modal"]') as HTMLElement
const stepOf = (popup: HTMLElement): string | null => modalOf(popup).getAttribute('data-step')
const partOf = (popup: HTMLElement, name: string): HTMLElement => popup.querySelector(`[data-membership-cancel="${name}"]`) as HTMLElement
/** The popup's parts top to bottom (the notes for a screen reader take no room; nor, W92z2, does its status while it is empty). */
const partsOf = (popup: HTMLElement): HTMLElement[] =>
  [...modalOf(popup).children].filter(
    (part): part is HTMLElement => part instanceof HTMLElement && !part.hasAttribute('data-busy-note') && !(part.getAttribute('role') === 'status' && part.textContent === '')
  )
/** Each DetailRow's label and value. */
const rowsOf = (list: Element): (string | null)[][] => [...list.querySelectorAll('[data-detail-row]')].map((row) => [...row.children].map((part) => part.textContent))
const buttonsOf = (popup: HTMLElement): (string | null)[] => [...partOf(popup, 'buttons').children].map((button) => button.textContent)
const cardOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-membership-card]') as HTMLElement
/** The card's presses (W92h: Update card; W92g: Cancel membership or Keep my membership). */
const pressesOf = (canvasElement: HTMLElement): (string | null)[] => [...cardOf(canvasElement).querySelectorAll('[data-membership-actions] button')].map((button) => button.textContent)
const tagOf = (canvasElement: HTMLElement): string | null | undefined => cardOf(canvasElement).querySelector('[data-status-tag]')?.textContent
const titleOf = (canvasElement: HTMLElement): HTMLElement => within(cardOf(canvasElement)).getByRole('heading', { level: 2 })

/** The card's button, once the memberships are read and its font is in. */
async function cardButton(canvasElement: HTMLElement, name: string): Promise<HTMLElement> {
  await waitFor(() => expect(cardOf(canvasElement)).not.toBeNull())
  const press = await within(cardOf(canvasElement)).findByRole('button', { name: saidName(name) })
  await fontIn(press)
  return press
}

/** Presses the card's Cancel membership and gives the popup once its quote is in. */
async function opened(canvasElement: HTMLElement): Promise<HTMLElement> {
  await userEvent.click(await cardButton(canvasElement, 'Cancel membership'))
  const popup = popupOf(canvasElement)
  await waitFor(() => expect(stepOf(popup)).not.toBe('asking'))
  return popup
}

/** Once it has risen: in the middle of a wider window, 80 down on a phone. */
const risen = async (popup: HTMLElement, top: number | 'middle') =>
  waitFor(
    () => {
      const at = top === 'middle' ? (window.innerHeight - box(popup).height) / 2 : top
      expect(Math.abs(box(popup).top - at)).toBeLessThan(1)
    },
    { timeout: 3000 }
  )

/** The toast, in from the window's top right (WQ210): 405 wide, 12 from the top and right; on a phone 12 from each side. */
const toastAt = async (canvasElement: HTMLElement, tone: 'success' | 'error', device: 'desktop' | 'mobile') => {
  const toast = canvasElement.querySelector(`[data-toast="${tone}"]`) as HTMLElement
  const at = device === 'desktop' ? [1440 - 12 - 405, 405, 12] : [12, 390 - 24, 12]
  await waitFor(() => expect([Math.round(box(toast).left), Math.round(box(toast).width), Math.round(box(toast).top)]).toEqual(at), { timeout: 3000 })
}

const QUESTION = 'Your membership will end on 12 November 2026, at the end of your current month.'
const ROWS = [
  ['Membership ends', '12 November 2026'],
  ['Payments left', 'None'],
  ['Credits', 'Usable until the end date'],
]
// Figma: "Bookings after 12 November": the day it ends is the first day it no longer covers ("from").
const NOTE = 'Your 2-month minimum term is complete, so there are no more payments. Bookings from 12 November will need paying for or cancelling. You can change your mind any time before then.'

// ---------------------------------------------------------------------------------------------------------------------
// The popup

/**
 * Cancel membership pressed (1170:12340): the popup rises over its shade, the page behind inert, with when a cancel would
 * end it now (the Worker's quote, asked with the login for this membership): Figma's words but "from" for its "after".
 * Dark, 576 wide in the middle of the window, 16 inside, 32 between its parts; the summary on Surface/Card, 16 inside,
 * its rows 8 apart; the buttons the popup's width less 32, 8 apart. Focus on Close. Left open, for the a11y check.
 */
export const Popup: Story = {
  name: 'Cancel membership popup',
  ...page(),
  beforeEach: cancelGoesThrough(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const inside = within(popup)
    await expect(stepOf(popup)).toBe('quote')
    await expect(within(canvasElement).getByRole('dialog', { name: 'Cancel membership' })).toBe(popup)
    await expect(document.activeElement).toBe(inside.getByRole('button', { name: 'Close' }))
    await expect(QUOTE_CALL.mock.calls).toEqual([['story-login', 'membership-active']])
    await expect(CANCEL_CALL).not.toHaveBeenCalled()

    const [header, question, summary, note, buttons] = partsOf(popup) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect(within(header).getByRole('heading', { level: 2 })).toHaveTextContent('Cancel membership')
    await expect(question).toHaveTextContent(QUESTION)
    await expect(rowsOf(summary)).toEqual(ROWS)
    await expect(note).toHaveTextContent(NOTE)
    await expect(buttonsOf(popup)).toEqual(['Cancel membership', 'Keep membership'])
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).not.toBeNull()

    await fontIn(question)
    await risen(popup, 'middle')
    const modal = modalOf(popup)
    await expect([Math.round(box(modal).left), Math.round(box(modal).width)]).toEqual([(1440 - 576) / 2, 576])
    await expect(Math.round(box(header).top - box(modal).top)).toBe(16)
    await expect(Math.round(box(header).height)).toBe(12)
    await expect([gap(header, question), gap(question, summary), gap(summary, note), gap(note, buttons)]).toEqual([32, 32, 32, 32])
    await expect(Math.round(box(modal).bottom - box(buttons).bottom)).toBe(16)
    const [first, second, third] = [...summary.children] as [HTMLElement, HTMLElement, HTMLElement]
    await expect([Math.round(box(first).top - box(summary).top), gap(first, second), gap(second, third), Math.round(box(summary).bottom - box(third).bottom)]).toEqual([16, 8, 8, 16])
    const [confirm, keep] = [...buttons.children] as [HTMLElement, HTMLElement]
    await expect([Math.round(box(confirm).width), Math.round(box(keep).width), gap(confirm, keep)]).toEqual([544, 544, 8])
    // Figma's colours: the dark popup on Surface/Primary, the summary on Surface/Card, the note in Text/Muted Primary.
    await expect(modal).toHaveAttribute('data-theme', 'dark')
    await expect(getComputedStyle(note).color).not.toBe(getComputedStyle(question).color)
  },
}

/** On a phone (1177:20580): 16 in from each side and 80 down, its summary's rows 4 apart, its buttons 326 wide. Left open. */
export const PopupMobile: Story = {
  name: 'Cancel membership popup, on a phone',
  ...page('mobile'),
  beforeEach: cancelGoesThrough(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await risen(popup, 80)
    const modal = modalOf(popup)
    await expect([Math.round(box(modal).left), Math.round(box(modal).width)]).toEqual([16, 358])
    const summary = partOf(popup, 'summary')
    await expect(rowsOf(summary)).toEqual(ROWS)
    const [first, second, third] = [...summary.children] as [HTMLElement, HTMLElement, HTMLElement]
    await expect([gap(first, second), gap(second, third)]).toEqual([4, 4])
    for (const button of partOf(popup, 'buttons').children) await expect(Math.round(box(button).width)).toBe(326)
    await noSideways()
  },
}

/** Not drawn: on the narrowest phone the site works on (320): nothing wider than the window. Left open. */
export const PopupNarrow: Story = {
  name: 'Cancel membership popup, on a narrow phone',
  ...page('w320'),
  beforeEach: cancelGoesThrough(ONE_MOVED, MEMBERSHIP_QUOTE_TWO_PAYMENTS),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await risen(popup, 80)
    await expect(Math.round(box(modalOf(popup)).width)).toBe(320 - 32)
    await noSideways()
    for (const part of partsOf(popup)) await expect(part.scrollWidth).toBe(part.clientWidth)
  },
}

/**
 * G20 (not drawn, the lead's draft): inside its 2-month minimum term, one more payment before it ends: when, and how
 * much, in the question and the summary; the note says why it is still due. Left open.
 */
export const OnePaymentLeft: Story = {
  name: 'One more payment to make (G20, not drawn)',
  ...page(),
  beforeEach: cancelGoesThrough(ONE_IN_TERM, MEMBERSHIP_QUOTE_IN_TERM),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(partOf(popup, 'question')).toHaveTextContent('Your membership will end on 12 December 2026. You have 1 more payment of £45 to make, on 12 November 2026.')
    await expect(rowsOf(partOf(popup, 'summary'))).toEqual([
      ['Membership ends', '12 December 2026'],
      ['Payments left', '1 payment of £45'],
      ['Credits', 'Usable until the end date'],
    ])
    await expect(partOf(popup, 'note')).toHaveTextContent(
      'You’re still within your 2-month minimum term, so this payment is still due. Bookings from 12 December will need paying for or cancelling. You can change your mind any time before then.'
    )
    await expect(QUOTE_CALL.mock.calls).toEqual([['story-login', 'membership-in-term']])
    await risen(popup, 'middle')
  },
}

export const OnePaymentLeftMobile: Story = {
  name: 'One more payment to make, on a phone (G20, not drawn)',
  ...page('mobile'),
  beforeEach: cancelGoesThrough(ONE_IN_TERM, MEMBERSHIP_QUOTE_IN_TERM),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await risen(popup, 80)
    await expect(rowsOf(partOf(popup, 'summary'))[1]).toEqual(['Payments left', '1 payment of £45'])
    await noSideways()
  },
}

/**
 * G20 (not drawn): two more payments, its payment day moved to the 15th (a payment date change): both days, joined as the
 * site joins a list. Cancel membership sends the day and the payments as shown (R7), with its press key. Left open.
 */
export const TwoPaymentsLeft: Story = {
  name: 'Two more payments to make (G20, not drawn)',
  ...page(),
  beforeEach: cancelGoesThrough(ONE_MOVED, MEMBERSHIP_QUOTE_TWO_PAYMENTS),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(partOf(popup, 'question')).toHaveTextContent(
      'Your membership will end on 25 December 2026. You have 2 more payments of £45 to make, on 15 November 2026 and 15 December 2026.'
    )
    await expect(rowsOf(partOf(popup, 'summary'))).toEqual([
      ['Membership ends', '25 December 2026'],
      ['Payments left', '2 payments of £45'],
      ['Credits', 'Usable until the end date'],
    ])
    await expect(partOf(popup, 'note')).toHaveTextContent(
      'You’re still within your 2-month minimum term, so these payments are still due. Bookings from 25 December will need paying for or cancelling. You can change your mind any time before then.'
    )
    await risen(popup, 'middle')
  },
}

export const TwoPaymentsLeftMobile: Story = {
  name: 'Two more payments to make, on a phone (G20, not drawn)',
  ...page('mobile'),
  beforeEach: cancelGoesThrough(ONE_MOVED, MEMBERSHIP_QUOTE_TWO_PAYMENTS),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await risen(popup, 80)
    await noSideways()
  },
}

/** Not drawn: a yearly membership (no minimum term) ends at its renewal, with no more payments. Left open. */
export const Yearly: Story = {
  name: 'A yearly membership (not drawn)',
  ...page(),
  beforeEach: cancelGoesThrough(ONE_YEARLY, MEMBERSHIP_QUOTE_YEARLY),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(partOf(popup, 'question')).toHaveTextContent('Your membership will end on 1 February 2027, at the end of your current year.')
    await expect(rowsOf(partOf(popup, 'summary'))).toEqual([
      ['Membership ends', '1 February 2027'],
      ['Payments left', 'None'],
      ['Credits', 'Usable until the end date'],
    ])
    await expect(partOf(popup, 'note')).toHaveTextContent('There are no more payments. Bookings from 1 February will need paying for or cancelling. You can change your mind any time before then.')
  },
}

export const YearlyMobile: Story = {
  name: 'A yearly membership, on a phone (not drawn)',
  ...page('mobile'),
  beforeEach: cancelGoesThrough(ONE_YEARLY, MEMBERSHIP_QUOTE_YEARLY),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await risen(popup, 80)
    await noSideways()
  },
}

/**
 * Closing without cancelling: Esc, Keep membership, Close and the shade each close it and give the focus back to Cancel
 * membership; nothing is cancelled. Opened again, it asks the Worker again (the figures can change).
 */
export const Closing: Story = {
  name: 'Closed without cancelling',
  ...page(),
  beforeEach: cancelGoesThrough(),
  play: async ({ canvasElement }) => {
    const press = await cardButton(canvasElement, 'Cancel membership')
    const closes: ((popup: HTMLElement) => Promise<void>)[] = [
      async () => {
        await userEvent.keyboard('{Escape}')
      },
      async (popup) => userEvent.click(within(popup).getByRole('button', { name: 'Keep membership' })),
      async (popup) => userEvent.click(within(popup).getByRole('button', { name: 'Close' })),
      // The shade: a press on the layer round the popup.
      async (popup) => userEvent.click(popup.parentElement as HTMLElement),
    ]
    for (const [index, close] of closes.entries()) {
      const popup = await opened(canvasElement)
      await close(popup)
      await waitFor(() => expect(document.activeElement).toBe(press))
      await waitFor(() => expect(getComputedStyle(popup).visibility).toBe('hidden'), { timeout: 3000 })
      await expect(QUOTE_CALL).toHaveBeenCalledTimes(index + 1)
    }
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).toBeNull()
    await expect(CANCEL_CALL).not.toHaveBeenCalled()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Cancelled

/**
 * Cancel membership pressed: the cancel goes with its press key and the day and payments shown (R7). While it is on its
 * way the button shows its ring and keeps the focus, Keep membership and Close can't be pressed and Esc does nothing (its
 * answer must be seen). Gone through: the popup slides away, the toast (not drawn) says when it ends, and the page, read
 * again, shows the card set to end (1170:11890) with Keep my membership; the card's title has the focus (Cancel
 * membership, which had it, has gone).
 */
export const Cancelled: Story = {
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue(done(MEMBERSHIP_QUOTE))
    CANCEL_CALL.mockImplementation(
      () =>
        new Promise<AccountWrite<CustomerMembershipCancelOutput>>((resolve) => {
          held.answer = () => {
            now.memberships = SET_TO_END
            resolve(done(MEMBERSHIP_CANCELLED))
          }
        })
    )
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const inside = within(popup)
    const confirm = inside.getByRole('button', { name: 'Cancel membership' })
    await userEvent.click(confirm)
    await waitFor(() => expect(CANCEL_CALL).toHaveBeenCalledTimes(1))
    const [login, key, membershipId, confirmed] = CANCEL_CALL.mock.calls[0] as Parameters<AccountWrites['membershipCancel']>
    await expect([login, membershipId, confirmed]).toEqual(['story-login', 'membership-active', { endsOn: '2026-11-12', paymentsLeft: [] }])
    await expect(key.length).toBeGreaterThanOrEqual(16)

    await expect(confirm).toHaveAttribute('aria-busy', 'true')
    await expect(document.activeElement).toBe(confirm)
    await expect(inside.getByRole('button', { name: 'Keep membership' })).toBeDisabled()
    await expect(inside.getByRole('button', { name: 'Close' })).toHaveAttribute('aria-disabled', 'true')
    await expect([...popup.querySelectorAll('[data-busy-note]')].map((busy) => busy.textContent)).toEqual(['', 'Cancelling your membership'])
    await userEvent.keyboard('{Escape}')
    await userEvent.click(popup.parentElement as HTMLElement)
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(stepOf(popup)).toBe('quote')

    held.answer()
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership cancelled. It ends on 12 November 2026')
    await toastAt(canvasElement, 'success', 'desktop')
    await waitFor(() => expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Keep my membership']))
    await expect(tagOf(canvasElement)).toBe('Ends 12 November')
    await expect(READ).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(document.activeElement).toBe(titleOf(canvasElement)))
    await waitFor(() => expect(getComputedStyle(popup).visibility).toBe('hidden'), { timeout: 3000 })
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).toBeNull()
  },
}

/** On a phone: the toast 12 in from the top and each side (WQ210); the card set to end. */
export const CancelledMobile: Story = {
  name: 'Cancelled, on a phone',
  ...page('mobile'),
  beforeEach: cancelGoesThrough(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership cancelled. It ends on 12 November 2026')
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Keep my membership']))
    await waitFor(() => expect(getComputedStyle(popup).visibility).toBe('hidden'), { timeout: 3000 })
    await noSideways()
  },
}

/**
 * W92z2 (M-a11y 2): the page is given back before the toast speaks: its words arrive in the page behind the popup,
 * which the open popup holds inert (a screen reader doesn't read what arrives in an inert part). Asked at the very
 * moment the words arrive.
 */
export const CancelledToastHeard: Story = {
  name: 'Cancelled: the page is given back before the toast speaks',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue(done(MEMBERSHIP_QUOTE))
    CANCEL_CALL.mockImplementation(
      () =>
        new Promise<AccountWrite<CustomerMembershipCancelOutput>>((resolve) => {
          held.answer = () => {
            now.memberships = SET_TO_END
            resolve(done(MEMBERSHIP_CANCELLED))
          }
        })
    )
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await waitFor(() => expect(CANCEL_CALL).toHaveBeenCalledTimes(1))
    const said = canvasElement.querySelector('[data-toast-said="status"]') as HTMLElement
    await expect([said.textContent, heardNow(said)]).toEqual(['', false])
    const arrives = whenWordsArrive(said)
    held.answer()
    await expect(await arrives).toEqual({ words: 'Membership cancelled. It ends on 12 November 2026', heard: true })
  },
}

/** G20 (not drawn): the cancel inside the minimum term sends the payment shown, and the toast says the later end. */
export const OnePaymentLeftCancelled: Story = {
  name: 'One more payment to make, cancelled (G20, not drawn)',
  ...page(),
  beforeEach: cancelGoesThrough(ONE_IN_TERM, MEMBERSHIP_QUOTE_IN_TERM, { membershipId: 'membership-in-term', endsOn: '2026-12-12', confirming: null }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership cancelled. It ends on 12 December 2026')
    const [, , membershipId, confirmed] = CANCEL_CALL.mock.calls[0] as Parameters<AccountWrites['membershipCancel']>
    await expect([membershipId, confirmed]).toEqual(['membership-in-term', { endsOn: '2026-12-12', paymentsLeft: [{ on: '2026-11-12', amount: '45.00' }] }])
  },
}

/**
 * Not drawn: Stripe's answer wasn't clear (the change is made and being finished): the toast, then the Worker's words.
 * Left with the toast up (the a11y check and the picture).
 */
export const CancelledConfirming: Story = {
  name: 'Cancelled, Stripe’s answer not clear (not drawn)',
  ...page(),
  beforeEach: cancelGoesThrough(ONE_ACTIVE, MEMBERSHIP_QUOTE, MEMBERSHIP_CANCELLED_CONFIRMING),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(
      'Membership cancelled. It ends on 12 November 2026. We’re confirming this with our payment provider.'
    )
    await toastAt(canvasElement, 'success', 'desktop')
    await waitFor(() => expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Keep my membership']))
  },
}

export const CancelledConfirmingMobile: Story = {
  name: 'Cancelled, Stripe’s answer not clear, on a phone (not drawn)',
  ...page('mobile'),
  beforeEach: cancelGoesThrough(ONE_ACTIVE, MEMBERSHIP_QUOTE, MEMBERSHIP_CANCELLED_CONFIRMING),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('We’re confirming this with our payment provider.')
    await toastAt(canvasElement, 'success', 'mobile')
    await noSideways()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Refusals (not drawn): the Worker's words (R8) in the question's place, Keep membership alone; the page reads it again

/**
 * Renews today: the quote's refusal, in the Worker's words, with Keep membership alone; the focus on Close; the page
 * reads the membership again behind the popup. Keep membership gives the focus back to Cancel membership. Left open.
 */
export const RenewsToday: Story = {
  name: 'Refused: renews today',
  ...page(),
  beforeEach: quoteRefuses(done(MEMBERSHIP_RENEWS_TODAY)),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const inside = within(popup)
    await expect(stepOf(popup)).toBe('refused')
    await expect(inside.getByRole('status')).toHaveTextContent('Your membership renews today. Please try again once today’s payment has gone through.')
    await expect([partOf(popup, 'question'), partOf(popup, 'summary'), partOf(popup, 'note')]).toEqual([null, null, null])
    await expect(buttonsOf(popup)).toEqual(['Keep membership'])
    await expect(document.activeElement).toBe(inside.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(READ).toHaveBeenCalledTimes(2))
    await expect(CANCEL_CALL).not.toHaveBeenCalled()
  },
}

export const RenewsTodayMobile: Story = {
  name: 'Refused: renews today, on a phone',
  ...page('mobile'),
  beforeEach: quoteRefuses(done(MEMBERSHIP_RENEWS_TODAY)),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getByRole('status')).toHaveTextContent(MEMBERSHIP_RENEWS_TODAY.blocked?.message ?? '')
    await risen(popup, 80)
    await noSideways()
  },
}

/** Its payment date being changed (by staff, just then). Left open. */
export const DateChanging: Story = {
  name: 'Refused: payment date being changed',
  ...page(),
  beforeEach: quoteRefuses(done(MEMBERSHIP_DATE_CHANGING)),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getByRole('status')).toHaveTextContent('Your payment date is being changed just now. Please try again in a few minutes.')
    await expect(buttonsOf(popup)).toEqual(['Keep membership'])
  },
}

/** The last change still being confirmed with Stripe (W40's step open). Left open. */
export const StillSending: Story = {
  name: 'Refused: the last change still being confirmed',
  ...page(),
  beforeEach: quoteRefuses(done(MEMBERSHIP_STILL_SENDING)),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getByRole('status')).toHaveTextContent('We’re still confirming your last change with our payment provider. Please try again in 15 minutes.')
    await expect(buttonsOf(popup)).toEqual(['Keep membership'])
  },
}

/**
 * Already set to end (cancelled meanwhile, in another window or by staff): the Worker's words; the page, read again,
 * shows the card set to end with Keep my membership. Keep membership closes the popup and, the button that opened it
 * gone, the card's title takes the focus.
 */
export const AlreadyEnding: Story = {
  name: 'Refused: already set to end',
  ...page(),
  beforeEach: quoteRefuses(done(MEMBERSHIP_ALREADY_ENDING), SET_TO_END),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getByRole('status')).toHaveTextContent('Your membership is already set to end.')
    await waitFor(() => expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Keep my membership']))
    await userEvent.click(within(popup).getByRole('button', { name: 'Keep membership' }))
    await waitFor(() => expect(document.activeElement).toBe(titleOf(canvasElement)))
  },
}

/** Not active (paused, or its payment failed meanwhile): the Worker's words, to get in touch. Left open. */
export const NotActive: Story = {
  name: 'Refused: not active',
  ...page(),
  beforeEach: quoteRefuses(done(MEMBERSHIP_NOT_ACTIVE)),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getByRole('status')).toHaveTextContent('We can’t change your membership online right now. Please get in touch and we’ll help.')
  },
}

/** No renewal date the Worker can end it at (a membership set up by hand): the Worker's words. Left open. */
export const NoRenewalDate: Story = {
  name: 'Refused: no renewal date',
  ...page(),
  beforeEach: quoteRefuses(done(MEMBERSHIP_NO_RENEWAL_DATE)),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getByRole('status')).toHaveTextContent('We can’t cancel your membership online. Please get in touch and we’ll help.')
  },
}

/**
 * Switched off (`customer_memberships` or staff's `membership_changes`, until the lead turns it on): the quote's route
 * refuses as the presses do, in the Worker's words. Left open: what a customer sees from the push until the kind is on.
 */
export const SwitchedOff: Story = {
  name: 'Refused: switched off',
  ...page(),
  beforeEach: quoteRefuses(MEMBERSHIPS_OFF),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getByRole('status')).toHaveTextContent('Sorry, we can’t make this change online right now. Please try again later.')
    await expect(buttonsOf(popup)).toEqual(['Keep membership'])
  },
}

/** Not found (not the customer's: R1): the Worker's words. Left open. */
export const NotFound: Story = {
  name: 'Refused: not found',
  ...page(),
  beforeEach: quoteRefuses(MEMBERSHIP_NOT_FOUND),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(popup).getByRole('status')).toHaveTextContent('We couldn’t find that membership.')
  },
}

/**
 * The cancel refused by Stripe (nothing changed): the Worker's words in the question's place, with Keep membership
 * alone, and the page reads the membership again. Left open.
 */
export const StripeRefused: Story = {
  name: 'Refused: the payment provider said no',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue(done(MEMBERSHIP_QUOTE))
    CANCEL_CALL.mockResolvedValue(MEMBERSHIP_CANCEL_STRIPE_REFUSED)
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await waitFor(() => expect(stepOf(popup)).toBe('refused'))
    await expect(within(popup).getByRole('status')).toHaveTextContent('We couldn’t cancel your membership just now, so nothing has changed. Please try again, or get in touch and we’ll help.')
    await expect(buttonsOf(popup)).toEqual(['Keep membership'])
    await waitFor(() => expect(READ).toHaveBeenCalledTimes(2))
    await expect(document.activeElement).toBe(within(popup).getByRole('button', { name: 'Close' }))
  },
}

export const StripeRefusedMobile: Story = {
  name: 'Refused: the payment provider said no, on a phone',
  ...page('mobile'),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue(done(MEMBERSHIP_QUOTE))
    CANCEL_CALL.mockResolvedValue(MEMBERSHIP_CANCEL_STRIPE_REFUSED)
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await waitFor(() => expect(stepOf(popup)).toBe('refused'))
    await risen(popup, 80)
    await noSideways()
  },
}

/**
 * The day or the payments changed since they were shown (R7: staff moved its payment date to the 15th meanwhile): the
 * Worker refuses the cancel and its words say so, over the new figures. W92fg-fixes (the W92g report's noticed 10): the
 * figures are the refusal's own (`details.quote`), so the quote isn't asked again. Pressed again, the cancel goes with
 * the new day and a key of its own (the refused press's was let go), and goes through.
 */
export const FiguresChanged: Story = {
  name: 'The figures changed',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue(done(MEMBERSHIP_QUOTE))
    CANCEL_CALL.mockResolvedValueOnce(MEMBERSHIP_FIGURES_CHANGED).mockImplementation(async () => {
      now.memberships = { memberships: [{ ...CANCELLING, membershipId: ACTIVE.membershipId, endsOn: '2026-11-15' }] }
      return done({ ...MEMBERSHIP_CANCELLED, endsOn: '2026-11-15' })
    })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const inside = within(popup)
    await userEvent.click(inside.getByRole('button', { name: 'Cancel membership' }))
    await expect(await inside.findByRole('alert')).toHaveTextContent('Your membership’s details have changed since you opened this. Please check them and confirm again.')
    await waitFor(() => expect(partOf(popup, 'question')).toHaveTextContent('Your membership will end on 15 November 2026, at the end of your current month.'))
    await expect(rowsOf(partOf(popup, 'summary'))[0]).toEqual(['Membership ends', '15 November 2026'])
    await expect(QUOTE_CALL).toHaveBeenCalledTimes(1)
    await expect(stepOf(popup)).toBe('quote')

    await userEvent.click(inside.getByRole('button', { name: 'Cancel membership' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership cancelled. It ends on 15 November 2026')
    const [first, second] = CANCEL_CALL.mock.calls as [Parameters<AccountWrites['membershipCancel']>, Parameters<AccountWrites['membershipCancel']>]
    await expect([first[3], second[3]]).toEqual([
      { endsOn: '2026-11-12', paymentsLeft: [] },
      { endsOn: '2026-11-15', paymentsLeft: [] },
    ])
    await expect(second[1]).not.toBe(first[1])
  },
}

/**
 * W92fg-fixes (the W92g report's noticed 10), not drawn: the refusal gives no figures (the Worker couldn't read them
 * again), so the popup asks for the quote again, over the words, as before.
 */
export const FiguresChangedAskedAgain: Story = {
  name: 'The figures changed, none given: asked again (not drawn)',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValueOnce(done(MEMBERSHIP_QUOTE)).mockResolvedValue(done({ ...MEMBERSHIP_QUOTE, endsOn: '2026-11-15' }))
    CANCEL_CALL.mockResolvedValue(MEMBERSHIP_FIGURES_CHANGED_BARE)
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await expect(await within(popup).findByRole('alert')).toHaveTextContent(MEMBERSHIP_FIGURES_CHANGED_BARE.message)
    await waitFor(() => expect(partOf(popup, 'question')).toHaveTextContent('Your membership will end on 15 November 2026, at the end of your current month.'))
    await expect(QUOTE_CALL).toHaveBeenCalledTimes(2)
    await expect(stepOf(popup)).toBe('quote')
  },
}

/** Not drawn: the figures changed, left with the words over the new figures (the a11y check and the picture). */
export const FiguresChangedShown: Story = {
  name: 'The figures changed, shown (not drawn)',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue(done(MEMBERSHIP_QUOTE))
    CANCEL_CALL.mockResolvedValue(MEMBERSHIP_FIGURES_CHANGED)
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await expect(await within(popup).findByRole('alert')).toHaveTextContent(MEMBERSHIP_FIGURES_CHANGED.message)
    await waitFor(() => expect(stepOf(popup)).toBe('quote'))
    await expect(partsOf(popup).map((part) => part.getAttribute('data-membership-cancel'))).toEqual([null, 'question', 'changed', 'summary', 'note', 'buttons'])
  },
}

/**
 * Not drawn: the cancel got no answer. The words say so; pressed again, it goes with the same key, so the Worker answers
 * what it did with the first (never a second cancel).
 */
export const NoAnswer: Story = {
  name: 'The cancel got no answer (not drawn)',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue(done(MEMBERSHIP_QUOTE))
    CANCEL_CALL.mockResolvedValueOnce({ kind: 'no_answer' }).mockImplementation(async () => {
      now.memberships = SET_TO_END
      return done(MEMBERSHIP_CANCELLED)
    })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const inside = within(popup)
    const confirm = inside.getByRole('button', { name: 'Cancel membership' })
    await userEvent.click(confirm)
    await expect(await inside.findByRole('alert')).toHaveTextContent('We couldn’t confirm the cancel just now. Please try again.')
    await expect(stepOf(popup)).toBe('quote')
    await expect(document.activeElement).toBe(confirm)
    await userEvent.click(confirm)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership cancelled. It ends on 12 November 2026')
    const [first, second] = CANCEL_CALL.mock.calls as [Parameters<AccountWrites['membershipCancel']>, Parameters<AccountWrites['membershipCancel']>]
    await expect(second[1]).toBe(first[1])
  },
}

/**
 * Not drawn (W92fg-fixes, the W92fg review's S1): the cancel was rolled back by the database, nothing changed. The
 * Worker's words under the buttons, the figures and Cancel membership kept; pressed again, it goes with a new key (the
 * refusal let the first go), and goes through.
 */
export const TryAgain: Story = {
  name: 'The cancel rolled back, nothing changed (not drawn)',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue(done(MEMBERSHIP_QUOTE))
    CANCEL_CALL.mockResolvedValueOnce(MEMBERSHIP_TRY_AGAIN).mockImplementation(async () => {
      now.memberships = SET_TO_END
      return done(MEMBERSHIP_CANCELLED)
    })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const inside = within(popup)
    const confirm = inside.getByRole('button', { name: 'Cancel membership' })
    await userEvent.click(confirm)
    await expect(await inside.findByRole('alert')).toHaveTextContent('Nothing has changed. Please try again.')
    await expect(stepOf(popup)).toBe('quote')
    await expect(buttonsOf(popup)).toEqual(['Cancel membership', 'Keep membership'])
    await expect(partsOf(popup).map((part) => part.getAttribute('data-membership-cancel'))).toEqual([null, 'question', 'summary', 'note', 'no-answer', 'buttons'])
    await userEvent.click(confirm)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership cancelled. It ends on 12 November 2026')
    const [first, second] = CANCEL_CALL.mock.calls as [Parameters<AccountWrites['membershipCancel']>, Parameters<AccountWrites['membershipCancel']>]
    await expect(second[1]).not.toBe(first[1])
  },
}

/** Not drawn: the cancel got no answer, left with its words up (the a11y check and the picture). */
export const NoAnswerShown: Story = {
  name: 'The cancel got no answer, shown (not drawn)',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue(done(MEMBERSHIP_QUOTE))
    CANCEL_CALL.mockResolvedValue({ kind: 'no_answer' })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel membership' }))
    await expect(await within(popup).findByRole('alert')).toHaveTextContent('We couldn’t confirm the cancel just now. Please try again.')
    await expect(partsOf(popup).map((part) => part.getAttribute('data-membership-cancel'))).toEqual([null, 'question', 'summary', 'note', 'no-answer', 'buttons'])
  },
}

/** Not drawn: the quote couldn't be read. The words say so, with Try again; Try again asks again, and the figures come. */
export const QuoteFault: Story = {
  name: 'The quote got no answer (not drawn)',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValueOnce({ kind: 'no_answer' }).mockResolvedValue(done(MEMBERSHIP_QUOTE))
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const inside = within(popup)
    await expect(stepOf(popup)).toBe('fault')
    await expect(inside.getByRole('status')).toHaveTextContent('We couldn’t check your membership just now. Please try again.')
    await expect(buttonsOf(popup)).toEqual(['Try again', 'Keep membership'])
    await userEvent.click(inside.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(stepOf(popup)).toBe('quote'))
    await expect(QUOTE_CALL).toHaveBeenCalledTimes(2)
    await expect(buttonsOf(popup)).toEqual(['Cancel membership', 'Keep membership'])
    await expect(document.activeElement).toBe(inside.getByRole('button', { name: 'Close' }))
  },
}

/** Not drawn: the quote couldn't be read, left with its words up (the a11y check and the picture). */
export const QuoteFaultShown: Story = {
  name: 'The quote got no answer, shown (not drawn)',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_ACTIVE)
    QUOTE_CALL.mockResolvedValue({ kind: 'no_answer' })
  },
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(stepOf(popup)).toBe('fault')
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2 (M-a11y 1): a refusal, or a quote that couldn't be read, is read out by a screen reader

/** A quote the story answers when it is ready (to see the popup while its quote is being read). */
const quoteHeld = (answer: AccountWrite<CustomerMembershipCancelQuote>) => () => {
  freshWorker(ONE_ACTIVE)
  QUOTE_CALL.mockImplementation(
    () =>
      new Promise((resolve) => {
        held.answer = () => resolve(answer)
      })
  )
}

/** Presses the card's Cancel membership and gives the popup while its quote is still being read (the story holds it). */
async function openedAsking(canvasElement: HTMLElement): Promise<HTMLElement> {
  await userEvent.click(await cardButton(canvasElement, 'Cancel membership'))
  const popup = popupOf(canvasElement)
  await waitFor(() => expect(QUOTE_CALL).toHaveBeenCalledTimes(1))
  await expect(stepOf(popup)).toBe('asking')
  return popup
}

/**
 * W92z2 (M-a11y 1): a refusal is read out. The popup's status element is there from its opening, drawn and empty while
 * the quote is read, so a screen reader already knows it when the Worker's words are put into it (made together with
 * its words, as it was, it was often skipped). Empty, it takes no room.
 */
export const RefusedReadOut: Story = {
  name: 'Refused: read out (its status is there before its words)',
  ...page(),
  beforeEach: quoteHeld(done(MEMBERSHIP_RENEWS_TODAY)),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement)
    const status = within(popup).getByRole('status')
    await expect([status.textContent, heardNow(status), box(status).height]).toEqual(['', true, 0])
    held.answer()
    await waitFor(() => expect(status).toHaveTextContent(MEMBERSHIP_RENEWS_TODAY.blocked?.message ?? ''))
    // The element that was there, and the popup's only one: the words were put into it.
    await expect([stepOf(popup), status.getAttribute('data-membership-cancel'), within(popup).getAllByRole('status')]).toEqual(['refused', 'refused', [status]])
  },
}

/** W92z2 (M-a11y 1): the same for a quote that couldn't be read: its words arrive in the status that was there. */
export const QuoteFaultReadOut: Story = {
  name: 'The quote got no answer: read out (not drawn)',
  ...page(),
  beforeEach: quoteHeld({ kind: 'no_answer' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement)
    const status = within(popup).getByRole('status')
    await expect([status.textContent, heardNow(status), box(status).height]).toEqual(['', true, 0])
    held.answer()
    await waitFor(() => expect(status).toHaveTextContent('We couldn’t check your membership just now. Please try again.'))
    await expect([stepOf(popup), status.getAttribute('data-membership-cancel'), within(popup).getAllByRole('status')]).toEqual(['fault', 'fault', [status]])
    // Try again asks again: the status empties (still there, still heard).
    await userEvent.click(within(popup).getByRole('button', { name: 'Try again' }))
    await expect([status.textContent, heardNow(status)]).toEqual(['', true])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Keep my membership (the cancelling card, 1170:11890; not drawn: no popup for it, the toasts)

/**
 * The cancelling card (1170:11890) as built: Update card (••••1234) (W92h) and Keep my membership beside it, both
 * Type=secondary, 8 apart, 32 under the summary.
 */
export const CancellingCard: Story = {
  name: 'The cancelling card, Keep my membership',
  ...page(),
  beforeEach: keepGoesThrough(),
  play: async ({ canvasElement }) => {
    const keep = await cardButton(canvasElement, 'Keep my membership')
    await expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Keep my membership'])
    await expect(tagOf(canvasElement)).toBe('Ends 12 November')
    const card = cardOf(canvasElement)
    const parts = [...card.children] as HTMLElement[]
    await expect(gap(parts.at(-2) as HTMLElement, parts.at(-1) as HTMLElement)).toBe(32)
    await expect(Math.round(box(keep).height)).toBe(33)
    const update = within(card).getByRole('button', { name: 'Update card ending 1234' })
    await expect([Math.round(box(keep).left - box(update).right), Math.round(box(update).top)]).toEqual([8, Math.round(box(keep).top)])
    await expect(KEEP_CALL).not.toHaveBeenCalled()
  },
}

export const CancellingCardMobile: Story = {
  name: 'The cancelling card, Keep my membership, on a phone',
  ...page('mobile'),
  beforeEach: keepGoesThrough(),
  play: async ({ canvasElement }) => {
    await cardButton(canvasElement, 'Keep my membership')
    await expect(Math.round(box(cardOf(canvasElement)).width)).toBe(358)
    await noSideways()
  },
}

/**
 * Keep my membership pressed: sent at once with its press key (no popup: the lead's call). While it is on its way its
 * button shows the loading ring and keeps the focus, and a screen reader hears it. Gone through: the toast "Membership
 * kept" (not drawn), and the page, read again, shows the card running again with Cancel membership; the card's title
 * has the focus (Keep my membership, which had it, has gone).
 */
export const Kept: Story = {
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_CANCELLING)
    KEEP_CALL.mockImplementation(
      () =>
        new Promise<AccountWrite<CustomerMembershipKeepOutput>>((resolve) => {
          held.answer = () => {
            now.memberships = RUNNING_AGAIN
            resolve(done(MEMBERSHIP_KEPT))
          }
        })
    )
  },
  play: async ({ canvasElement }) => {
    const keep = await cardButton(canvasElement, 'Keep my membership')
    await userEvent.click(keep)
    await waitFor(() => expect(KEEP_CALL).toHaveBeenCalledTimes(1))
    const [login, key, membershipId] = KEEP_CALL.mock.calls[0] as Parameters<AccountWrites['membershipKeep']>
    await expect([login, membershipId]).toEqual(['story-login', 'membership-cancelling'])
    await expect(key.length).toBeGreaterThanOrEqual(16)
    await expect(keep).toHaveAttribute('aria-busy', 'true')
    await expect(document.activeElement).toBe(keep)
    await expect([...cardOf(canvasElement).querySelectorAll('[data-busy-note]')].map((busy) => busy.textContent)).toEqual(['Keeping your membership'])

    held.answer()
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership kept')
    await toastAt(canvasElement, 'success', 'desktop')
    await waitFor(() => expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Cancel membership']))
    await expect(tagOf(canvasElement)).toBe('Active')
    await expect(READ).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(document.activeElement).toBe(titleOf(canvasElement)))
  },
}

export const KeptMobile: Story = {
  name: 'Kept, on a phone',
  ...page('mobile'),
  beforeEach: keepGoesThrough(),
  play: async ({ canvasElement }) => {
    await userEvent.click(await cardButton(canvasElement, 'Keep my membership'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership kept')
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Cancel membership']))
    await noSideways()
  },
}

/** Not drawn: Stripe's answer wasn't clear: "Membership kept", then the Worker's words. Left with the toast up. */
export const KeptConfirming: Story = {
  name: 'Kept, Stripe’s answer not clear (not drawn)',
  ...page(),
  beforeEach: keepGoesThrough(MEMBERSHIP_KEPT_CONFIRMING),
  play: async ({ canvasElement }) => {
    await userEvent.click(await cardButton(canvasElement, 'Keep my membership'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership kept. We’re confirming this with our payment provider.')
    await toastAt(canvasElement, 'success', 'desktop')
  },
}

/**
 * Refused by Stripe (it stays set to end): the Worker's words in the toast (an error), and the page reads the membership
 * again; Keep my membership is still there, with a new key for the next press (the refused one's was let go).
 */
export const KeepRefused: Story = {
  name: 'Keep refused: the payment provider said no',
  ...page(),
  beforeEach: keepRefused(MEMBERSHIP_KEEP_STRIPE_REFUSED),
  play: async ({ canvasElement }) => {
    const keep = await cardButton(canvasElement, 'Keep my membership')
    await userEvent.click(keep)
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('We couldn’t keep your membership just now, so it’s still set to end. Please try again, or get in touch and we’ll help.')
    await toastAt(canvasElement, 'error', 'desktop')
    await waitFor(() => expect(READ).toHaveBeenCalledTimes(2))
    await expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Keep my membership'])
    await userEvent.click(await cardButton(canvasElement, 'Keep my membership'))
    await waitFor(() => expect(KEEP_CALL).toHaveBeenCalledTimes(2))
    const [first, second] = KEEP_CALL.mock.calls as [Parameters<AccountWrites['membershipKeep']>, Parameters<AccountWrites['membershipKeep']>]
    await expect(second[1]).not.toBe(first[1])
  },
}

export const KeepRefusedMobile: Story = {
  name: 'Keep refused: the payment provider said no, on a phone',
  ...page('mobile'),
  beforeEach: keepRefused(MEMBERSHIP_KEEP_STRIPE_REFUSED),
  play: async ({ canvasElement }) => {
    await userEvent.click(await cardButton(canvasElement, 'Keep my membership'))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent(MEMBERSHIP_KEEP_STRIPE_REFUSED.message)
    await toastAt(canvasElement, 'error', 'mobile')
    await noSideways()
  },
}

/** The last change still being confirmed with Stripe: the Worker's words. Left with the toast up. */
export const KeepStillSending: Story = {
  name: 'Keep refused: the last change still being confirmed',
  ...page(),
  beforeEach: keepRefused(MEMBERSHIP_KEEP_STILL_SENDING),
  play: async ({ canvasElement }) => {
    await userEvent.click(await cardButton(canvasElement, 'Keep my membership'))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('We’re still confirming your last change with our payment provider. Please try again in 15 minutes.')
  },
}

/**
 * Nothing to keep (kept meanwhile, in another window or by staff): the Worker's words; read again, the card is running,
 * with Cancel membership; the card's title takes the focus.
 */
export const NothingToKeep: Story = {
  name: 'Keep refused: nothing to keep',
  ...page(),
  beforeEach: keepRefused(MEMBERSHIP_NOTHING_TO_KEEP, RUNNING_AGAIN),
  play: async ({ canvasElement }) => {
    await userEvent.click(await cardButton(canvasElement, 'Keep my membership'))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('Your membership isn’t set to end, so there’s nothing to keep.')
    await waitFor(() => expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Cancel membership']))
    await waitFor(() => expect(document.activeElement).toBe(titleOf(canvasElement)))
  },
}

/** Switched off: the Worker's words. Left with the toast up. */
export const KeepSwitchedOff: Story = {
  name: 'Keep refused: switched off',
  ...page(),
  beforeEach: keepRefused(MEMBERSHIPS_OFF),
  play: async ({ canvasElement }) => {
    await userEvent.click(await cardButton(canvasElement, 'Keep my membership'))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('Sorry, we can’t make this change online right now. Please try again later.')
    await expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Keep my membership'])
  },
}

/**
 * Not drawn: Keep got no answer. The page's own words in the toast; pressed again, it goes with the same key, so the
 * Worker answers what it did with the first.
 */
export const KeepNoAnswer: Story = {
  name: 'Keep got no answer (not drawn)',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_CANCELLING)
    KEEP_CALL.mockResolvedValueOnce({ kind: 'no_answer' }).mockImplementation(async () => {
      now.memberships = RUNNING_AGAIN
      return done(MEMBERSHIP_KEPT)
    })
  },
  play: async ({ canvasElement }) => {
    const keep = await cardButton(canvasElement, 'Keep my membership')
    await userEvent.click(keep)
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('We couldn’t confirm keeping your membership just now. Please try again.')
    await expect(READ).toHaveBeenCalledTimes(1)
    await userEvent.click(keep)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership kept')
    const [first, second] = KEEP_CALL.mock.calls as [Parameters<AccountWrites['membershipKeep']>, Parameters<AccountWrites['membershipKeep']>]
    await expect(second[1]).toBe(first[1])
    await waitFor(() => expect(pressesOf(canvasElement)).toEqual(['Update card (••••1234)', 'Cancel membership']))
  },
}

/** Not drawn: Keep got no answer, left with its words up (the a11y check and the picture). */
export const KeepNoAnswerShown: Story = {
  name: 'Keep got no answer, shown (not drawn)',
  ...page(),
  beforeEach: () => {
    freshWorker(ONE_CANCELLING)
    KEEP_CALL.mockResolvedValue({ kind: 'no_answer' })
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(await cardButton(canvasElement, 'Keep my membership'))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('We couldn’t confirm keeping your membership just now. Please try again.')
  },
}

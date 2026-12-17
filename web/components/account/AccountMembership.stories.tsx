import { fontOf, saidName } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, waitFor, within } from 'storybook/test'

import { fakeStripe } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerMembershipsOutput } from '@/contracts/customer-account'
import type { AccountRead } from '@/lib/account/api'

import { AccountMembership } from './AccountMembership'
import { AccountShell } from './AccountShell'
import { answered } from './sample-bookings'
import { NO_PAYMENTS } from './sample-membership-payments'
import { ACTIVE, BONUS_CREDITS, EVERY_STATE, FROM_WIX, NO_MEMBERSHIPS, NOT_DRAWN, ONE_ENDED, ONE_HERD, PAYMENT_FAILED, TWO_ENDED, TWO_RUNNING } from './sample-memberships'
import { NO_WRITES } from './sample-writes'

// W92c: the account's Membership (Figma 02 Designs - Stage 1, Light: 1062:7645, on a phone 1090:16369; Ended
// 1185:24289, on a phone 1185:24428) and MembershipCard's seven states (04 Components 1104:19510), inside the account's
// layout, with Figma's samples (components/account/sample-memberships.ts) and what Figma doesn't draw. Money as the site
// writes it (WQ123): "£45" for Figma's "£45.00". W92g built Cancel membership and Keep my membership (their presses:
// AccountMembershipCancel.stories.tsx); W92h built Update card (its popup: AccountCard.stories.tsx). Nothing is pressed
// here.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'events', 'orders', 'membership', 'passes', 'store_credit', 'details', 'preferences'] } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
/** Where Rejoin goes: the Membership cards on the page that holds them (lib/memberships/pages.ts). */
const REJOIN = '/memberships-and-passes#memberships'
/** W92h: Stripe is never asked for here (the card popup is drawn shut, and asks for nothing until it is opened). */
const NO_STRIPE = fakeStripe()

const meta = {
  title: 'Account/Membership',
  component: AccountShell,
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

const shown = (children: ReactNode, device: 'desktop' | 'mobile' | 'w320' = 'desktop') => ({
  args: { children },
  globals: { viewport: { value: device, isRotated: false } },
})

// W92g, W92h: nothing here presses Cancel membership, Keep my membership or Update card; their presses answer nothing
// (NO_WRITES), and the card popup's Stripe is a fake. W94a: no payments, so the page is as drawn (the payments' own
// stories: MembershipPayments.stories.tsx).
const page = (answer: CustomerMembershipsOutput, rejoinAddress: string | null = REJOIN) => (
  <AccountMembership token={TOKEN} rejoinAddress={rejoinAddress} ask={answered(answer)} askPayments={answered(NO_PAYMENTS)} writes={NO_WRITES} cardSeam={NO_STRIPE} />
)

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const cards = (canvasElement: HTMLElement): HTMLElement[] => [...canvasElement.querySelectorAll<HTMLElement>('[data-membership-card]')]
const tags = (card: HTMLElement): string[] => [...card.querySelectorAll('[data-status-tag]')].map((tag) => tag.textContent ?? '')
const rowsOf = (list: Element): string[][] => [...list.querySelectorAll('[data-detail-row]')].map((row) => [...row.querySelectorAll('span')].filter((part) => part.children.length === 0).map((part) => part.textContent ?? ''))

/** A card's parts (its header, a failed payment's note, the credits, the summary, the presses): 16 to the edge, 32 apart. */
const cardSpacing = (card: HTMLElement): number[] => {
  const parts = [...card.children] as HTMLElement[]
  return [
    Math.round(box(parts[0] as HTMLElement).top - box(card).top),
    ...parts.slice(1).map((part, index) => gap(parts[index] as HTMLElement, part)),
    Math.round(box(card).bottom - box(parts[parts.length - 1] as HTMLElement).bottom),
  ]
}

/** The gaps inside a part (a column): 16 between Session credits' titles and lists, 8 between a list's rows. */
const inside = (part: Element): number[] => {
  const children = [...part.children] as HTMLElement[]
  return children.slice(1).map((child, index) => gap(children[index] as HTMLElement, child))
}

/** Waits for the answer to be drawn (the heading is there while it is read), and the font. */
const drawn = async (canvasElement: HTMLElement) => {
  await waitFor(() => expect(cards(canvasElement).length).toBeGreaterThan(0))
  await fontIn(canvasElement.querySelector('[data-membership-card] h2') as HTMLElement)
}

// ---------------------------------------------------------------------------------------------------------------------
// As drawn

/**
 * Membership (1062:7645): "Your membership", 16 on the Herd member's card (Herd Member=yes, Status=active): its title
 * and "Active", 16 on "Credits reset on 12 November 2026"; 32 on Session credits (two periods, each titled with its days:
 * the Herd card's layout); 32 on Add-on credits, "1 of 1 left", 16 on "Available to spend in your next booking"; 32 on
 * the summary; 32 on Update card (••••1234) (W92h) and Cancel membership (W92g), both Type=secondary.
 */
export const Membership: Story = {
  ...shown(page(ONE_HERD)),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Your membership' })
    await drawn(canvasElement)
    const [card] = cards(canvasElement) as [HTMLElement]
    await expect(gap(heading, card)).toBe(16)
    await expect(cardSpacing(card)).toEqual([16, 32, 32, 32, 32, 16])
    const [header, credits, addOns, summary] = [...card.children] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect(inside(header)).toEqual([16])
    await expect(inside(credits)).toEqual([16, 16, 16, 16])
    await expect(inside(addOns)).toEqual([16])
    await expect(inside(summary)).toEqual([8, 8, 8])
    await expect(tags(card)).toEqual(['Active', '2 of 4 left', '3 of 4 left', '1 of 1 left'])
    await expect(within(card).getByRole('heading', { level: 2, name: 'Core - 4 Sessions - Monthly' })).toBeVisible()
    await expect(within(credits).getAllByRole('heading', { level: 4 }).map((title) => title.textContent)).toEqual(['12 Oct - 12 Nov', '12 Nov - 12 Dec'])
    await expect(rowsOf(credits)).toEqual([
      ['Used 29 October', 'Contrast Therapy'],
      ['Used 20 October', 'Contrast Therapy'],
      ['Used 22 November', 'Contrast Therapy'],
    ])
    await expect(rowsOf(summary)).toEqual([
      ['Next payment', '£45 on 12 November 2026'],
      ['Minimum term', '2 months'],
      ['Herd status', 'Joined the Herd 12 March 2026'],
      ['Member since', '12 September 2025'],
    ])
    await expect(within(card).getByText('Credits reset on 12 November 2026')).toBeVisible()
    await expect(within(card).getByText('Available to spend in your next booking')).toBeVisible()
    // The title's tag 16 from the card's right edge, as every tag.
    const tag = card.querySelector('[data-status-tag] > span') as HTMLElement
    await expect(Math.round(box(card).right - box(tag).right)).toBe(16)
    await expect(within(card).getAllByRole('button').map((button) => button.textContent)).toEqual(['Update card (••••1234)', 'Cancel membership'])
    await expect(Math.round(box(within(card).getByRole('button', { name: 'Cancel membership' })).height)).toBe(33)
    // W92h: the card popup is drawn shut, with nothing in it yet, and nothing of Stripe's asked for.
    const popup = canvasElement.querySelector('[data-card-popup="popup"]') as HTMLElement
    await expect(getComputedStyle(popup).visibility).toBe('hidden')
    await expect(popup.querySelector('[data-card-popup="methods"]')).toBeNull()
    await expect(NO_STRIPE.made).toEqual({ apple_pay: 0, google_pay: 0 })
    await expect(within(card).queryAllByRole('link')).toEqual([])
    // Membership is the menu's choice.
    await expect(canvas.getByRole('link', { name: 'Membership' })).toHaveAttribute('aria-current', 'page')
  },
}

/** On a phone (1090:16369): the card at 358; each row keeps its two ends on one line. */
export const MembershipMobile: Story = {
  name: 'Membership, on a phone',
  ...shown(page(ONE_HERD), 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const [card] = cards(canvasElement) as [HTMLElement]
    await expect(Math.round(box(card).width)).toBe(358)
    await expect(cardSpacing(card)).toEqual([16, 32, 32, 32, 32, 16])
    for (const row of card.querySelectorAll('[data-detail-row]')) {
      const [label, value] = [...row.querySelectorAll('span')].filter((part) => part.children.length === 0) as [HTMLElement, HTMLElement]
      await expect(Math.round(box(value).top)).toBe(Math.round(box(label).top))
      await expect(Math.round(box(row).height)).toBe(Math.round(box(label).height))
    }
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * The card's presses as drawn (W92h: Update card built): Update card (••••1234) and Cancel membership, secondary, 8
 * apart, 32 under the summary.
 */
export const MembershipAsDrawn: Story = {
  name: 'Membership, the presses as drawn',
  ...shown(page(ONE_HERD)),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const [card] = cards(canvasElement) as [HTMLElement]
    await expect(cardSpacing(card)).toEqual([16, 32, 32, 32, 32, 16])
    const update = within(card).getByRole('button', { name: 'Update card ending 1234' })
    const cancel = within(card).getByRole('button', { name: 'Cancel membership' })
    await expect(Math.round(box(cancel).left - box(update).right)).toBe(8)
    await expect(Math.round(box(update).top)).toBe(Math.round(box(cancel).top))
    await expect(Math.round(box(update).height)).toBe(33)
    await expect(getComputedStyle(update).backgroundColor).toBe(getComputedStyle(cancel).backgroundColor)
  },
}

/** On a phone: the presses don't fit side by side; Cancel membership goes under Update card, 8 apart (1090:16369). */
export const MembershipAsDrawnMobile: Story = {
  name: 'Membership, the presses as drawn, on a phone',
  ...shown(page(ONE_HERD), 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const [card] = cards(canvasElement) as [HTMLElement]
    const update = within(card).getByRole('button', { name: 'Update card ending 1234' })
    const cancel = within(card).getByRole('button', { name: 'Cancel membership' })
    await expect(gap(update, cancel)).toBe(8)
    await expect(Math.round(box(cancel).left)).toBe(Math.round(box(update).left))
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * MembershipCard's seven states (1104:19510), one under another, 8 apart (not drawn: more than one, "Your
 * memberships"): Herd=no active; Herd=yes active; payment failed, Herd=no and yes; cancelling, Herd=no and yes; ended.
 * What the Worker's rules change from Figma's samples is in sample-memberships.ts.
 */
export const EveryState: Story = {
  name: 'Every state',
  ...shown(page(EVERY_STATE)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Your memberships' })
    await drawn(canvasElement)
    const all = cards(canvasElement)
    await expect(all.map((card) => card.dataset.membershipCard)).toEqual(['active', 'active', 'payment_failed', 'payment_failed', 'cancelling', 'cancelling', 'ended'])
    await expect(all.map((card) => tags(card)[0])).toEqual(['Active', 'Active', 'Payment failed', 'Payment failed', 'Ends 12 November', 'Ends 12 November', 'Ended'])
    for (const [index, card] of all.slice(1).entries()) await expect(gap((all[index] as HTMLElement).parentElement as HTMLElement, card)).toBe(8)
    await expect(cardSpacing(all[6] as HTMLElement)).toEqual([16, 32, 16])
    await expect(rowsOf(all[6] as HTMLElement)).toEqual([
      ['Membership ended', '12 November 2026'],
      ['Member from', '12 September 2026'],
    ])
    // A running membership is there: no Rejoin.
    await expect(canvas.queryByRole('link', { name: 'Rejoin' })).toBeNull()
    // The presses as built: W92h's Update card on every running card; W92g's Cancel membership on an active card and Keep
    // my membership on a cancelling one, neither while a payment has failed (W40 refuses both: not_active).
    await expect(all.map((card) => [...card.querySelectorAll('[data-membership-actions] button')].map((button) => button.textContent))).toEqual([
      ['Update card (••••1234)', 'Cancel membership'],
      ['Update card (••••1234)', 'Cancel membership'],
      ['Update card (••••1234)'],
      ['Update card (••••1234)'],
      ['Update card (••••1234)', 'Keep my membership'],
      ['Update card (••••1234)', 'Keep my membership'],
      [],
    ])
  },
}

export const EveryStateMobile: Story = {
  name: 'Every state, on a phone',
  ...shown(page(EVERY_STATE), 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await expect(cards(canvasElement)).toHaveLength(7)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * Every state with its presses as drawn: Update card beside Cancel membership; on a failed payment Update card is
 * Type=primary; while cancelling, Keep my membership. An ended card has Rejoin only when nothing is running. W92g: Figma
 * draws Cancel membership on the failed payment's card too, but W40 refuses a cancel while a payment has failed
 * (not_active): not offered (WQ198: hidden, not inert).
 */
export const EveryStateAsDrawn: Story = {
  name: 'Every state, the presses as drawn',
  ...shown(page(EVERY_STATE)),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const presses = cards(canvasElement).map((card) => [...card.querySelectorAll('[data-membership-actions] button')].map((button) => button.textContent))
    await expect(presses).toEqual([
      ['Update card (••••1234)', 'Cancel membership'],
      ['Update card (••••1234)', 'Cancel membership'],
      ['Update card (••••1234)'],
      ['Update card (••••1234)'],
      ['Update card (••••1234)', 'Keep my membership'],
      ['Update card (••••1234)', 'Keep my membership'],
      [],
    ])
    const [active, , failed] = cards(canvasElement) as [HTMLElement, HTMLElement, HTMLElement]
    const look = (card: HTMLElement, name: string) => getComputedStyle(within(card).getByRole('button', { name: saidName(name) })).backgroundColor
    await expect(look(failed, 'Update card (••••1234)')).not.toBe(look(active, 'Update card (••••1234)'))
    await expect(look(active, 'Cancel membership')).toBe(getComputedStyle(within(cards(canvasElement)[4] as HTMLElement).getByRole('button', { name: 'Keep my membership' })).backgroundColor)
  },
}

/**
 * Payment failed (1170:11838), as the Worker answers it (WQ194): "We couldn’t take £45 on 12 November. We’ll try again
 * on 13 November." and, 4 under it, "1 booking needs paying by 18:00 - Saturday 14 November." (W92e2: the moment the
 * booking lapses, with its time, as the Dashboard's item gives it), in Text/Primary (Figma's Text/Error is
 * 4.45:1 on the card, under AA), with the tag State=default (as W92a's "Payment needed"). No credit runs while the
 * renewal is unpaid: no reset day and no Session credits (Figma draws the active card's). W92h: the first line ends
 * "Update your card to keep your membership.", and Update card (••••1234), Type=primary, is 32 under the summary.
 */
export const PaymentFailed: Story = {
  name: 'Payment failed',
  ...shown(page({ memberships: [PAYMENT_FAILED] })),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const [card] = cards(canvasElement) as [HTMLElement]
    const note = card.querySelector('[data-payment-failed-note]') as HTMLElement
    const lines = [...note.children] as [HTMLElement, HTMLElement]
    await expect(lines.map((line) => line.textContent)).toEqual([
      'We couldn’t take £45 on 12 November. We’ll try again on 13 November. Update your card to keep your membership.',
      '1 booking needs paying by 18:00 - Saturday 14 November.',
    ])
    await expect(gap(lines[0], lines[1])).toBe(4)
    await expect(cardSpacing(card)).toEqual([16, 32, 32, 32, 32, 16])
    await expect(within(card).getAllByRole('button').map((button) => button.textContent)).toEqual(['Update card (••••1234)'])
    const title = within(card).getByRole('heading', { level: 2 })
    for (const line of lines) await expect(getComputedStyle(line).color).toBe(getComputedStyle(title).color)
    await expect(card.querySelector('[data-status-tag]')).toHaveAttribute('data-status-tag', 'default')
    await expect(card.querySelector('[data-session-credits]')).toBeNull()
  },
}

/**
 * Ended (1185:24289): the card's title and "Ended", 32 on "Membership ended 12 November 2026" and "Member from 12
 * September 2026", 32 on Rejoin (Button Type=primary), which goes to the Membership cards.
 */
export const Ended: Story = {
  ...shown(page(ONE_ENDED)),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Your membership' })
    await drawn(canvasElement)
    const [card] = cards(canvasElement) as [HTMLElement]
    await expect(gap(heading, card)).toBe(16)
    await expect(cardSpacing(card)).toEqual([16, 32, 32, 16])
    await expect(tags(card)).toEqual(['Ended'])
    await expect(rowsOf(card)).toEqual([
      ['Membership ended', '12 November 2026'],
      ['Member from', '12 September 2026'],
    ])
    const rejoin = within(card).getByRole('link', { name: 'Rejoin' })
    await expect(rejoin).toHaveAttribute('href', REJOIN)
    await expect(Math.round(box(rejoin).height)).toBe(33)
  },
}

/** On a phone (1185:24428). */
export const EndedMobile: Story = {
  name: 'Ended, on a phone',
  ...shown(page(ONE_ENDED), 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const [card] = cards(canvasElement) as [HTMLElement]
    await expect(Math.round(box(card).width)).toBe(358)
    await expect(cardSpacing(card)).toEqual([16, 32, 32, 16])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Not drawn

/**
 * Not drawn: Stripe won't try again; Stripe couldn't be read (nothing said of a try) with two bookings to pay; a cancel
 * inside the minimum term (the payment still to come, then the end); an unlimited yearly plan; a plan with no add-on
 * credits; the Herd set by the club's hand (in it, kept out); a Herd member with one period.
 */
export const NotDrawn: Story = {
  name: 'Not drawn: the other states',
  ...shown(page(NOT_DRAWN)),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const all = cards(canvasElement)
    await expect(all.map((card) => tags(card))).toEqual([
      ['Payment failed', '1 credit'],
      ['Payment failed', '1 credit'],
      ['Ends 12 December', '3 of 4 left', '1 credit'],
      ['Active', 'Unlimited', '3 of 4 left'],
      ['Active', '4 of 4 left'],
      ['Active', '2 of 4 left', '1 of 1 left'],
      ['Active', '2 of 4 left', '1 credit'],
      ['Active', '2 of 4 left', '1 of 1 left'],
    ])
    await expect(within(all[0] as HTMLElement).getByText('We couldn’t take £45 on 12 November. That was our last try, so your membership is about to end. Update your card to keep your membership.')).toBeVisible()
    await expect(within(all[1] as HTMLElement).getByText('2 bookings need paying by 18:00 - Saturday 14 November.')).toBeVisible()
    await expect(rowsOf(all[3] as HTMLElement).slice(-3)).toEqual([
      ['Next payment', '£1,600 on 1 February 2027'],
      ['Herd status', 'Joined the Herd 1 February 2026'],
      ['Member since', '1 February 2026'],
    ])
    await expect(all[4]?.querySelector('[data-add-on-credits]')).toBeNull()
    // W92c2a (the W92c2 review's should-fix 7): the unlimited plan's add-on credits say when they reset, 4px under the
    // note; no other card says it there (a limited plan's day is under its title).
    const reset = within(all[3] as HTMLElement).getByText('Resets on 1 December')
    await expect(reset).toBeVisible()
    await expect(gap(within(all[3] as HTMLElement).getByText('Available to spend in your next booking'), reset)).toBe(4)
    await expect(all.map((card) => card.querySelectorAll('[data-add-on-credits-reset]').length)).toEqual([0, 0, 0, 1, 0, 0, 0, 0])
  },
}

export const NotDrawnMobile: Story = {
  name: 'Not drawn: the other states, on a phone',
  ...shown(page(NOT_DRAWN), 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * W92c2 (WQ201), not drawn: bonus add-on credits the club gave, beside the month's own (which reset with the session
 * credits); the bonus alone; before the Herd. Words for Wayne. On a phone and at 320 the tag still fits.
 */
export const BonusCredits: Story = {
  name: 'Bonus add-on credits (not drawn)',
  ...shown(page(BONUS_CREDITS)),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const all = cards(canvasElement)
    await expect(all.map((card) => tags(card).at(-1))).toEqual(['1 of 1 left + 2 bonus', '0 of 1 left + 2 bonus', '1 bonus credit', '1 credit + 2 bonus'])
    const notes = all.map((card) => card.querySelector('[data-add-on-credits]')?.textContent ?? '')
    await expect(notes.map((words) => words.includes('Available to spend in your next booking'))).toEqual([true, true, true, false])
    await expect(notes[3]).toContain('Unlocked when you join the Herd on the 12 March 2027')
  },
}

export const BonusCreditsNarrow: Story = {
  name: 'Bonus add-on credits, at 320 (not drawn)',
  ...shown(page(BONUS_CREDITS), 'w320'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const card of cards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** Not drawn: two running memberships and an ended one ("Your memberships"; the ended one last, with no Rejoin). */
export const TwoRunning: Story = {
  name: 'Two memberships and an ended one (not drawn)',
  ...shown(page(TWO_RUNNING)),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Your memberships' })
    await drawn(canvasElement)
    await expect(cards(canvasElement).map((card) => within(card).getByRole('heading', { level: 2 }).textContent)).toEqual(['Champion - All-Access - Yearly', 'Foal - Core - Monthly', 'Foal - All-Access - Monthly'])
    await expect(canvas.queryByRole('link', { name: 'Rejoin' })).toBeNull()
  },
}

/** Not drawn: two ended and none running: Rejoin on the latest to end only. */
export const TwoEnded: Story = {
  name: 'Two ended (not drawn)',
  ...shown(page(TWO_ENDED)),
  play: async ({ canvas, canvasElement }) => {
    await drawn(canvasElement)
    const [latest, older] = cards(canvasElement) as [HTMLElement, HTMLElement]
    await expect(within(latest).getByRole('link', { name: 'Rejoin' })).toHaveAttribute('href', REJOIN)
    await expect(within(older).queryByRole('link')).toBeNull()
    await expect(canvas.getAllByRole('link', { name: 'Rejoin' })).toHaveLength(1)
  },
}

/** Not drawn: no page holds the Membership cards (Sanity): no Rejoin, rather than a link to nowhere. */
export const EndedNoPage: Story = {
  name: 'Ended, nowhere to rejoin (not drawn)',
  ...shown(page(ONE_ENDED, null)),
  play: async ({ canvas, canvasElement }) => {
    await drawn(canvasElement)
    await expect(canvas.queryByRole('link', { name: 'Rejoin' })).toBeNull()
    await expect(cardSpacing(cards(canvasElement)[0] as HTMLElement)).toEqual([16, 32, 16])
  },
}

/** WQ228 (W92i2), not drawn: an active membership and one whose payment failed, with no card saved. */
const NO_CARD_SAVED: CustomerMembershipsOutput = { memberships: [{ ...ACTIVE, card: null }, { ...PAYMENT_FAILED, card: null }] }
const pressesOf = (card: HTMLElement): (string | null)[] => [...card.querySelectorAll('[data-membership-actions] button')].map((button) => button.textContent)

/**
 * WQ228 (W92i2), not drawn: no card saved. The card's first button reads "Add card" (there is none to update; it opens
 * Add card: AccountCard.stories.tsx): Type=secondary beside Cancel membership on an active card, Type=primary on a
 * failed payment's, where Update card (••••1234) is when a card is saved. WQ230 (W92i3): the failed payment's note ends
 * "Add a card to keep your membership." there (there is no card to update).
 */
export const NoCardSaved: Story = {
  name: 'No card saved: Add card (not drawn)',
  ...shown(page(NO_CARD_SAVED)),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const [active, failed] = cards(canvasElement) as [HTMLElement, HTMLElement]
    await expect([pressesOf(active), pressesOf(failed)]).toEqual([['Add card', 'Cancel membership'], ['Add card']])
    await expect([...(failed.querySelector('[data-payment-failed-note]') as HTMLElement).children].map((line) => line.textContent)).toEqual([
      'We couldn’t take £45 on 12 November. We’ll try again on 13 November. Add a card to keep your membership.',
      '1 booking needs paying by 18:00 - Saturday 14 November.',
    ])
    await expect(active.querySelector('[data-payment-failed-note]')).toBeNull()
    const look = (card: HTMLElement, name: string) => getComputedStyle(within(card).getByRole('button', { name: saidName(name) })).backgroundColor
    await expect(look(active, 'Add card')).toBe(look(active, 'Cancel membership'))
    await expect(look(failed, 'Add card')).not.toBe(look(active, 'Add card'))
    await expect(Math.round(box(within(active).getByRole('button', { name: 'Add card' })).height)).toBe(33)
  },
}

/** On a phone: the same words, and nothing scrolls sideways. */
export const NoCardSavedMobile: Story = {
  name: 'No card saved, on a phone (not drawn)',
  ...shown(page(NO_CARD_SAVED), 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await expect(cards(canvasElement).map(pressesOf)).toEqual([['Add card', 'Cancel membership'], ['Add card']])
    await expect(within(cards(canvasElement)[1] as HTMLElement).getByText(/Add a card to keep your membership\.$/)).toBeVisible()
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/**
 * W110, not drawn: memberships from Wix with no card here yet. The first asks for one, where a failed payment's note is,
 * and Add card stands out beside Cancel membership; the second's card is being set up; the third's payment day came first, and
 * it has until a day to add one; the fourth's came before anybody was told, so it runs on with its payment due (W110b).
 */
export const FromWix: Story = {
  name: 'From Wix, waiting for a card (not drawn)',
  ...shown(page(FROM_WIX)),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const [waiting, settingUp, due, notTold] = cards(canvasElement) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    const note = (card: HTMLElement) => [...(card.querySelector('[data-payment-failed-note]') as HTMLElement).children].map((line) => line.textContent)
    await expect(note(waiting)).toEqual(['Add a card before 12 November 2026 to keep your membership. We’ll take £45 from it that day, and nothing before.'])
    await expect(note(settingUp)).toEqual(['We’re setting up your card with our payment provider. There’s nothing more you need to do.'])
    await expect(note(due)).toEqual(['We still need a card for your membership. Add one by 14 November 2026 to keep it.', '1 booking needs paying by 18:00 - Saturday 14 November.'])
    await expect(note(notTold)).toEqual(['We still need a card for your membership. Add one to keep it.'])
    await expect(within(notTold).getByText('Payment due')).toBeVisible()
    // W111: "Card needed" where a failed payment's tag is, in the same look; the others run on.
    await expect([waiting, settingUp, due, notTold].map((card) => tags(card)[0])).toEqual(['Active', 'Active', 'Card needed', 'Active'])
    await expect([waiting, settingUp, due, notTold].map(pressesOf)).toEqual([['Add card', 'Cancel membership'], ['Add card', 'Cancel membership'], ['Add card'], ['Add card', 'Cancel membership']])
    const look = (card: HTMLElement, name: string) => getComputedStyle(within(card).getByRole('button', { name: saidName(name) })).backgroundColor
    await expect(look(waiting, 'Add card')).toBe(look(due, 'Add card'))
    await expect(look(waiting, 'Add card')).not.toBe(look(waiting, 'Cancel membership'))
  },
}

/** On a phone: nothing scrolls sideways. */
export const FromWixMobile: Story = {
  name: 'From Wix, waiting for a card, on a phone (not drawn)',
  ...shown(page(FROM_WIX), 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Not drawn: at 320. Nothing scrolls sideways. */
export const Narrow: Story = {
  name: 'Every state, at 320 (not drawn)',
  ...shown(page(EVERY_STATE), 'w320'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
    for (const card of cards(canvasElement)) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** Not drawn: no membership (the section shows only once there is one: W85a's who am I). An EmptyState 16 under. */
export const NoMembership: Story = {
  name: 'No membership (not drawn)',
  ...shown(page(NO_MEMBERSHIPS)),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Your membership' })
    await canvas.findByRole('heading', { level: 2, name: 'No membership' })
    const empty = canvasElement.querySelector('[data-empty-state]') as HTMLElement
    await expect(gap(heading, empty)).toBe(16)
    await expect(within(empty).getByText('Your membership will show here when you join.')).toBeVisible()
    await expect(within(empty).getByRole('link', { name: 'See memberships' })).toHaveAttribute('href', REJOIN)
  },
}

/** Not drawn: being read, and no answer. */
export const Loading: Story = {
  name: 'Being read (not drawn)',
  ...shown(<AccountMembership token={TOKEN} rejoinAddress={REJOIN} ask={() => new Promise<AccountRead<CustomerMembershipsOutput>>(() => undefined)} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Loading your membership')).toBeVisible()
  },
}

export const Fault: Story = {
  name: 'No answer (not drawn)',
  ...shown(<AccountMembership token={TOKEN} rejoinAddress={REJOIN} ask={async () => ({ kind: 'fault' })} />),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t load this just now. Please try again.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible()
  },
}

/**
 * W92z2 (the W92z audit's N-screens 6): Update card's name for a screen reader has no dots ("ending 1234": a screen
 * reader reads out each dot, or nothing at all); the words drawn are unchanged.
 */
export const UpdateCardSaid: Story = {
  name: 'Membership, Update card: said without the dots (W92z2)',
  ...shown(page(ONE_HERD)),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const [card] = cards(canvasElement) as [HTMLElement]
    await expect(within(card).getByRole('button', { name: 'Update card ending 1234' })).toHaveTextContent('Update card (••••1234)')
  },
}

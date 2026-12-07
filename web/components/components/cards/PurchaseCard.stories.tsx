import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor, within } from 'storybook/test'

import { UPCOMING_BOOKING, UPCOMING_EVENT } from '@/components/account/sample-bookings'
import { GUEST_ORDER, MEMBER_ORDER, SAMPLE_PICTURES } from '@/components/checkout/sample-confirmation'
import { ButtonLabel, SecondaryButton, SMALL_SECONDARY_LINK } from '@/components/ui/buttons/Button'
import { bookingCard, eventBookingCard } from '@/lib/account/bookings'
import { confirmationSections, type PurchaseCardView } from '@/lib/confirmation/order'

import { PurchaseCard } from './PurchaseCard'

// W90c: Figma "PurchaseCard" (04 Components > Cards, 1110:10327), Summary=no, each Type under Figma's name, at
// Device=desktop (the confirmation page's 692px) and Device=mobile (a phone's 358px), in Dark as the pages draw it.
// The card answers to its own width, so the two are the same component in a wider and a narrower box.
// W92a: Summary=yes, the account's Bookings and Events lists' (booking 1124:10329 and 1176:16526, event 1125:10326 and
// 1176:16576), in Light as those pages draw it.

const cardsOf = (answer: typeof GUEST_ORDER, signedIn: boolean): PurchaseCardView[] => (answer.order ? confirmationSections(answer.order, signedIn).flatMap((section) => section.cards) : [])
const card = (cards: PurchaseCardView[], type: PurchaseCardView['type']): PurchaseCardView => {
  const found = cards.find((one) => one.type === type)
  if (!found) throw new Error(`no ${type} card in the sample`)
  return found
}
const GUEST = cardsOf(GUEST_ORDER, false)
const MEMBER = cardsOf(MEMBER_ORDER, true)

/** The buttons the confirmation page gives a card. */
const buttons = (view: PurchaseCardView) =>
  view.calendar || view.account ? (
    <>
      {view.calendar ? <SecondaryButton>Add to calendar</SecondaryButton> : null}
      {view.account ? (
        <a href={view.account.href} className={SMALL_SECONDARY_LINK}>
          <ButtonLabel>{view.account.label}</ButtonLabel>
        </a>
      ) : null}
    </>
  ) : null

const WIDTHS = { desktop: 'w-[692px]', mobile: 'w-[358px]' } as const

const meta = {
  title: 'Components/Cards/PurchaseCard',
  component: PurchaseCard,
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof PurchaseCard>

export default meta
type Story = StoryObj<typeof meta>

/** A card in a box of Figma's width for the device, with the buttons the page gives it. */
const drawn = (view: PurchaseCardView, device: keyof typeof WIDTHS, picture: NonNullable<Story['args']>['picture'] = null) => ({
  args: { card: view, actions: buttons(view), picture },
  render: (args: NonNullable<Story['args']>) => (
    <div className={`${WIDTHS[device]} max-w-full`}>
      <PurchaseCard {...args} />
    </div>
  ),
})

const box = (element: Element): DOMRect => element.getBoundingClientRect()

export const MembershipDesktop: Story = {
  name: 'Type=membership, Summary=no, Device=desktop',
  ...drawn(card(MEMBER, 'membership'), 'desktop'),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('heading', { level: 3, name: 'Core - 4 Session Membership' })).toBeVisible()
    await expect(canvas.getByText('Active')).toBeVisible()
    await expect(canvas.getByText('Started 12 November 2026 - 2 months Minimum term')).toBeVisible()
    await expect(canvas.getByText('£45 a month')).toBeVisible()
    await expect(canvas.getByText('Visa •••• 1234')).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Manage Membership' })).toHaveAttribute('href', '/account/membership')
  },
}

export const MembershipMobile: Story = {
  name: 'Type=membership, Summary=no, Device=mobile',
  ...drawn(card(MEMBER, 'membership'), 'mobile'),
}

export const BookingDesktop: Story = {
  name: 'Type=booking, Summary=no, Device=desktop',
  ...drawn(card(MEMBER, 'booking'), 'desktop'),
  play: async ({ canvas, canvasElement }) => {
    const article = canvasElement.querySelector('[data-purchase-card="booking"]') as HTMLElement
    // On Surface/Card, 16px all round, the picture 96 by 120 and the words 16px from it.
    const picture = article.querySelector('[data-purchase-picture]') as HTMLElement
    await expect([Math.round(box(picture).width), Math.round(box(picture).height), Math.round(box(picture).left - box(article).left), Math.round(box(picture).top - box(article).top)]).toEqual([96, 120, 16, 16])
    const title = canvas.getByRole('heading', { level: 3, name: 'Contrast Therapy' })
    await expect(Math.round(box(title).left - box(picture).right)).toBe(16)
    await expect(canvas.getByText('08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people')).toBeVisible()
    // Device=desktop: a line is its name, its note straight after it (8px), and its figure at the card's right edge.
    const row = within(article.querySelector('[data-purchase-row="seat-1"]') as HTMLElement)
    const [name, note, figure] = [row.getByText('Jim Test'), row.getByText('(Waiver sent to jim@gmail.com)'), row.getByText('£15')]
    await expect(Math.round(box(note).top)).toBe(Math.round(box(name).top))
    await expect(Math.round(box(note).left - box(name).right)).toBe(8)
    await expect(Math.round(box(article).right - box(figure).right)).toBe(16)
    // The account holder's place paid with a credit; the add-on, ready on arrival.
    await expect(within(article.querySelector('[data-purchase-row="seat-0"]') as HTMLElement).getByText('1 credit')).toBeVisible()
    await expect(canvas.getByText('One Towel Hire × 1')).toBeVisible()
    await expect(canvas.getByText('(Ready on arrival)')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Add to calendar' })).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'View booking' })).toBeVisible()
  },
}

export const BookingMobile: Story = {
  name: 'Type=booking, Summary=no, Device=mobile',
  ...drawn(card(MEMBER, 'booking'), 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    const article = canvasElement.querySelector('[data-purchase-card="booking"]') as HTMLElement
    // Device=mobile: the picture stays at the left; a line's note goes under its name (8px), its figure top right.
    const picture = article.querySelector('[data-purchase-picture]') as HTMLElement
    await expect([Math.round(box(picture).width), Math.round(box(picture).left - box(article).left)]).toEqual([96, 16])
    const row = within(article.querySelector('[data-purchase-row="seat-1"]') as HTMLElement)
    const [name, note, figure] = [row.getByText('Jim Test'), row.getByText('(Waiver sent to jim@gmail.com)'), row.getByText('£15')]
    await expect(Math.round(box(note).top - box(name).bottom)).toBe(8)
    await expect(Math.round(box(note).left)).toBe(Math.round(box(name).left))
    await expect(Math.round(box(figure).top)).toBe(Math.round(box(name).top))
    // Its buttons wrap one to a line, 8px apart.
    const [calendar, view] = [canvas.getByRole('button', { name: 'Add to calendar' }), canvas.getByRole('link', { name: 'View booking' })]
    await expect(Math.round(box(view).top - box(calendar).bottom)).toBe(8)
    // Nothing is wider than the card.
    await expect(article.scrollWidth).toBe(article.clientWidth)
  },
}

export const EventDesktop: Story = {
  name: 'Type=event, Summary=no, Device=desktop',
  ...drawn(card(GUEST, 'event'), 'desktop', SAMPLE_PICTURES.events['event-aufguss']?.picture ?? null),
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText('16:00 - Sunday 27 December - 2 people')).toBeVisible()
    await expect(canvas.getByText('Your place')).toBeVisible()
    // A guest's page: Add to calendar alone.
    await expect(canvas.getByRole('button', { name: 'Add to calendar' })).toBeVisible()
    await expect(canvas.queryByRole('link')).toBeNull()
    // Its picture fills the box, and says nothing the title doesn't.
    const image = canvasElement.querySelector('[data-purchase-picture] img') as HTMLImageElement
    await expect([image.alt, getComputedStyle(image).objectFit]).toEqual(['', 'cover'])
  },
}

export const EventMobile: Story = {
  name: 'Type=event, Summary=no, Device=mobile',
  ...drawn(card(GUEST, 'event'), 'mobile', SAMPLE_PICTURES.events['event-aufguss']?.picture ?? null),
}

export const MerchDesktop: Story = {
  name: 'Type=merch, Summary=no, Device=desktop',
  ...drawn(card(GUEST, 'merch'), 'desktop', SAMPLE_PICTURES.products['tee-brown']?.picture ?? null),
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Preparing')).toBeVisible()
    await expect(canvas.getByText('£45')).toBeVisible()
    await expect(canvas.getByText('We’ll email you when it’s on its way.')).toBeVisible()
    await expect(canvas.getByText('Standard UK Delivery')).toBeVisible()
    await expect(canvas.getByText('12 Market Street, Hebden Bridge, HX7 6AA')).toBeVisible()
    await expect(canvas.queryByRole('button')).toBeNull()
  },
}

export const MerchMobile: Story = {
  name: 'Type=merch, Summary=no, Device=mobile',
  ...drawn(card(GUEST, 'merch'), 'mobile', SAMPLE_PICTURES.products['tee-brown']?.picture ?? null),
}

export const GiftCardDesktop: Story = {
  name: 'Type=giftcard, Summary=no, Device=desktop',
  ...drawn(card(GUEST, 'giftcard'), 'desktop'),
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('heading', { level: 3, name: 'Gift Card' })).toBeVisible()
    await expect(canvas.getByText('Sent', { exact: true })).toBeVisible()
    await expect(canvas.getByText('Digital')).toBeVisible()
    await expect(canvas.getByText('£60')).toBeVisible()
    await expect(canvas.getByText('Sent to Sam at sam@gmail.com with your message')).toBeVisible()
    // With no picture the box is the plain Object/Product BG, and the card is as tall as it (120 + 32).
    await expect(canvasElement.querySelector('[data-purchase-picture] img')).toBeNull()
    await expect(Math.round(box(canvasElement.querySelector('[data-purchase-card]') as HTMLElement).height)).toBe(152)
  },
}

export const GiftCardMobile: Story = {
  name: 'Type=giftcard, Summary=no, Device=mobile',
  ...drawn(card(GUEST, 'giftcard'), 'mobile'),
}

/** Summary=yes: the account list's card, its title under the page's heading (h2), in Light. */
const summarised = (view: PurchaseCardView, device: keyof typeof WIDTHS, picture: NonNullable<Story['args']>['picture'] = null) => ({
  ...drawn(view, device, picture),
  args: { card: view, actions: buttons(view), picture, summary: true, titleAs: 'h2' as const },
  globals: { theme: 'light', viewport: { value: device, isRotated: false } },
})

const SUMMARY_BOOKING = bookingCard(UPCOMING_BOOKING)
const SUMMARY_EVENT = eventBookingCard(UPCOMING_EVENT)
const AUFGUSS = SAMPLE_PICTURES.events['event-aufguss']?.picture ?? null

/**
 * A Summary=yes card's spacing top to bottom, box to box: 16 to the title, 16 to the line of when, 16 to the rows (8
 * apart), 16 to the buttons, 16 to the edge. Figma counts a line of capitals as 9 where the browser draws about 8.5, so
 * Figma's totals (191, 174, 249, 230) are not compared.
 */
const summaryGaps = async (canvasElement: HTMLElement): Promise<number[]> => {
  const article = canvasElement.querySelector('[data-purchase-card]') as HTMLElement
  const [title, meta, rows] = [article.querySelector('h2'), article.querySelector('p'), article.querySelector('dl')] as [HTMLElement, HTMLElement, HTMLElement]
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(title))).toBe(true))
  const actions = rows.nextElementSibling as HTMLElement
  const lines = [...rows.children]
  const gap = (above: Element, below: Element) => Math.round(box(below).top - box(above).bottom)
  return [
    Math.round(box(title).top - box(article).top),
    gap(title, meta),
    gap(meta, rows),
    ...lines.slice(1).map((line, index) => gap(lines[index] as Element, line)),
    gap(rows, actions),
    Math.round(box(article).bottom - box(actions).bottom),
  ]
}

/**
 * Type=booking, Summary=yes, Device=desktop (1124:10329): the title and its tag, the line of when, then plain lines of
 * a label and its figure at the right, 8px apart; Add to calendar and View booking.
 */
export const BookingSummaryDesktop: Story = {
  name: 'Type=booking, Summary=yes, Device=desktop',
  ...summarised(SUMMARY_BOOKING, 'desktop'),
  play: async ({ canvas, canvasElement }) => {
    await expect(await summaryGaps(canvasElement)).toEqual([16, 16, 16, 8, 8, 8, 16, 16])
    const article = canvasElement.querySelector('[data-purchase-card="booking"]') as HTMLElement
    await expect(canvas.getByRole('heading', { level: 2, name: 'Contrast Therapy' })).toBeVisible()
    const rows = [...article.querySelectorAll('[data-purchase-row]')]
    await expect(rows.map((row) => row.textContent)).toEqual(['People2', 'Waivers1 of 2 signed', 'Add-onsOne Towel Hire × 1', 'Paid£18 + 1 credit'])
    const figure = within(rows[3] as HTMLElement).getByText('£18 + 1 credit')
    await expect(Math.round(box(article).right - box(figure).right)).toBe(16)
    // Its words are a label and its figure, for a screen reader too.
    await expect(article.querySelectorAll('dt')).toHaveLength(4)
  },
}

/** Device=mobile (1176:16526): the line of when in two lines, the buttons one to a line, 8 apart. */
export const BookingSummaryMobile: Story = {
  name: 'Type=booking, Summary=yes, Device=mobile',
  ...summarised(SUMMARY_BOOKING, 'mobile'),
  play: async ({ canvas, canvasElement }) => {
    await expect(await summaryGaps(canvasElement)).toEqual([16, 16, 16, 8, 8, 8, 16, 16])
    const [calendar, view] = [canvas.getByRole('button', { name: 'Add to calendar' }), canvas.getByRole('link', { name: 'View booking' })]
    await expect(Math.round(box(view).top - box(calendar).bottom)).toBe(8)
  },
}

/** Type=event, Summary=yes, Device=desktop (1125:10326): People, Waivers, Paid, the event's picture. */
export const EventSummaryDesktop: Story = {
  name: 'Type=event, Summary=yes, Device=desktop',
  ...summarised(SUMMARY_EVENT, 'desktop', AUFGUSS),
  play: async ({ canvasElement }) => {
    await expect(await summaryGaps(canvasElement)).toEqual([16, 16, 16, 8, 8, 16, 16])
  },
}

/** Device=mobile (1176:16576): the title in two lines beside its tag. */
export const EventSummaryMobile: Story = {
  name: 'Type=event, Summary=yes, Device=mobile',
  ...summarised(SUMMARY_EVENT, 'mobile', AUFGUSS),
  play: async ({ canvas, canvasElement }) => {
    await expect(await summaryGaps(canvasElement)).toEqual([16, 16, 16, 8, 8, 16, 16])
    await expect(box(canvas.getByRole('heading', { level: 2 })).height).toBeGreaterThan(18)
  },
}
